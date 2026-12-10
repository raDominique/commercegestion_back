import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  Transaction,
  TransactionDocument,
  TransactionStatus,
  TransactionType,
  CLOSED_WITHOUT_EFFECT_STATUSES,
} from '../transactions/transactions.schema';
import { Actif, ActifDocument } from '../actifs/actifs.schema';
import { Passif, PassifDocument } from '../passifs/passifs.schema';
import { User, UserDocument } from '../users/users.schema';
import {
  ExchangeOffer,
  ExchangeOfferDocument,
} from '../exchange/exchange.schema';
import {
  ExportService,
  ExportResult,
} from '../../shared/export/export.service';

/** Références peuplées (lean) des lignes « En vente publique / particulier ». */
interface PopulatedProduct {
  _id: Types.ObjectId;
  productName?: string;
  codeCPC?: string;
  productImage?: string | null;
  prixUnitaire?: number | null;
}
interface PopulatedSite {
  _id: Types.ObjectId;
  siteName?: string;
  siteAddress?: string;
}
interface PopulatedUser {
  _id: Types.ObjectId;
  userEmail?: string;
}
interface LeanPublicOffer {
  _id: Types.ObjectId;
  productAId?: PopulatedProduct | null;
  productBId?: PopulatedProduct | null;
  depotAId?: PopulatedSite | null;
  detentaireAId?: PopulatedUser | null;
  vendeurId?: PopulatedUser | null;
  quantiteA: number;
  tauxEchange: number;
  createdAt?: Date;
  updatedAt?: Date;
}
interface LeanEchangePrive {
  _id: Types.ObjectId;
  transactionNumber: string;
  productId?: PopulatedProduct | null;
  contrepartieId?: PopulatedProduct | null;
  siteOrigineId?: PopulatedSite | null;
  siteDestinationId?: PopulatedSite | null;
  detentaire?: PopulatedUser | null;
  initiatorId?: PopulatedUser | null;
  recipientId?: PopulatedUser | null;
  quantite: number;
  metadata?: { quantiteB?: number; detentaireBId?: string } | null;
  createdAt?: Date;
  updatedAt?: Date;
}

/** Ligne d'actif réservée (offre publique ou échange privé en attente). */
interface ReservedActifLine {
  id: Types.ObjectId;
  ids: string[];
  transactionNumber: string | null;
  type: 'ECHANGE_PUBLIC' | 'ECHANGE_PRIVE';
  statut: 'EN_VENTE_PUBLIQUE' | 'EN_VENTE_PARTICULIER';
  productId: Types.ObjectId | 'N/A';
  productName: string;
  productCode: string;
  productImage: string | null;
  quantite: number;
  quantiteEnAttente: number;
  quantiteDisponible: 0;
  quantiteATransferer: 0;
  quantiteMaxTransferable: 0;
  quantiteRestantAVirer: 0;
  prixUnitaire: number | null;
  valeurTotale: 0;
  depotId: Types.ObjectId | 'N/A';
  depot: string;
  depotAdresse: string;
  detentaire: string;
  detentaireId: Types.ObjectId | string | null;
  ayantDroit: string;
  ayantDroitId: Types.ObjectId | null;
  dateCreation?: Date;
  dateModification?: Date;
  isActive: true;
  offerId?: Types.ObjectId;
  contrepartieId?: Types.ObjectId | null;
  contrepartieName?: string | null;
  tauxEchange?: number;
}

/**
 * Structure d'un mouvement dans le grand livre
 */
export interface LedgerMovement {
  dateTime: Date;
  transactionId: string;
  transactionNumber: string;
  title: string;
  product: string;
  detentaire: string; // Détenteur (pour actifs) ou Ayant-droit (pour passifs)
  site: string;
  quantity: number;
  initialStock: number;
  finalStock: number;
  movementType: 'ACTIF' | 'PASSIF';
}

/**
 * Structure du grand livre pour un utilisateur
 */
export interface UserLedger {
  userId: string;
  userName: string;
  movements: {
    actifs: LedgerMovement[];
    passifs: LedgerMovement[];
  };
}

@Injectable()
export class LedgerDisplayService {
  constructor(
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    @InjectModel(Actif.name)
    private readonly actifModel: Model<ActifDocument>,
    @InjectModel(Passif.name)
    private readonly passifModel: Model<PassifDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    private readonly exportService: ExportService,
    @InjectModel(ExchangeOffer.name)
    private readonly offerModel?: Model<ExchangeOfferDocument>,
  ) {}

  /**
   * Récupère le grand livre complet pour un utilisateur
   */
  async getUserLedger(userId: string): Promise<any> {
    const userIdObj = new Types.ObjectId(userId);

    // 1. Récupérer les transactions finalisées ainsi que les retraits en
    // attente. Un retrait pending est déjà provisionné dans les actifs ; il
    // doit donc être visible dans les deux grands livres de l'ayant-droit.
    const transactions = await this.transactionModel
      .find({
        $and: [
          {
            $or: [
              { initiatorId: userIdObj },
              { recipientId: userIdObj },
              { ayant_droit: userIdObj },
              { detentaire: userIdObj },
            ],
          },
          {
            $or: [
              {
                status: {
                  $in: [
                    TransactionStatus.APPROVED,
                    TransactionStatus.AWAITING_CONFIRMATION,
                    ...CLOSED_WITHOUT_EFFECT_STATUSES,
                  ],
                },
              },
              {
                status: TransactionStatus.PENDING,
                type: TransactionType.RETRAIT,
              },
            ],
          },
        ],
      })
      .sort({ createdAt: 1 }) // Tri ascendant pour le calcul chronologique du stock
      .populate([
        { path: 'initiatorId', select: 'userFirstname userName userEmail' },
        { path: 'recipientId', select: 'userFirstname userName userEmail' },
        { path: 'productId', select: 'productName codeCPC' },
        { path: 'siteOrigineId', select: 'siteName' },
        { path: 'siteDestinationId', select: 'siteName' },
        { path: 'detentaire', select: 'userFirstname userName userEmail' },
      ])
      .exec();

    const activesMovements: any[] = [];
    const passivesMovements: any[] = [];

    // 2. Transformer les transactions en mouvements comptables
    for (const tx of transactions) {
      // Transaction rejetée ou annulée → entrée informative sans impact stock
      if (CLOSED_WITHOUT_EFFECT_STATUSES.includes(tx.status)) {
        const closedTitle =
          tx.status === TransactionStatus.CANCELLED ? 'ANNULÉ' : 'REJETÉ';
        const rejectedActif = this.mapMovement(
          tx,
          closedTitle,
          tx.quantite,
          'ACTIF',
          tx.siteOrigineId,
        );
        const rejectedPassif = this.mapMovement(
          tx,
          closedTitle,
          tx.quantite,
          'PASSIF',
          tx.siteOrigineId,
        );
        rejectedActif.isRejected = true;
        rejectedPassif.isRejected = true;
        activesMovements.push(rejectedActif);
        passivesMovements.push(rejectedPassif);
        continue;
      }

      const isInitiator = tx.initiatorId?._id?.equals(userIdObj);
      const isRecipient = tx.recipientId?._id?.equals(userIdObj);
      const isPendingWithdrawal =
        tx.status === TransactionStatus.PENDING &&
        tx.type === TransactionType.RETRAIT;
      // Retrait validé par le détenteur, réception pas encore confirmée :
      // les mouvements sont appliqués, la marchandise est en attente à destination.
      const isAwaitingConfirmation =
        tx.status === TransactionStatus.AWAITING_CONFIRMATION;

      // --- Logique ACTIF ---
      if (tx.type === TransactionType.INITIALISATION) {
        activesMovements.push(
          this.mapMovement(
            tx,
            'INITIALISATION',
            tx.quantite,
            'ACTIF',
            tx.siteOrigineId,
          ),
        );
      } else if (tx.type === TransactionType.DEPOT) {
        if (isInitiator) {
          activesMovements.push(
            this.mapMovement(
              tx,
              'DÉPÔT (SORTIE)',
              -tx.quantite,
              'ACTIF',
              tx.siteOrigineId,
            ),
          );
        }
        if (isRecipient) {
          activesMovements.push(
            this.mapMovement(
              tx,
              'DÉPÔT (RÉCEPTION)',
              tx.quantite,
              'ACTIF',
              tx.siteDestinationId,
            ),
          );
          // Création d'un passif (dette de marchandise envers l'initiateur)
          passivesMovements.push(
            this.mapMovement(
              tx,
              'DETTE MARCHANDISE',
              tx.quantite,
              'PASSIF',
              tx.siteDestinationId,
            ),
          );
        }
      } else if (tx.type === TransactionType.RETRAIT) {
        if (isInitiator) {
          activesMovements.push(
            this.mapMovement(
              tx,
              isPendingWithdrawal ? 'RETRAIT (EN ATTENTE)' : 'RETRAIT (SORTIE)',
              -tx.quantite,
              'ACTIF',
              tx.siteOrigineId,
            ),
          );
          // Diminution du passif (on rend ce qu'on devait)
          passivesMovements.push(
            this.mapMovement(
              tx,
              isPendingWithdrawal
                ? 'RETRAIT (ANNULATION DETTE EN ATTENTE)'
                : 'RETRAIT (ANNULATION DETTE)',
              -tx.quantite,
              'PASSIF',
              tx.siteOrigineId,
            ),
          );
        }
        if (isRecipient) {
          activesMovements.push(
            this.mapMovement(
              tx,
              isPendingWithdrawal
                ? 'RETRAIT (RÉCEPTION EN ATTENTE)'
                : isAwaitingConfirmation
                  ? 'RETRAIT (EN ATTENTE DE CONFIRMATION)'
                  : 'RETRAIT (APPROUVÉ)',
              tx.quantite,
              'ACTIF',
              tx.siteDestinationId,
            ),
          );
        }
      }
    }

    // 3. Calculer les stocks glissants
    this.calculateRunningStocks(activesMovements);
    this.calculateRunningStocks(passivesMovements);

    return {
      userId,
      userName:
        transactions.length > 0
          ? this.extractUserName(userIdObj, transactions[0])
          : 'Utilisateur Inconnu',
      movements: {
        actifs: activesMovements.reverse(), // On inverse pour l'affichage (plus récent en premier)
        passifs: passivesMovements.reverse(),
      },
    };
  }

  private mapMovement(
    tx: any,
    title: string,
    qty: number,
    type: string,
    siteObj: any,
  ) {
    const { status } = tx as { status?: TransactionStatus };
    return {
      dateTime: tx.approvedAt || tx.createdAt || new Date(),
      transactionId: tx._id.toString(),
      transactionNumber: tx.transactionNumber,
      title,
      product: tx.productId?.productName || 'Produit inconnu',
      productCode: tx.productId?.codeCPC || 'N/A',
      detentaire: this.getName(tx.detentaire || tx.initiatorId),
      site:
        tx.siteDestinationId?.siteName ||
        tx.siteOrigineId?.siteName ||
        'Site non spécifié',
      quantity: qty,
      initialStock: 0,
      finalStock: 0,
      movementType: type,
      isRejected: false,
      isPending: tx.status === TransactionStatus.PENDING,
      isAwaitingConfirmation:
        status === TransactionStatus.AWAITING_CONFIRMATION,
    };
  }

  private calculateRunningStocks(movements: any[]) {
    const balances: Record<string, number> = {};
    movements.forEach((m) => {
      if (m.isRejected) {
        m.initialStock = 0;
        m.finalStock = 0;
        return;
      }
      const key = m.product;
      m.initialStock = balances[key] || 0;
      m.finalStock = m.initialStock + m.quantity;
      balances[key] = m.finalStock;
    });
  }

  private extractUserName(userId: Types.ObjectId, tx: any): string {
    if (tx.initiatorId?._id?.equals(userId))
      return this.getName(tx.initiatorId);
    if (tx.recipientId?._id?.equals(userId))
      return this.getName(tx.recipientId);
    return 'Utilisateur';
  }

  /**
   * Récupère le grand livre pour tous les mouvements du système
   */
  async getGlobalLedger(
    page: number = 1,
    limit: number = 50,
  ): Promise<{
    data: LedgerMovement[];
    total: number;
  }> {
    const skip = (page - 1) * limit;

    const transactions = await this.transactionModel
      .find({ status: TransactionStatus.APPROVED })
      .sort({ approvedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate([
        { path: 'initiatorId', select: 'userFirstname userName userEmail' },
        { path: 'recipientId', select: 'userFirstname userName userEmail' },
        { path: 'productId', select: 'name' },
        { path: 'siteOrigineId', select: 'name' },
        { path: 'siteDestinationId', select: 'name' },
        { path: 'detentaire', select: 'userFirstname userName userEmail' },
      ])
      .exec();

    const total = await this.transactionModel.countDocuments({
      status: TransactionStatus.APPROVED,
    });

    const movements: LedgerMovement[] = [];

    for (const transaction of transactions) {
      this.addTransactionMovements(transaction, movements);
    }

    return { data: movements, total };
  }

  /**
   * Affiche les mouvements d'un produit spécifique
   */
  async getProductMovements(
    productId: string,
    userId?: string,
  ): Promise<LedgerMovement[]> {
    const productIdObj = new Types.ObjectId(productId);

    const query: any = {
      status: TransactionStatus.APPROVED,
      productId: productIdObj,
    };

    if (userId) {
      const userIdObj = new Types.ObjectId(userId);
      query.$or = [
        { initiatorId: userIdObj },
        { recipientId: userIdObj },
        { ayant_droit: userIdObj },
      ];
    }

    const transactions = await this.transactionModel
      .find(query)
      .sort({ approvedAt: -1 })
      .populate([
        { path: 'initiatorId', select: 'userFirstname userName userEmail' },
        { path: 'recipientId', select: 'userFirstname userName userEmail' },
        { path: 'productId', select: 'name' },
        { path: 'siteOrigineId', select: 'name' },
        { path: 'siteDestinationId', select: 'name' },
        { path: 'detentaire', select: 'userFirstname userName userEmail' },
      ])
      .exec();

    const movements: LedgerMovement[] = [];
    for (const transaction of transactions) {
      this.addTransactionMovements(transaction, movements);
    }

    return movements;
  }

  /**
   * Affiche la fiche de stock (stock card) pour un produit d'un utilisateur
   */
  async getStockCard(
    userId: string,
    productId: string,
  ): Promise<{
    product: string;
    currentStock: number;
    movements: LedgerMovement[];
  }> {
    const userIdObj = new Types.ObjectId(userId);
    const productIdObj = new Types.ObjectId(productId);

    const actif = await this.actifModel
      .findOne({
        userId: userIdObj,
        productId: productIdObj,
      })
      .populate([
        { path: 'productId', select: 'productName' },
        { path: 'depotId', select: 'siteName' },
      ])
      .exec();

    if (!actif) {
      throw new NotFoundException(
        `Actif not found for user ${userId} and product ${productId}`,
      );
    }

    const movements = await this.getProductMovements(productId, userId);

    return {
      product: this.getName(actif.productId),
      currentStock: actif.quantite,
      movements: movements.reverse(), // Chronologique
    };
  }

  /**
   * Ajoute les mouvements d'une transaction aux mouvements du grand livre
   */
  private addTransactionMovements(
    transaction: TransactionDocument,
    movements: LedgerMovement[],
  ): void {
    switch (transaction.type) {
      case TransactionType.INITIALISATION:
        movements.push({
          dateTime: transaction.approvedAt,
          transactionId: transaction._id.toString(),
          transactionNumber: transaction.transactionNumber,
          title: 'INITIALISATION',
          product: this.getName(transaction.productId),
          detentaire: this.getName(transaction.detentaire),
          site: this.getName(transaction.siteOrigineId),
          quantity: transaction.quantite,
          initialStock: 0,
          finalStock: transaction.quantite,
          movementType: 'ACTIF',
        });
        break;

      case TransactionType.DEPOT:
        // Mouvement de retrait (initiator)
        movements.push({
          dateTime: transaction.approvedAt,
          transactionId: transaction._id.toString(),
          transactionNumber: transaction.transactionNumber,
          title: 'DEPOSITION',
          product: this.getName(transaction.productId),
          detentaire: this.getName(transaction.initiatorId),
          site: this.getName(transaction.siteOrigineId),
          quantity: -transaction.quantite,
          initialStock: 0,
          finalStock: 0,
          movementType: 'ACTIF',
        });

        // Mouvement de réception (recipient)
        movements.push({
          dateTime: transaction.approvedAt,
          transactionId: transaction._id.toString(),
          transactionNumber: transaction.transactionNumber,
          title: 'RECEPTION',
          product: this.getName(transaction.productId),
          detentaire: this.getName(transaction.recipientId),
          site: this.getName(transaction.siteDestinationId),
          quantity: transaction.quantite,
          initialStock: 0,
          finalStock: 0,
          movementType: 'ACTIF',
        });

        // Mouvement de passif (recipient owes initiator)
        movements.push({
          dateTime: transaction.approvedAt,
          transactionId: transaction._id.toString(),
          transactionNumber: transaction.transactionNumber,
          title: 'DEPOSITION',
          product: this.getName(transaction.productId),
          detentaire: this.getName(transaction.initiatorId),
          site: this.getName(transaction.siteDestinationId),
          quantity: transaction.quantite,
          initialStock: 0,
          finalStock: 0,
          movementType: 'PASSIF',
        });
        break;

      case TransactionType.RETRAIT:
        // Mouvement de retrait (initiator returns)
        movements.push({
          dateTime: transaction.approvedAt,
          transactionId: transaction._id.toString(),
          transactionNumber: transaction.transactionNumber,
          title: 'RETRAIT',
          product: this.getName(transaction.productId),
          detentaire: this.getName(transaction.initiatorId),
          site: this.getName(transaction.siteOrigineId),
          quantity: -transaction.quantite,
          initialStock: 0,
          finalStock: 0,
          movementType: 'ACTIF',
        });

        // Mouvement de réception (recipient receives back)
        movements.push({
          dateTime: transaction.approvedAt,
          transactionId: transaction._id.toString(),
          transactionNumber: transaction.transactionNumber,
          title: 'RETRAIT',
          product: this.getName(transaction.productId),
          detentaire: this.getName(transaction.recipientId),
          site: this.getName(transaction.siteDestinationId),
          quantity: transaction.quantite,
          initialStock: 0,
          finalStock: 0,
          movementType: 'ACTIF',
        });

        // Mouvement de passif (liability cleared)
        movements.push({
          dateTime: transaction.approvedAt,
          transactionId: transaction._id.toString(),
          transactionNumber: transaction.transactionNumber,
          title: 'RETRAIT',
          product: this.getName(transaction.productId),
          detentaire: this.getName(transaction.initiatorId),
          site: this.getName(transaction.siteOrigineId),
          quantity: -transaction.quantite,
          initialStock: 0,
          finalStock: 0,
          movementType: 'PASSIF',
        });
        break;
    }
  }

  /**
   * Calcule les stocks initiaux et finaux
   */
  private calculateStocks(
    movements: LedgerMovement[],
    actifs: ActifDocument[],
  ): void {
    // Grouper par detentaire et product
    const stockMap = new Map<string, number>();

    movements.forEach((movement) => {
      const key = `${movement.detentaire}-${movement.product}-${movement.site}`;

      if (!stockMap.has(key)) {
        // Chercher le stock initial
        const initialStock =
          actifs.find(
            (a) =>
              this.getName(a.detentaire) === movement.detentaire &&
              this.getName(a.productId) === movement.product,
          )?.quantite || 0;
        stockMap.set(key, initialStock);
      }

      const currentStock = stockMap.get(key) || 0;
      movement.initialStock = currentStock;
      movement.finalStock = currentStock + movement.quantity;
      stockMap.set(key, movement.finalStock);
    });
  }

  /**
   * Récupère le nom d'un document partir de son _id
   */
  private getName(doc: any): string {
    if (!doc) return 'N/A';

    // Si c'est juste un ID (string ou ObjectId), retourner N/A pour forcer l'investigation
    if (typeof doc === 'string') {
      return 'N/A';
    }
    if (
      doc._id &&
      !doc.userFirstname &&
      !doc.userName &&
      !doc.name &&
      !doc.productName &&
      !doc.siteName
    ) {
      return 'N/A';
    }

    if (doc.userFirstname && doc.userName)
      return `${doc.userFirstname} ${doc.userName}`;
    if (doc.name) return doc.name;
    if (doc.productName) return doc.productName;
    if (doc.siteName) return doc.siteName;
    if (doc._id) return doc._id.toString();
    if (doc.id) return doc.id.toString();
    return 'N/A';
  }

  /**
   * Exporte le grand livre d'un utilisateur en CSV
   */
  async exportUserLedger(
    userId: string,
    format: 'csv' | 'excel' | 'pdf' = 'csv',
  ): Promise<ExportResult> {
    const ledger = await this.getUserLedger(userId);
    const movements = [
      ...ledger.movements.actifs,
      ...ledger.movements.passifs,
    ].sort(
      (a, b) =>
        new Date(b.dateTime || 0).getTime() -
        new Date(a.dateTime || 0).getTime(),
    );

    if (movements.length === 0) {
      throw new NotFoundException(
        'Aucun mouvement à exporter pour cet utilisateur',
      );
    }

    const columns = [
      { header: 'Date', key: 'dateTime' },
      { header: 'Type', key: 'title' },
      { header: 'Produit', key: 'product' },
      { header: 'Quantité', key: 'quantity' },
      { header: 'Site', key: 'site' },
      { header: 'Contrepartie', key: 'detentaire' },
    ];

    if (format === 'excel') {
      return this.exportService.exportExcel(
        movements,
        columns,
        'Grand livre',
        `export_ledger_user_${userId}_${Date.now()}.xlsx`,
      );
    }
    if (format === 'pdf') {
      return this.exportService.exportPDF(
        'Grand livre',
        columns.map((c) => c.header),
        movements.map((item) => columns.map((c) => String(item[c.key] ?? ''))),
        `export_ledger_user_${userId}_${Date.now()}.pdf`,
      );
    }

    const fields = [
      'dateTime',
      'transactionNumber',
      'title',
      'product',
      'productCode',
      'detentaire',
      'site',
      'quantity',
      'initialStock',
      'finalStock',
      'movementType',
    ];

    return this.exportService.exportCSV(
      movements,
      fields,
      `export_ledger_user_${userId}_${Date.now()}.csv`,
    );
  }

  /**
   * Exporte le grand livre global en CSV
   */
  async exportGlobalLedger(
    format: 'csv' | 'excel' | 'pdf' = 'csv',
  ): Promise<ExportResult> {
    // On récupère une grande quantité pour l'export (ex: 50000)
    const result = await this.getGlobalLedger(1, 50000);

    if (result.data.length === 0) {
      throw new NotFoundException('Aucun mouvement à exporter');
    }

    const columns = [
      { header: 'Date', key: 'dateTime' },
      { header: 'Type', key: 'title' },
      { header: 'Produit', key: 'product' },
      { header: 'Quantité', key: 'quantity' },
      { header: 'Site', key: 'site' },
      { header: 'Contrepartie', key: 'detentaire' },
    ];

    if (format === 'excel') {
      return this.exportService.exportExcel(
        result.data,
        columns,
        'Grand livre global',
        `export_ledger_global_${Date.now()}.xlsx`,
      );
    }
    if (format === 'pdf') {
      return this.exportService.exportPDF(
        'Grand livre global',
        columns.map((c) => c.header),
        result.data.map((item) =>
          columns.map((c) => String(item[c.key] ?? '')),
        ),
        `export_ledger_global_${Date.now()}.pdf`,
      );
    }

    const fields = [
      'dateTime',
      'transactionNumber',
      'title',
      'product',
      'detentaire',
      'site',
      'quantity',
      'initialStock',
      'finalStock',
      'movementType',
    ];

    return this.exportService.exportCSV(
      result.data,
      fields,
      `export_ledger_global_${Date.now()}.csv`,
    );
  }

  /**
   * Récupère les mouvements d'actifs et de passifs suite à un virement de droit
   * pour l'utilisateur connecté
   */
  async getUserVirementMovements(userId: string) {
    const userIdObj = new Types.ObjectId(userId);

    const user = await this.userModel
      .findById(userIdObj)
      .select('userFirstname userName')
      .lean()
      .exec();

    if (!user) {
      throw new NotFoundException('Utilisateur non trouvé');
    }

    const transactions = await this.transactionModel
      .find({
        type: TransactionType.VIREMENT_DROIT,
        status: TransactionStatus.APPROVED,
        $or: [
          { initiatorId: userIdObj },
          { recipientId: userIdObj },
          { ayant_droit: userIdObj },
          { detentaire: userIdObj },
        ],
      })
      .sort({ approvedAt: 1 })
      .populate([
        { path: 'initiatorId', select: 'userFirstname userName userEmail' },
        { path: 'recipientId', select: 'userFirstname userName userEmail' },
        { path: 'productId', select: 'productName codeCPC' },
        { path: 'siteOrigineId', select: 'siteName' },
        { path: 'detentaire', select: 'userFirstname userName userEmail' },
        { path: 'ayant_droit', select: 'userFirstname userName userEmail' },
      ])
      .exec();

    const memberName = `${user.userFirstname} ${user.userName}`;
    const actifs: any[] = [];
    const passifs: any[] = [];
    const actifBalances: Record<string, number> = {};
    const passifBalances: Record<string, number> = {};

    for (const tx of transactions) {
      const txn: any = tx;
      const productName = this.getName(txn.productId) || 'Produit inconnu';
      const siteName = this.getName(txn.siteOrigineId) || 'Site non spécifié';
      const dateTime = txn.approvedAt || txn.createdAt || new Date();
      const numeroTransaction = txn.transactionNumber || 'N/A';
      const title = 'Virement de droit';
      const quantite = txn.quantite || 0;

      // --- ACTIFS ---
      // Entry 1: X (initiator) loses right
      const membreX = this.getName(txn.initiatorId);
      const detenteur = this.getName(txn.detentaire || txn.initiatorId);
      const actifKeyX = `${membreX}|${productName}`;
      const a1Actif = actifBalances[actifKeyX] || 0;
      actifBalances[actifKeyX] = a1Actif - quantite;

      actifs.push({
        membre: membreX,
        dateTime,
        numeroTransaction,
        title,
        product: productName,
        detenteur,
        site: siteName,
        quantite: -quantite,
        stockInitial: a1Actif,
        stockFinal: a1Actif - quantite,
      });

      // Entry 2: Z (recipient) gains right
      const membreZ = this.getName(txn.recipientId || txn.ayant_droit);
      const actifKeyZ = `${membreZ}|${productName}`;
      const a2Actif = actifBalances[actifKeyZ] || 0;
      actifBalances[actifKeyZ] = a2Actif + quantite;

      actifs.push({
        membre: membreZ,
        dateTime,
        numeroTransaction,
        title,
        product: productName,
        detenteur,
        site: siteName,
        quantite: +quantite,
        stockInitial: a2Actif,
        stockFinal: a2Actif + quantite,
      });

      // --- PASSIFS ---
      // Entry 3: Y (detentaire) debt to X decreases
      const membreY = this.getName(txn.detentaire);
      const ayantDroitX = this.getName(txn.initiatorId);
      const passifKeyX = `${membreY}|${productName}|${ayantDroitX}`;
      const a1Passif = passifBalances[passifKeyX] || 0;
      passifBalances[passifKeyX] = a1Passif - quantite;

      passifs.push({
        membre: membreY,
        dateTime,
        numeroTransaction,
        title,
        product: productName,
        ayantDroit: ayantDroitX,
        site: siteName,
        quantite: -quantite,
        stockInitial: a1Passif,
        stockFinal: a1Passif - quantite,
      });

      // Entry 4: Y (detentaire) debt to Z increases
      const ayantDroitZ = this.getName(txn.recipientId || txn.ayant_droit);
      const passifKeyZ = `${membreY}|${productName}|${ayantDroitZ}`;
      const a2Passif = passifBalances[passifKeyZ] || 0;
      passifBalances[passifKeyZ] = a2Passif + quantite;

      passifs.push({
        membre: membreY,
        dateTime,
        numeroTransaction,
        title,
        product: productName,
        ayantDroit: ayantDroitZ,
        site: siteName,
        quantite: +quantite,
        stockInitial: a2Passif,
        stockFinal: a2Passif + quantite,
      });
    }

    return {
      memberName,
      generatedAt: new Date(),
      actifs,
      passifs,
    };
  }

  /**
   * Récupère le nom d'un utilisateur depuis les transactions
   */
  private getUserName(transactions: TransactionDocument[]): string {
    if (transactions.length === 0) return 'Unknown User';
    const firstTransaction = transactions[0];
    if (firstTransaction.initiatorId) {
      const initiator = firstTransaction.populated('initiatorId');
      if (initiator && typeof initiator !== 'string') {
        return this.getName(initiator);
      }
    }
    return 'Unknown User';
  }

  /**
   * Récupère les ACTIFS BRUTS (Stock Movement + Transaction) pour un utilisateur avec pagination et search
   * Ceci affiche les actifs créés par TOUS les mouvements (Stock Movement + Transaction)
   * C'est l'endpoint critique pour afficher les actifs du /stock/depot
   *
   * Inclut: dépôts en attente (PENDING), retraits en attente faits par l'utilisateur
   * (PENDING RETRAIT chez un détenteur) et actifs confirmés.
   */
  async getActifsWithPagination(
    userId: string,
    page: number = 1,
    limit: number = 10,
    search?: string,
    group: boolean = false,
  ): Promise<{
    data: any[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const userIdObj = new Types.ObjectId(userId);
    const skip = (page - 1) * limit;

    // 1. Récupérer les PENDING DEPOT où l'utilisateur est le destinataire OU l'initiateur
    //    (actifs en attente d'arrivée pour le destinataire, en attente de validation pour l'initiateur)
    const pendingDepots = (await this.transactionModel
      .find({
        type: TransactionType.DEPOT,
        status: TransactionStatus.PENDING,
        isActive: true,
        $or: [{ recipientId: userIdObj }, { initiatorId: userIdObj }],
      })
      .sort({ createdAt: -1 })
      .populate([
        {
          path: 'productId',
          select: 'productName codeCPC productImage prixUnitaire productVolume',
        },
        {
          path: 'siteDestinationId',
          select: 'siteId siteName siteAddress location siteUserID',
          populate: {
            path: 'siteUserID',
            select: 'userName userFirstname userEmail userPhone',
          },
        },
        {
          path: 'detentaire',
          select: 'userName userFirstname userEmail userPhone',
        },
        {
          path: 'ayant_droit',
          select: 'userName userFirstname userEmail userPhone',
        },
      ])
      .lean()
      .exec()) as any[];

    // Formater les dépôts en attente en actifs
    const pendingActifs = (pendingDepots || [])
      .filter((tx: any) => {
        if (!search) return true;
        const searchLower = search.toLowerCase();
        const productName = tx.productId?.productName?.toLowerCase() || '';
        const txNumber = tx.transactionNumber?.toLowerCase() || '';
        return (
          productName.includes(searchLower) || txNumber.includes(searchLower)
        );
      })
      .map((tx: any) => ({
        id: tx._id,
        ids: [tx._id.toString()],
        transactionNumber: tx.transactionNumber,
        type: 'DEPOT',
        statut: TransactionStatus.PENDING,
        productId: tx.productId?._id || 'N/A',
        productName: tx.productId?.productName || 'N/A',
        productCode: tx.productId?.codeCPC || 'N/A',
        productImage: tx.productId?.productImage || null,
        quantite: tx.quantite,
        quantiteEnAttente: tx.quantite,
        quantiteDisponible: 0,
        quantiteATransferer: 0,
        quantiteMaxTransferable: 0,
        quantiteRestantAVirer: 0,
        prixUnitaire: tx.prixUnitaire,
        valeurTotale: (tx.quantite || 0) * (tx.prixUnitaire || 0),
        depotId: tx.siteDestinationId?._id || 'N/A',
        depot: tx.siteDestinationId?.siteName || 'N/A',
        depotAdresse: tx.siteDestinationId?.siteAddress || 'N/A',
        detentaire: tx.detentaire ? tx.detentaire.userEmail || 'N/A' : 'N/A',
        detentaireId: tx.detentaire?._id || null,
        ayantDroit: tx.ayant_droit ? tx.ayant_droit.userEmail || 'N/A' : 'N/A',
        ayantDroitId: tx.ayant_droit?._id || null,
        dateCreation: tx.createdAt,
        dateModification: tx.updatedAt,
        isActive: true,
      }));

    // 1bis. Récupérer les PENDING RETRAIT pour les deux parties : le
    // retrayant X et le détenteur Y. La réservation doit être visible dans
    // les actifs des deux membres jusqu'à sa validation ou son rejet.
    const pendingRetraits = (await this.transactionModel
      .find({
        type: TransactionType.RETRAIT,
        status: TransactionStatus.PENDING,
        isActive: true,
        $or: [
          { initiatorId: userIdObj },
          { ayant_droit: userIdObj },
          { recipientId: userIdObj },
          { detentaire: userIdObj },
        ],
      })
      .sort({ createdAt: -1 })
      .populate([
        {
          path: 'productId',
          select: 'productName codeCPC productImage prixUnitaire productVolume',
        },
        {
          path: 'siteOrigineId',
          select: 'siteId siteName siteAddress location siteUserID',
          populate: {
            path: 'siteUserID',
            select: 'userName userFirstname userEmail userPhone',
          },
        },
        {
          path: 'detentaire',
          select: 'userName userFirstname userEmail userPhone',
        },
        {
          path: 'ayant_droit',
          select: 'userName userFirstname userEmail userPhone',
        },
      ])
      .lean()
      .exec()) as any[];

    // Formater les retraits en attente en actifs
    const pendingRetraitActifs = (pendingRetraits || [])
      .filter((tx: any) => {
        if (!search) return true;
        const searchLower = search.toLowerCase();
        const productName = tx.productId?.productName?.toLowerCase() || '';
        const txNumber = tx.transactionNumber?.toLowerCase() || '';
        return (
          productName.includes(searchLower) || txNumber.includes(searchLower)
        );
      })
      .map((tx: any) => ({
        id: tx._id,
        ids: [tx._id.toString()],
        transactionNumber: tx.transactionNumber,
        type: 'RETRAIT',
        statut: TransactionStatus.PENDING,
        productId: tx.productId?._id || 'N/A',
        productName: tx.productId?.productName || 'N/A',
        productCode: tx.productId?.codeCPC || 'N/A',
        productImage: tx.productId?.productImage || null,
        quantite: tx.quantite,
        quantiteEnAttente: tx.quantite,
        quantiteDisponible: 0,
        quantiteATransferer: 0,
        quantiteMaxTransferable: 0,
        quantiteRestantAVirer: 0,
        prixUnitaire: tx.prixUnitaire,
        valeurTotale: (tx.quantite || 0) * (tx.prixUnitaire || 0),
        depotId: tx.siteOrigineId?._id || 'N/A',
        depot: tx.siteOrigineId?.siteName || 'N/A',
        depotAdresse: tx.siteOrigineId?.siteAddress || 'N/A',
        detentaire: tx.detentaire ? tx.detentaire.userEmail || 'N/A' : 'N/A',
        detentaireId: tx.detentaire?._id || null,
        ayantDroit: tx.ayant_droit ? tx.ayant_droit.userEmail || 'N/A' : 'N/A',
        ayantDroitId: tx.ayant_droit?._id || null,
        dateCreation: tx.createdAt,
        dateModification: tx.updatedAt,
        isActive: true,
      }));

    // 1ter. Offres d'échange public actives du vendeur : la quantité
    // détachée apparaît « En vente publique » (retour client 10/12/2026).
    // 1quater. Échanges privés en attente : « En vente particulier » pour le
    // côté que l'utilisateur cède.
    const [publicOfferActifs, pendingEchangePriveActifs] = await Promise.all([
      this.getPublicOfferLines(userIdObj, search),
      this.getPendingEchangePriveLines(userIdObj, search),
    ]);

    // 2. Récupérer les actifs confirmés. Une ligne propre négative (virement
    // par le détenteur au-delà de sa part) reste visible.
    const filter: any = {
      userId: userIdObj,
      $or: [{ quantite: { $ne: 0 } }, { quantiteEnAttente: { $gt: 0 } }],
      isActive: true,
    };

    if (search) {
      try {
        const searchObjId = new Types.ObjectId(search);
        filter.$or = [{ productId: searchObjId }, { depotId: searchObjId }];
      } catch {
        // ignorer si pas un ObjectId valide
      }
    }

    const [actifs] = await Promise.all([
      this.actifModel
        .find(filter)
        .sort({ createdAt: -1 })
        .populate([
          {
            path: 'productId',
            select:
              'productName codeCPC productImage prixUnitaire productVolume',
          },
          {
            path: 'depotId',
            select: 'siteId siteName siteAddress location siteUserID',
            populate: {
              path: 'siteUserID',
              select: 'userName userFirstname userEmail userPhone',
            },
          },
          {
            path: 'detentaire',
            select: '_id userName userFirstname userEmail userPhone',
          },
          {
            path: 'ayant_droit',
            select: '_id userName userFirstname userEmail userPhone',
          },
        ])
        .lean()
        .exec() as any,
    ]);

    // Formater les actifs confirmés: UNE ligne par actif (dégroupé, sans regroupement)
    const formattedActifs = (actifs || []).map((actif: any) => {
      const quantite = actif.quantite || 0;
      const enAttente = actif.quantiteEnAttente || 0;
      const quantiteDisponible = Math.max(0, quantite - enAttente);
      const detentaireId = actif.detentaire?._id?.toString();
      const ayantDroitId = actif.ayant_droit?._id?.toString();
      const isTransferableDeposit = ayantDroitId === userId;
      const quantiteMaxTransferable = isTransferableDeposit
        ? quantiteDisponible
        : 0;

      return {
        ids: [actif._id.toString()],
        id: actif._id,
        transactionNumber: null,
        type: 'ACTIF',
        statut: TransactionStatus.APPROVED,
        productId: actif.productId?._id || 'N/A',
        productName: actif.productId?.productName || 'N/A',
        productCode: actif.productId?.codeCPC || 'N/A',
        productImage: actif.productId?.productImage || null,
        quantite,
        quantiteEnAttente: enAttente,
        quantiteDisponible,
        quantiteATransferer: 0,
        quantiteMaxTransferable,
        quantiteRestantAVirer: quantiteMaxTransferable,
        prixUnitaire: actif.prixUnitaire,
        valeurTotale: quantiteDisponible * (actif.prixUnitaire || 1),
        depotId: actif.depotId?._id || 'N/A',
        depot: actif.depotId?.siteName || 'N/A',
        depotAdresse: actif.depotId?.siteAddress || 'N/A',
        detentaire: actif.detentaire
          ? actif.detentaire.userEmail || 'N/A'
          : 'N/A',
        detentaireId: actif.detentaire?._id || null,
        ayantDroit: actif.ayant_droit
          ? actif.ayant_droit.userEmail || 'N/A'
          : 'N/A',
        ayantDroitId: actif.ayant_droit?._id || null,
        ayantDroits: actif.ayant_droit
          ? [`${actif.ayant_droit.userFirstname} ${actif.ayant_droit.userName}`]
          : [],
        dateCreation: actif.createdAt,
        dateModification: actif.updatedAt,
        isActive: actif.isActive,
      };
    });

    // 3. Tri final et pagination
    // Défaut: UNE ligne par mouvement (dégroupé) — chaque transaction PENDING et
    // chaque actif confirmé reste une ligne distincte.
    // Si group=true: les lignes sont fusionnées par (productId + depotId) comme
    // dans l'ancien comportement.
    const merged = [
      ...pendingActifs,
      ...pendingRetraitActifs,
      ...publicOfferActifs,
      ...pendingEchangePriveActifs,
      ...formattedActifs,
    ].sort(
      (a, b) =>
        new Date(b.dateCreation).getTime() - new Date(a.dateCreation).getTime(),
    );

    const finalLines = group ? this.groupActifLines(merged) : merged;

    const total = finalLines.length;
    const data = finalLines.slice(skip, skip + limit);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /** Le produit d'une ligne correspond-il à la recherche (nom ou n° de transaction) ? */
  private matchesSearch(
    search: string | undefined,
    productName?: string,
    transactionNumber?: string | null,
  ): boolean {
    if (!search) return true;
    const searchLower = search.toLowerCase();
    return (
      (productName || '').toLowerCase().includes(searchLower) ||
      (transactionNumber || '').toLowerCase().includes(searchLower)
    );
  }

  /**
   * Lignes « En vente publique » : une par offre d'échange public active du
   * vendeur. La quantité est déjà réservée (quantiteEnAttente) sur sa ligne
   * confirmée, dont le disponible est donc réduit d'autant.
   */
  private async getPublicOfferLines(
    userIdObj: Types.ObjectId,
    search?: string,
  ): Promise<ReservedActifLine[]> {
    if (!this.offerModel) return [];
    const offers = await this.offerModel
      .find({ vendeurId: userIdObj, isActive: true, quantiteA: { $gt: 0 } })
      .sort({ createdAt: -1 })
      .populate([
        {
          path: 'productAId',
          select: 'productName codeCPC productImage prixUnitaire',
        },
        { path: 'productBId', select: 'productName codeCPC' },
        { path: 'depotAId', select: 'siteName siteAddress' },
        { path: 'detentaireAId', select: 'userName userFirstname userEmail' },
        { path: 'vendeurId', select: 'userName userFirstname userEmail' },
      ])
      .lean<LeanPublicOffer[]>()
      .exec();

    return offers
      .filter((offer) =>
        this.matchesSearch(search, offer.productAId?.productName),
      )
      .map(
        (offer): ReservedActifLine => ({
          id: offer._id,
          ids: [offer._id.toString()],
          offerId: offer._id,
          transactionNumber: null,
          type: 'ECHANGE_PUBLIC',
          statut: 'EN_VENTE_PUBLIQUE',
          productId: offer.productAId?._id || 'N/A',
          productName: offer.productAId?.productName || 'N/A',
          productCode: offer.productAId?.codeCPC || 'N/A',
          productImage: offer.productAId?.productImage || null,
          quantite: offer.quantiteA,
          quantiteEnAttente: offer.quantiteA,
          quantiteDisponible: 0,
          quantiteATransferer: 0,
          quantiteMaxTransferable: 0,
          quantiteRestantAVirer: 0,
          prixUnitaire: offer.productAId?.prixUnitaire ?? null,
          valeurTotale: 0,
          contrepartieId: offer.productBId?._id || null,
          contrepartieName: offer.productBId?.productName || null,
          tauxEchange: offer.tauxEchange,
          depotId: offer.depotAId?._id || 'N/A',
          depot: offer.depotAId?.siteName || 'N/A',
          depotAdresse: offer.depotAId?.siteAddress || 'N/A',
          detentaire: offer.detentaireAId?.userEmail || 'N/A',
          detentaireId: offer.detentaireAId?._id || null,
          ayantDroit: offer.vendeurId?.userEmail || 'N/A',
          ayantDroitId: offer.vendeurId?._id || null,
          dateCreation: offer.createdAt,
          dateModification: offer.updatedAt,
          isActive: true,
        }),
      );
  }

  /**
   * Lignes « En vente particulier » : échanges privés PENDING. L'initiateur
   * voit le produit A qu'il cède, la contrepartie le produit B qu'elle cède.
   */
  private async getPendingEchangePriveLines(
    userIdObj: Types.ObjectId,
    search?: string,
  ): Promise<ReservedActifLine[]> {
    const transactions = await this.transactionModel
      .find({
        type: TransactionType.ECHANGE_PRIVE,
        status: TransactionStatus.PENDING,
        isActive: true,
        $or: [{ initiatorId: userIdObj }, { recipientId: userIdObj }],
      })
      .sort({ createdAt: -1 })
      .populate([
        {
          path: 'productId',
          select: 'productName codeCPC productImage prixUnitaire',
        },
        {
          path: 'contrepartieId',
          select: 'productName codeCPC productImage prixUnitaire',
        },
        { path: 'siteOrigineId', select: 'siteName siteAddress' },
        { path: 'siteDestinationId', select: 'siteName siteAddress' },
        { path: 'detentaire', select: 'userName userFirstname userEmail' },
        { path: 'initiatorId', select: 'userName userFirstname userEmail' },
        { path: 'recipientId', select: 'userName userFirstname userEmail' },
      ])
      .lean<LeanEchangePrive[]>()
      .exec();

    const userId = userIdObj.toString();
    return transactions
      .map((tx): ReservedActifLine => {
        const isInitiator = tx.initiatorId?._id?.toString() === userId;
        const meta = tx.metadata ?? {};
        const product = isInitiator ? tx.productId : tx.contrepartieId;
        const site = isInitiator ? tx.siteOrigineId : tx.siteDestinationId;
        const quantite = (isInitiator ? tx.quantite : meta.quantiteB) ?? 0;
        const owner = isInitiator ? tx.initiatorId : tx.recipientId;
        return {
          id: tx._id,
          ids: [tx._id.toString()],
          transactionNumber: tx.transactionNumber,
          type: 'ECHANGE_PRIVE',
          statut: 'EN_VENTE_PARTICULIER',
          productId: product?._id || 'N/A',
          productName: product?.productName || 'N/A',
          productCode: product?.codeCPC || 'N/A',
          productImage: product?.productImage || null,
          quantite,
          quantiteEnAttente: quantite,
          quantiteDisponible: 0,
          quantiteATransferer: 0,
          quantiteMaxTransferable: 0,
          quantiteRestantAVirer: 0,
          prixUnitaire: product?.prixUnitaire ?? null,
          valeurTotale: 0,
          depotId: site?._id || 'N/A',
          depot: site?.siteName || 'N/A',
          depotAdresse: site?.siteAddress || 'N/A',
          detentaire: isInitiator ? tx.detentaire?.userEmail || 'N/A' : 'N/A',
          detentaireId: isInitiator
            ? tx.detentaire?._id || null
            : meta.detentaireBId || null,
          ayantDroit: owner?.userEmail || 'N/A',
          ayantDroitId: owner?._id || null,
          dateCreation: tx.createdAt,
          dateModification: tx.updatedAt,
          isActive: true,
        };
      })
      .filter((line) =>
        this.matchesSearch(search, line.productName, line.transactionNumber),
      );
  }

  /**
   * Fusionne les lignes d'actifs par (productId + depotId + status + type) — mode group=true.
   * Les quantités sont sommées, les ids cumulés, le statut agrégé (PENDING si
   * au moins une ligne en attente, sinon APPROVED) et les ayant-droits unifiés.
   */
  private groupActifLines(lines: any[]): any[] {
    const grouped = new Map<string, any>();

    for (const line of lines) {
      const key = `${line.productId || 'N/A'}|${line.depotId || 'N/A'}|${line.statut || 'N/A'}|${line.type || 'N/A'}`;
      const q = line.quantite || 0;
      const qAtt = line.quantiteEnAttente || 0;

      if (grouped.has(key)) {
        const existing = grouped.get(key);
        existing.ids.push(...(line.ids || []));
        existing.quantite += q;
        existing.quantiteEnAttente += qAtt;
        existing.quantiteDisponible = Math.max(
          0,
          existing.quantite - existing.quantiteEnAttente,
        );
        existing.valeurTotale =
          existing.quantiteDisponible * (existing.prixUnitaire || 1);
        existing.statut =
          Array.isArray(existing.statut) || Array.isArray(line.statut)
            ? [
                ...new Set([
                  ...(Array.isArray(existing.statut)
                    ? existing.statut
                    : [existing.statut]),
                  ...(Array.isArray(line.statut) ? line.statut : [line.statut]),
                ]),
              ]
            : existing.statut === line.statut
              ? existing.statut
              : [existing.statut, line.statut];
        if (line.ayantDroit && line.ayantDroit !== 'N/A') {
          if (!existing.ayantDroits.includes(line.ayantDroit)) {
            existing.ayantDroits.push(line.ayantDroit);
          }
        }
        if (
          line.dateCreation &&
          new Date(line.dateCreation) > new Date(existing.dateCreation)
        ) {
          existing.dateCreation = line.dateCreation;
        }
        if (
          line.dateModification &&
          new Date(line.dateModification) > new Date(existing.dateModification)
        ) {
          existing.dateModification = line.dateModification;
        }
      } else {
        grouped.set(key, {
          ...line,
          ids: [...(line.ids || [])],
          ayantDroits:
            line.ayantDroit && line.ayantDroit !== 'N/A'
              ? [...new Set([...(line.ayantDroits || []), line.ayantDroit])]
              : [...(line.ayantDroits || [])],
        });
      }
    }

    return Array.from(grouped.values()).sort(
      (a, b) =>
        new Date(b.dateCreation).getTime() - new Date(a.dateCreation).getTime(),
    );
  }

  /**
   * Fusionne les lignes de passifs par (productId + depotId + status + type + ayantDroitId).
   * Contrairement à groupActifLines, la clé inclut l'ayant droit afin de ne JAMAIS
   * fusionner des passifs appartenant à des ayants droit différents (bug historique).
   */
  private groupPassifLines(lines: any[]): any[] {
    const grouped = new Map<string, any>();

    for (const line of lines) {
      const key = `${line.productId || 'N/A'}|${line.depotId || 'N/A'}|${line.status || 'N/A'}|${line.type || 'N/A'}|${line.ayantDroitId || 'N/A'}`;
      const q = line.quantite || 0;
      const qAtt = line.quantiteEnAttente || 0;

      if (grouped.has(key)) {
        const existing = grouped.get(key);
        existing.ids.push(...(line.ids || []));
        existing.quantite += q;
        existing.quantiteEnAttente += qAtt;
        existing.quantiteDisponible = Math.max(
          0,
          existing.quantite - existing.quantiteEnAttente,
        );
        if (
          line.dateCreation &&
          new Date(line.dateCreation) > new Date(existing.dateCreation)
        ) {
          existing.dateCreation = line.dateCreation;
        }
        if (
          line.dateModification &&
          new Date(line.dateModification) > new Date(existing.dateModification)
        ) {
          existing.dateModification = line.dateModification;
        }
      } else {
        grouped.set(key, {
          ...line,
          ids: [...(line.ids || [])],
          ayantDroits:
            line.ayantDroit && line.ayantDroit !== 'N/A'
              ? [...new Set([...(line.ayantDroits || []), line.ayantDroit])]
              : [...(line.ayantDroits || [])],
        });
      }
    }

    return Array.from(grouped.values()).sort(
      (a, b) =>
        new Date(b.dateCreation).getTime() - new Date(a.dateCreation).getTime(),
    );
  }
  /**
   * Récupère les PASSIFS BRUTS (Stock Movement + Transaction) pour un utilisateur avec pagination et search
   * Ceci affiche les passifs créés par TOUS les mouvements (Stock Movement + Transaction)
   * C'est l'endpoint critique pour afficher les passifs du /stock/depot
   */
  async getPassifsWithPagination(
    userId: string,
    page: number = 1,
    limit: number = 10,
    search?: string,
    group: boolean = false,
  ): Promise<{
    data: any[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  }> {
    const userIdObj = new Types.ObjectId(userId);
    const skip = (page - 1) * limit;

    // 1. Récupérer les PENDING DEPOT où l'utilisateur est le destinataire (passifs en attente)
    // Le passif est une dette du dépositaire (recipient) envers le déposant (initiator)
    const pendingDepots = (await this.transactionModel
      .find({
        type: TransactionType.DEPOT,
        status: TransactionStatus.PENDING,
        $or: [{ recipientId: userIdObj }, { initiatorId: userIdObj }],
        isActive: true,
      })
      .sort({ createdAt: -1 })
      .populate([
        {
          path: 'productId',
          select: 'productName codeCPC productImage prixUnitaire productVolume',
        },
        {
          path: 'siteDestinationId',
          select: 'siteId siteName siteAddress location siteUserID',
          populate: {
            path: 'siteUserID',
            select: 'userName userFirstname userEmail userPhone',
          },
        },
        {
          path: 'detentaire',
          select: 'userName userFirstname userEmail userPhone',
        },
        {
          path: 'ayant_droit',
          select: 'userName userFirstname userEmail userPhone',
        },
      ])
      .lean()
      .exec()) as any[];

    // Formater les dépôts en attente en passifs
    const pendingPassifs = (pendingDepots || [])
      .filter((tx: any) => {
        if (!search) return true;
        const searchLower = search.toLowerCase();
        const productName = tx.productId?.productName?.toLowerCase() || '';
        const txNumber = tx.transactionNumber?.toLowerCase() || '';
        return (
          productName.includes(searchLower) || txNumber.includes(searchLower)
        );
      })
      .map((tx: any) => ({
        id: tx._id,
        transactionNumber: tx.transactionNumber,
        type: 'DEPOT',
        statut: TransactionStatus.PENDING,
        productId: tx.productId?._id || 'N/A',
        productName: tx.productId?.productName || 'N/A',
        productCode: tx.productId?.codeCPC || 'N/A',
        productImage: tx.productId?.productImage || null,
        quantite: tx.quantite,
        prixUnitaire: tx.prixUnitaire,
        valeurTotale: (tx.quantite || 0) * (tx.prixUnitaire || 0),
        depotId: tx.siteDestinationId?._id || 'N/A',
        depot: tx.siteDestinationId?.siteName || 'N/A',
        depotAdresse: tx.siteDestinationId?.siteAddress || 'N/A',
        detentaire: tx.detentaire ? tx.detentaire.userEmail || 'N/A' : 'N/A',
        ayantDroit: tx.ayant_droit ? tx.ayant_droit.userEmail || 'N/A' : 'N/A',
        detentaireId: tx.detentaire?._id || null,
        ayantDroitId: tx.ayant_droit?._id || null,
        role: tx.recipientId?.toString() === userId ? 'DEBITEUR' : 'CREANCIER',
        dateCreation: tx.createdAt,
        dateModification: tx.updatedAt,
        isActive: true,
      }));

    // 1b. Récupérer les RETRAITS PENDING où l'utilisateur est le détenteur.
    // Ils ne diminuent pas encore la dette confirmée, mais constituent une
    // réservation qui doit être visible dans le ledger des passifs.
    const pendingRetraits = (await this.transactionModel
      .find({
        type: TransactionType.RETRAIT,
        status: TransactionStatus.PENDING,
        recipientId: userIdObj,
        isActive: true,
      })
      .sort({ createdAt: -1 })
      .populate([
        {
          path: 'productId',
          select: 'productName codeCPC productImage prixUnitaire productVolume',
        },
        {
          path: 'siteOrigineId',
          select: 'siteId siteName siteAddress location siteUserID',
          populate: {
            path: 'siteUserID',
            select: 'userName userFirstname userEmail ',
          },
        },
        {
          path: 'detentaire',
          select: 'userName userFirstname userEmail userPhone',
        },
        {
          path: 'ayant_droit',
          select: 'userName userFirstname userEmail userPhone',
        },
      ])
      .lean()
      .exec()) as any[];

    const pendingRetraitPassifs = (pendingRetraits || [])
      .filter((tx: any) => {
        if (!search) return true;
        const searchLower = search.toLowerCase();
        return (
          (tx.productId?.productName?.toLowerCase() || '').includes(
            searchLower,
          ) || (tx.transactionNumber?.toLowerCase() || '').includes(searchLower)
        );
      })
      .map((tx: any) => ({
        id: tx._id,
        transactionNumber: tx.transactionNumber,
        type: 'RETRAIT',
        statut: TransactionStatus.PENDING,
        productId: tx.productId?._id || 'N/A',
        productName: tx.productId?.productName || 'N/A',
        productCode: tx.productId?.codeCPC || 'N/A',
        productImage: tx.productId?.productImage || null,
        quantite: tx.quantite,
        prixUnitaire: tx.prixUnitaire,
        valeurTotale: (tx.quantite || 0) * (tx.prixUnitaire || 0),
        depotId: tx.siteOrigineId?._id || 'N/A',
        depot: tx.siteOrigineId?.siteName || 'N/A',
        depotAdresse: tx.siteOrigineId?.siteAddress || 'N/A',
        detentaire: tx.detentaire ? tx.detentaire.userEmail || 'N/A' : 'N/A',
        ayantDroit: tx.ayant_droit ? tx.ayant_droit.userEmail || 'N/A' : 'N/A',
        detentaireId: tx.detentaire?._id || null,
        ayantDroitId: tx.ayant_droit?._id || null,
        role: tx.recipientId?.toString() === userId ? 'DEBITEUR' : 'CREANCIER',
        dateCreation: tx.createdAt,
        dateModification: tx.updatedAt,
        isActive: true,
        isReservation: true,
      }));

    // 2. Récupérer les passifs confirmés
    const filter: any = {
      $or: [{ userId: userIdObj }, { ayant_droit: userIdObj }],
      isActive: true,
    };

    if (search) {
      try {
        const searchObjId = new Types.ObjectId(search);
        filter.$or = [{ productId: searchObjId }, { depotId: searchObjId }];
      } catch {
        // ignorer si pas un ObjectId valide
      }
    }

    const [confirmedPassifs] = await Promise.all([
      this.passifModel
        .find(filter)
        .sort({ createdAt: -1 })
        .populate([
          {
            path: 'productId',
            select:
              'productName codeCPC productImage prixUnitaire productVolume',
          },
          {
            path: 'depotId',
            select: 'siteId siteName siteAddress location siteUserID',
            populate: {
              path: 'siteUserID',
              select: 'userName userFirstname userEmail',
            },
          },
          {
            path: 'detentaire',
            select: 'userName userFirstname userEmail userPhone',
          },
          {
            path: 'ayant_droit',
            select: 'userName userFirstname userEmail userPhone',
          },
        ])
        .lean()
        .exec() as any,
    ]);

    const formattedConfirmed = (confirmedPassifs || []).map((passif: any) => ({
      id: passif._id,
      transactionNumber: null,
      type: 'PASSIF',
      statut: TransactionStatus.APPROVED,
      productId: passif.productId?._id || 'N/A',
      productName: passif.productId?.productName || 'N/A',
      productCode: passif.productId?.codeCPC || 'N/A',
      productImage: passif.productId?.productImage || null,
      quantite: passif.quantite,
      quantiteEnAttente: passif.quantiteEnAttente || 0,
      quantiteDisponible: Math.max(
        0,
        passif.quantite - (passif.quantiteEnAttente || 0),
      ),
      prixUnitaire: passif.prixUnitaire,
      valeurTotale: (passif.quantite || 0) * (passif.prixUnitaire || 0),
      depotId: passif.depotId?._id || 'N/A',
      depot: passif.depotId?.siteName || 'N/A',
      depotAdresse: passif.depotId?.siteAddress || 'N/A',
      detentaire: passif.detentaire
        ? passif.detentaire.userEmail || 'N/A'
        : 'N/A',
      ayantDroit: passif.ayant_droit
        ? passif.ayant_droit.userEmail || 'N/A'
        : 'N/A',
      detentaireId: passif.detentaire?._id || null,
      ayantDroitId: passif.ayant_droit?._id || null,
      role: passif.userId?.toString() === userId ? 'DEBITEUR' : 'CREANCIER',
      dateCreation: passif.createdAt,
      dateModification: passif.updatedAt,
      isActive: passif.isActive,
    }));

    // 3. Fusionner, trier par date décroissante, paginer
    // Défaut: une ligne par enregistrement (dégroupé).
    // Si group=true: les lignes sont fusionnées par (productId + depotId) —
    // quantités sommées, ids cumulés, statuts et ayant-droits agrégés.
    const merged = [
      ...pendingPassifs,
      ...pendingRetraitPassifs,
      ...formattedConfirmed,
    ].sort(
      (a, b) =>
        new Date(b.dateCreation).getTime() - new Date(a.dateCreation).getTime(),
    );

    const finalLines = group ? this.groupPassifLines(merged) : merged;

    const total = finalLines.length;
    const data = finalLines.slice(skip, skip + limit);

    return {
      data,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  /**
   * Statistique de tous les actifs  et passifs
   *qui peut afficher dans le dashboard
   */
  async getActifsAndPassifsStats(userId: string): Promise<{
    actifs: number;
    passifs: number;
    quantiteTotaleActifs: number;
    quantiteTotalePassifs: number;
  }> {
    const userIdObj = new Types.ObjectId(userId);

    // Calculer les statistiques des actifs
    const actifsStats = await this.actifModel.aggregate([
      {
        $match: { userId: userIdObj },
      },
      {
        $group: {
          _id: null,
          actifs: { $sum: 1 },
          quantiteTotaleActifs: {
            $sum: '$quantite',
          },
        },
      },
    ]);

    // Calculer les statistiques des passifs
    const passifsStats = await this.passifModel.aggregate([
      {
        $match: { userId: userIdObj },
      },
      {
        $group: {
          _id: null,
          passifs: { $sum: 1 },
          quantiteTotalePassifs: {
            $sum: '$quantite',
          },
        },
      },
    ]);

    return {
      actifs: actifsStats[0]?.actifs || 0,
      passifs: passifsStats[0]?.passifs || 0,
      quantiteTotaleActifs: actifsStats[0]?.quantiteTotaleActifs || 0,
      quantiteTotalePassifs: passifsStats[0]?.quantiteTotalePassifs || 0,
    };
  }

  /**
   * Statistique des actifs et passifs par site
   */
  async getActifsAndPassifsStatsBySite(userId: string): Promise<{
    actifs: number;
    passifs: number;
    quantiteTotaleActifs: number;
    quantiteTotalePassifs: number;
  }> {
    const userIdObj = new Types.ObjectId(userId);

    // Calculer les statistiques des actifs
    const actifsStats = await this.actifModel.aggregate([
      {
        $match: { userId: userIdObj },
      },
      {
        $group: {
          _id: null,
          actifs: { $sum: 1 },
          quantiteTotaleActifs: {
            $sum: '$quantite',
          },
        },
      },
    ]);

    // Calculer les statistiques des passifs
    const passifsStats = await this.passifModel.aggregate([
      {
        $match: { userId: userIdObj },
      },
      {
        $group: {
          _id: null,
          passifs: { $sum: 1 },
          quantiteTotalePassifs: {
            $sum: '$quantite',
          },
        },
      },
    ]);

    return {
      actifs: actifsStats[0]?.actifs || 0,
      passifs: passifsStats[0]?.passifs || 0,
      quantiteTotaleActifs: actifsStats[0]?.quantiteTotaleActifs || 0,
      quantiteTotalePassifs: passifsStats[0]?.quantiteTotalePassifs || 0,
    };
  }

  /**
   * Statistique des actifs et passifs par produit
   */
  async getActifsAndPassifsStatsByProduct(userId: string): Promise<{
    actifs: number;
    passifs: number;
    quantiteTotaleActifs: number;
    quantiteTotalePassifs: number;
  }> {
    const userIdObj = new Types.ObjectId(userId);

    // Calculer les statistiques des actifs
    const actifsStats = await this.actifModel.aggregate([
      {
        $match: { userId: userIdObj },
      },
      {
        $group: {
          _id: null,
          actifs: { $sum: 1 },
          quantiteTotaleActifs: {
            $sum: '$quantite',
          },
        },
      },
    ]);

    // Calculer les statistiques des passifs
    const passifsStats = await this.passifModel.aggregate([
      {
        $match: { userId: userIdObj },
      },
      {
        $group: {
          _id: null,
          passifs: { $sum: 1 },
          quantiteTotalePassifs: {
            $sum: '$quantite',
          },
        },
      },
    ]);

    return {
      actifs: actifsStats[0]?.actifs || 0,
      passifs: passifsStats[0]?.passifs || 0,
      quantiteTotaleActifs: actifsStats[0]?.quantiteTotaleActifs || 0,
      quantiteTotalePassifs: passifsStats[0]?.quantiteTotalePassifs || 0,
    };
  }

  /**
   * Statistique des actifs et passifs avec détails par produit
   */
  async getActifsAndPassifsWithDetailsByProduct(userId: string): Promise<{
    actifs: number;
    passifs: number;
    quantiteTotaleActifs: number;
    quantiteTotalePassifs: number;
    actifsDetails: any[];
    passifsDetails: any[];
  }> {
    const userIdObj = new Types.ObjectId(userId);

    // Calculer les statistiques des actifs
    const actifsStats = await this.actifModel.aggregate([
      {
        $match: { userId: userIdObj },
      },
      {
        $group: {
          _id: null,
          actifs: { $sum: 1 },
          quantiteTotaleActifs: {
            $sum: '$quantite',
          },
        },
      },
    ]);

    // Calculer les statistiques des passifs
    const passifsStats = await this.passifModel.aggregate([
      {
        $match: { userId: userIdObj },
      },
      {
        $group: {
          _id: null,
          passifs: { $sum: 1 },
          quantiteTotalePassifs: {
            $sum: '$quantite',
          },
        },
      },
    ]);

    // Récupérer les détails des actifs
    const actifsDetails = await this.actifModel
      .find({
        userId: userIdObj,
      })
      .populate([
        {
          path: 'productId',
          select: 'productName codeCPC productImage',
        },
        {
          path: 'depotId',
          select: 'siteName',
        },
      ]);

    // Récupérer les détails des passifs
    const passifsDetails = await this.passifModel
      .find({
        userId: userIdObj,
      })
      .populate([
        {
          path: 'productId',
          select: 'productName codeCPC productImage',
        },
        {
          path: 'depotId',
          select: 'siteName',
        },
      ]);

    return {
      actifs: actifsStats[0]?.actifs || 0,
      passifs: passifsStats[0]?.passifs || 0,
      quantiteTotaleActifs: actifsStats[0]?.quantiteTotaleActifs || 0,
      quantiteTotalePassifs: passifsStats[0]?.quantiteTotalePassifs || 0,
      actifsDetails,
      passifsDetails,
    };
  }
}
