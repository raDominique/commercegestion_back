import { PaginationResult } from './../../shared/interfaces/pagination.interface';
import {
  Injectable,
  BadRequestException,
  ForbiddenException,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { ulid } from 'ulid';
import {
  Transaction,
  TransactionDocument,
  TransactionType,
  TransactionStatus,
} from './transactions.schema';
import {
  CreateDepositDto,
  CreateReturnDto,
  CreateInitializationDto,
  CreateVenteDto,
  CreateEchangePriveDto,
  CreateVirementDroitDto,
  ApproveTransactionDto,
  RejectTransactionDto,
} from './dto/create-transaction.dto';
import {
  BulkCreateDepositDto,
  BulkCreateReturnDto,
  BulkCreateInitializationDto,
  BulkCreateVenteDto,
  BulkCreateEchangePriveDto,
  BulkCreateVirementDroitDto,
  BulkApproveTransactionsDto,
  BulkRejectTransactionsDto,
} from './dto/bulk-transaction.dto';
import { ReturnAllDto, WithdrawableQueryDto } from './dto/return-all.dto';
import { BulkResult, runBulk } from '../../shared/bulk';
import { ActifsService } from '../actifs/actifs.service';
import { PassifsService } from '../passifs/passifs.service';
import {
  MailService,
  OperationMailParams,
} from '../../shared/mail/mail.service';
import { ProductService } from '../products/products.service';
import { roundToDecimales } from '../products/product-precision';
import { StockService } from '../stock/stock.service';
import { MovementType } from '../stock/stock-movement.schema';
import { CreateMovementDto } from '../stock/dto/create-movement.dto';
import { UsersService } from '../users/users.service';
import { SiteService } from '../sites/sites.service';
import { LoggerService } from 'src/common/logger/logger.service';
import {
  ExportService,
  ExportResult,
} from '../../shared/export/export.service';
import { NotificationsService } from '../../shared/notifications/notifications.service';
import { CustodyPolicyService } from '../custody/custody-policy.service';

/** Position retirable chez un détenteur (retrait intégral). */
export interface WithdrawablePosition {
  actifId: string;
  productId: string;
  productName: string | null;
  siteOrigineId: string;
  siteName: string | null;
  detentaireId: string;
  /** quantite - quantiteEnAttente de l'actif */
  disponible: number;
  /** Solde déposé non retiré (null en auto-retrait) */
  soldeDepose: number | null;
  quantiteRetirable: number;
  prixUnitaire: number;
}

/** Paramètres d'un transfert de droit (voir applyRightTransfer). */
export interface RightTransferParams {
  detentaireId: string;
  depotId: string;
  productId: string;
  fromId: string;
  toId: string;
  quantite: number;
  /**
   * Virement de droit : le détenteur qui cède peut virer tout ce qu'il
   * détient sur le site, sa part propre pouvant devenir négative.
   */
  allowHolderOverdraft?: boolean;
}

/**
 * Transaction dont les mouvements sont déjà appliqués (échange public,
 * échéance de convention) : elle est enregistrée directement APPROVED.
 */
export interface AppliedTransactionInput {
  transactionNumber?: string;
  type: TransactionType;
  initiatorId: string;
  recipientId: string;
  productId: string;
  siteOrigineId: string;
  siteDestinationId: string;
  quantite: number;
  detentaireId: string;
  ayantDroitId: string;
  contrepartieId?: string;
  rapportEchange?: number;
  observations?: string;
  metadata?: Record<string, unknown>;
}

/** Utilisateur authentifié qui agit sur une transaction. */
export interface TransactionActor {
  userId: string;
  isAdmin: boolean;
}

@Injectable()
export class TransactionsService {
  logger: any;
  constructor(
    @InjectModel(Transaction.name)
    private readonly transactionModel: Model<TransactionDocument>,
    private readonly actifsService: ActifsService,
    private readonly passifsService: PassifsService,
    private readonly productService: ProductService,
    private readonly mailService: MailService,
    private readonly stockService: StockService,
    private readonly usersService: UsersService,
    private readonly siteService: SiteService,
    private readonly loggers: LoggerService,
    private readonly exportService: ExportService,
    private readonly notificationsService: NotificationsService,
    @Optional() private readonly custodyPolicy?: CustodyPolicyService,
  ) {}

  /**
   * Génère un numéro de transaction unique avec ULID
   * ULID = Universally Unique Lexicographically Sortable Identifier
   * Format: 26 caractères alphanumériques (case-insensitive)
   * Avantages:
   * - Monotone (sortable par timestamp)
   * - Unique sans collision
   * - Plus court qu'UUID
   * - Lisible
   */
  generateTransactionNumber(): string {
    return ulid();
  }

  /**
   * Transfert d'un droit sur un dépôt, sans mouvement physique : `fromId`
   * cède `quantite` de `productId` détenu par `detentaireId` sur `depotId`
   * à `toId`. Le détenteur reste débiteur ; seul son créancier change.
   *
   * Brique commune au virement de droit, à l'échange public et aux
   * échéances de convention. N'enregistre aucune transaction.
   */
  async applyRightTransfer(params: RightTransferParams): Promise<void> {
    const { detentaireId, depotId, productId, fromId, toId, quantite } = params;

    await this.actifsService.transferAyantDroitWithinDetentaire({
      detentaireId,
      depotId,
      productId,
      fromAyantDroitId: fromId,
      toAyantDroitId: toId,
      quantite,
      prixUnitaire: 0,
      allowHolderOverdraft: params.allowHolderOverdraft,
    });

    await this.passifsService.decreasePassifByCreditor(
      detentaireId,
      productId,
      fromId,
      quantite,
    );
    await this.passifsService.addOrIncreasePassif(
      detentaireId,
      depotId,
      productId,
      quantite,
      toId,
    );
  }

  /**
   * Enregistre au grand livre une transaction dont les mouvements ont déjà
   * été appliqués par l'appelant. Aucune notification n'est envoyée.
   */
  async recordAppliedTransaction(
    input: AppliedTransactionInput,
  ): Promise<TransactionDocument> {
    const transaction = new this.transactionModel({
      transactionNumber:
        input.transactionNumber ?? this.generateTransactionNumber(),
      type: input.type,
      status: TransactionStatus.APPROVED,
      initiatorId: new Types.ObjectId(input.initiatorId),
      recipientId: new Types.ObjectId(input.recipientId),
      productId: new Types.ObjectId(input.productId),
      siteOrigineId: new Types.ObjectId(input.siteOrigineId),
      siteDestinationId: new Types.ObjectId(input.siteDestinationId),
      quantite: input.quantite,
      prixUnitaire: null,
      contrepartieId: input.contrepartieId
        ? new Types.ObjectId(input.contrepartieId)
        : null,
      rapportEchange: input.rapportEchange ?? null,
      detentaire: new Types.ObjectId(input.detentaireId),
      ayant_droit: new Types.ObjectId(input.ayantDroitId),
      observations: input.observations ?? null,
      isActive: true,
      approvedAt: new Date(),
      approuveurId: new Types.ObjectId(input.initiatorId),
      metadata: input.metadata ?? {},
    });
    return transaction.save();
  }

  /**
   * Crée une transaction de dépôt
   * Le dépôt transfère un produit d'un utilisateur vers un autre
   * Le déposant perd l'actif, le recevant gagne l'actif, et un passif est créé pour le recevant envers le déposant
   * NOTE: Les mouvements d'actifs/passifs sont appliqués uniquement lors de l'approbation
   *
   * @param deposantId utilisateur connecté : il ne peut déposer que ses
   *   propres actifs (ayant_droit).
   */
  async createDeposit(
    createDepositDto: CreateDepositDto,
    deposantId: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    if (createDepositDto.ayant_droit !== deposantId) {
      throw new ForbiddenException(
        'Dépôt impossible : vous ne pouvez déposer que vos propres actifs (ayant_droit = utilisateur connecté).',
      );
    }
    await this.productService.assertQuantityPrecision(
      createDepositDto.productId,
      createDepositDto.quantite,
    );
    // RG-REL-06 : relation de garde active couvrant le produit (si exigée).
    await this.custodyPolicy?.assertCanDeposit(
      createDepositDto.ayant_droit,
      createDepositDto.detentaire,
      createDepositDto.productId,
    );

    const transactionNumber = this.generateTransactionNumber();

    const transaction = new this.transactionModel({
      transactionNumber,
      type: TransactionType.DEPOT,
      status: TransactionStatus.PENDING,
      initiatorId: new Types.ObjectId(createDepositDto.ayant_droit),
      recipientId: new Types.ObjectId(createDepositDto.detentaire),
      productId: new Types.ObjectId(createDepositDto.productId),
      siteOrigineId: new Types.ObjectId(createDepositDto.siteOrigineId),
      siteDestinationId: new Types.ObjectId(createDepositDto.siteDestinationId),
      quantite: createDepositDto.quantite,
      prixUnitaire: createDepositDto.prixUnitaire || null,
      detentaire: new Types.ObjectId(createDepositDto.detentaire),
      ayant_droit: new Types.ObjectId(createDepositDto.ayant_droit),
      observations: createDepositDto.observations || null,
      isActive: true,
    });

    const savedTransaction = await transaction.save();

    // Envoyer la notification de création (fire-and-forget)
    this.sendCreationNotification(savedTransaction).catch((error) => {
      console.error('Failed to send creation notification:', error);
    });

    // Mettre la quantité en attente dans l'actif du déposant (site d'origine)
    // La quantité réelle n'est pas diminuée tant que la transaction n'est pas approuvée
    try {
      await this.actifsService.reserveActif(
        createDepositDto.ayant_droit,
        createDepositDto.siteOrigineId,
        createDepositDto.productId,
        createDepositDto.quantite,
      );
    } catch (error) {
      if (error instanceof NotFoundException) {
        console.warn(
          `[reserveActif] Aucun actif existant pour le dépôt (ayant_droit=${createDepositDto.ayant_droit}, site=${createDepositDto.siteOrigineId}, product=${createDepositDto.productId}). Le stock est considéré comme externe.`,
        );
      } else {
        console.error(
          `[reserveActif] Erreur inattendue lors de la réservation:`,
          error,
        );
        throw error;
      }
    }
    return {
      status: 'success',
      message:
        "Transaction de dépôt créée avec succès et en attente d'approbation",
      data: [savedTransaction],
      total: 1,
    };
  }

  /**
   * Crée une transaction de retour
   * Le retour transfère un produit du recevant au propriétaire
   */
  async createReturn(
    createReturnDto: CreateReturnDto,
    retrayantId: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    // La quantité à retirer doit être disponible dans les actifs de la personne
    // qui effectue le retrait: on ne peut retirer que depuis ses propres actifs.
    if (retrayantId !== createReturnDto.ayant_droit) {
      throw new BadRequestException(
        'Retrait impossible: la quantité à retirer doit être disponible dans les actifs de la personne qui effectue le retrait (ayant_droit = utilisateur connecté).',
      );
    }

    // Même site d'origine et de destination :
    // - auto-retrait (détenteur = retrayant) : accepté. Le site de destination
    //   n'étant plus provisionné à la création, seule la réservation porte sur
    //   la ligne (disponible -q pendant l'attente) et l'approbation retire puis
    //   remet q sur ce site (solde inchangé, mouvement historisé) ;
    // - chez un tiers : refusé, la marchandise doit quitter le site du détenteur.
    if (
      createReturnDto.siteOrigineId === createReturnDto.siteDestinationId &&
      createReturnDto.detentaire !== retrayantId
    ) {
      throw new BadRequestException(
        "Retrait impossible: chez un autre détenteur, le site de destination doit être différent du site d'origine.",
      );
    }

    // Validation métier préalable à tout retrait:
    // 1. Un dépôt approuvé doit exister vers le même membre (detentaire)
    // 2. Seuls les éléments déposés (produit & quantité) peuvent être retirés
    // 3. La quantité à retirer doit être disponible dans les actifs du retrayant
    await this.productService.assertQuantityPrecision(
      createReturnDto.productId,
      createReturnDto.quantite,
    );
    await this.assertWithdrawalEligibility(createReturnDto, retrayantId);

    // Réservation PENDING pour le retrait:
    // - Retrayant: réserve sa créance chez le détenteur (site origine)
    // - Détenteur: réserve son stock détenu (site origine) + son passif
    // Le site de destination n'est alimenté qu'à l'approbation : le provisionner
    // dès la création comptait la marchandise sur les deux sites pendant
    // l'attente (total doublé).
    const { detentaire, productId, siteOrigineId, quantite } = createReturnDto;

    // 1. Réserve sur l'actif du retrayant chez le détenteur (siteOrigineId)
    await this.actifsService.reserveActif(
      retrayantId,
      siteOrigineId,
      productId,
      quantite,
      { detentaireId: detentaire, ayantDroitId: retrayantId },
    );

    // 2. Réserve la ligne miroir du détenteur uniquement s'il est distinct du
    // retrayant. Sans cette garde, un retrait de son propre stock réserve puis
    // soustrait deux fois la même ligne d'actif.
    if (detentaire !== retrayantId) {
      await this.actifsService.reserveActif(
        detentaire,
        siteOrigineId,
        productId,
        quantite,
        { detentaireId: detentaire, ayantDroitId: retrayantId },
      );

      // 3. Réserve sur le passif du détenteur envers le retrayant
      await this.passifsService.reservePassif(
        detentaire,
        productId,
        retrayantId,
        quantite,
      );
    }

    const transactionNumber = this.generateTransactionNumber();

    const transaction = new this.transactionModel({
      transactionNumber,
      type: TransactionType.RETRAIT,
      status: TransactionStatus.PENDING,
      initiatorId: new Types.ObjectId(retrayantId),
      recipientId: new Types.ObjectId(createReturnDto.detentaire),
      productId: new Types.ObjectId(createReturnDto.productId),
      siteOrigineId: new Types.ObjectId(createReturnDto.siteOrigineId),
      siteDestinationId: new Types.ObjectId(createReturnDto.siteDestinationId),
      quantite: createReturnDto.quantite,
      prixUnitaire: createReturnDto.prixUnitaire || null,
      detentaire: new Types.ObjectId(createReturnDto.detentaire),
      ayant_droit: new Types.ObjectId(createReturnDto.ayant_droit),
      observations: createReturnDto.observations || null,
      destinationProvisioned: false,
      isActive: true,
    });

    const savedTransaction = await transaction.save();

    // Envoyer la notification de création (fire-and-forget)
    this.sendCreationNotification(savedTransaction).catch((error) => {
      console.error('Failed to send creation notification:', error);
    });

    return {
      status: 'success',
      message:
        "Transaction de retour créée avec succès et en attente d'approbation",
      data: [savedTransaction],
      total: 1,
    };
  }

  /**
   * Valide les conditions préalables à un retrait (RETRAIT) auprès d'un membre X.
   *
   * Règles métier:
   * 1. Un dépôt approuvé doit avoir été effectué vers le même membre (detentaire X):
   *    "Il faut effectuer un dépôt vers un membre X pour pouvoir faire un retrait
   *    auprès de ce même membre X."
   * 2. Seuls les éléments déposés peuvent faire l'objet d'un retrait:
   *    la quantité cumulée retirée ne peut pas dépasser la quantité cumulée déposée
   *    (produit & quantité).
   * 3. La quantité à retirer doit être disponible dans les actifs de la personne
   *    qui effectue le retrait (l'ayant-droit).
   */
  private async assertWithdrawalEligibility(
    dto: CreateReturnDto,
    retrayantId: string,
  ): Promise<void> {
    const { detentaire, productId, siteOrigineId, quantite } = dto;
    const ayant_droit = retrayantId;

    // --- Règles 1 & 2: dépôt préalable + plafond "déposé non retiré" ---
    // Ne concernent que le retrait chez un tiers. En auto-retrait (détenteur =
    // retrayant), le stock peut venir d'une initialisation, d'un achat ou d'un
    // retrait précédent : seule la disponibilité (règle 3) compte.
    if (detentaire !== retrayantId) {
      const { totalDepose, soldeDepose } = await this.getSoldeDepose(
        ayant_droit,
        detentaire,
        productId,
        siteOrigineId,
      );

      if (totalDepose <= 0) {
        throw new BadRequestException(
          `Retrait impossible: aucun dépôt approuvé de ce produit vers le membre ${detentaire} sur ce site. Un dépôt préalable vers ce membre est requis avant tout retrait.`,
        );
      }

      if (quantite > soldeDepose) {
        throw new BadRequestException(
          `Quantité à retirer (${quantite}) supérieure au solde déposé et non encore retiré (${soldeDepose}). Seuls les éléments déposés (produit & quantité) peuvent faire l'objet d'un retrait.`,
        );
      }
    }

    // --- Règle 3: disponibilité dans les actifs de la personne qui retire ---
    // Disponible = quantite - quantiteEnAttente (les réservations des retraits
    // déjà en attente ne sont pas retirables une seconde fois).
    const actifDisponible =
      await this.actifsService.findOwnActifHeldByDetentaire({
        userId: ayant_droit,
        detentaireId: detentaire,
        productId,
        depotId: siteOrigineId,
        minDisponible: quantite,
      });

    if (!actifDisponible) {
      const actif = await this.actifsService.findOwnActifHeldByDetentaire({
        userId: ayant_droit,
        detentaireId: detentaire,
        productId,
        depotId: siteOrigineId,
      });
      const disponible = actif
        ? actif.quantite - (actif.quantiteEnAttente ?? 0)
        : 0;
      throw new BadRequestException(
        `Quantité insuffisante dans vos actifs auprès de ce membre. Disponible: ${disponible}, Demandé: ${quantite}.`,
      );
    }
  }

  /**
   * Solde déposé et non encore retiré par `ayantDroitId` chez `detentaireId`
   * pour un produit sur un site (dépôts APPROVED - retraits APPROVED).
   * Pour un retrait, le site d'origine correspond au site de destination de
   * la transaction DÉPÔT qui a créé l'actif.
   */
  private async getSoldeDepose(
    ayantDroitId: string,
    detentaireId: string,
    productId: string,
    siteId: string,
  ): Promise<{ totalDepose: number; soldeDepose: number }> {
    const [depots, retraits] = await Promise.all([
      this.transactionModel
        .find({
          type: TransactionType.DEPOT,
          status: TransactionStatus.APPROVED,
          ayant_droit: new Types.ObjectId(ayantDroitId),
          detentaire: new Types.ObjectId(detentaireId),
          productId: new Types.ObjectId(productId),
          siteDestinationId: new Types.ObjectId(siteId),
          isActive: true,
        })
        .select('quantite')
        .lean()
        .exec(),
      this.transactionModel
        .find({
          type: TransactionType.RETRAIT,
          // La marchandise a quitté le détenteur dès sa validation, même si
          // la réception n'est pas encore confirmée.
          status: {
            $in: [
              TransactionStatus.APPROVED,
              TransactionStatus.AWAITING_CONFIRMATION,
            ],
          },
          ayant_droit: new Types.ObjectId(ayantDroitId),
          detentaire: new Types.ObjectId(detentaireId),
          productId: new Types.ObjectId(productId),
          siteOrigineId: new Types.ObjectId(siteId),
          isActive: true,
        })
        .select('quantite')
        .lean()
        .exec(),
    ]);

    const totalDepose = depots.reduce((sum, d) => sum + (d.quantite || 0), 0);
    const totalRetire = retraits.reduce((sum, r) => sum + (r.quantite || 0), 0);
    return { totalDepose, soldeDepose: totalDepose - totalRetire };
  }

  // ===================== RETRAIT INTÉGRAL PAR DÉTENTEUR =====================

  /**
   * Positions que `userId` peut retirer chez `detentaireId` (lui-même compris).
   * Quantité retirable = disponible de l'actif, plafonnée au solde déposé non
   * retiré quand le détenteur est un tiers (règles 1 & 2 du retrait).
   */
  async computeWithdrawable(
    userId: string,
    detentaireId: string,
    filters: { siteId?: string; productId?: string } = {},
  ): Promise<{
    retirables: WithdrawablePosition[];
    exclues: (WithdrawablePosition & { motif: string })[];
  }> {
    const actifs = await this.actifsService.findWithdrawableActifs(
      userId,
      detentaireId,
      filters,
    );
    const isSelf = detentaireId === userId;
    const retirables: WithdrawablePosition[] = [];
    const exclues: (WithdrawablePosition & { motif: string })[] = [];

    // productId / depotId sont peuplés par findWithdrawableActifs.
    type Populated = {
      _id: Types.ObjectId;
      productName?: string;
      siteName?: string;
    };
    const refOf = (ref: unknown): Populated => {
      if (ref instanceof Types.ObjectId) return { _id: ref };
      return ref as Populated;
    };

    for (const actif of actifs) {
      const product = refOf(actif.productId);
      const site = refOf(actif.depotId);
      const productId = product._id.toString();
      const siteId = site._id.toString();
      const disponible = actif.quantite - (actif.quantiteEnAttente ?? 0);

      let soldeDepose: number | null = null;
      let motif: string | null = null;
      let quantiteRetirable = disponible;

      if (!isSelf) {
        const solde = await this.getSoldeDepose(
          userId,
          detentaireId,
          productId,
          siteId,
        );
        soldeDepose = solde.soldeDepose;
        quantiteRetirable = Math.min(disponible, Math.max(0, soldeDepose));
        if (solde.totalDepose <= 0) {
          motif =
            'Aucun dépôt approuvé de votre part vers ce détenteur sur ce site (actif reçu par virement ou vente) : retrait non autorisé.';
        } else if (quantiteRetirable <= 0) {
          motif = 'Le solde déposé a déjà été entièrement retiré.';
        }
      }

      const position: WithdrawablePosition = {
        actifId: String(actif._id),
        productId,
        productName: product.productName ?? null,
        siteOrigineId: siteId,
        siteName: site.siteName ?? null,
        detentaireId,
        disponible,
        soldeDepose,
        quantiteRetirable: Math.max(0, quantiteRetirable),
        prixUnitaire: actif.prixUnitaire ?? 0,
      };

      if (motif || position.quantiteRetirable <= 0) {
        exclues.push({ ...position, motif: motif ?? 'Rien à retirer.' });
      } else {
        retirables.push(position);
      }
    }

    return { retirables, exclues };
  }

  /** Aperçu du retrait intégral (GET return/withdrawable). */
  async getWithdrawable(userId: string, query: WithdrawableQueryDto) {
    const { retirables, exclues } = await this.computeWithdrawable(
      userId,
      query.detentaireId,
      { siteId: query.siteId, productId: query.productId },
    );
    return {
      status: 'success',
      message: `${retirables.length} position(s) retirable(s), ${exclues.length} exclue(s)`,
      data: retirables,
      total: retirables.length,
      exclues,
    };
  }

  /**
   * Retrait intégral : crée un RETRAIT (PENDING) par position retirable chez
   * le détenteur, pour toute la quantité retirable, vers le site choisi.
   */
  async createReturnAll(
    dto: ReturnAllDto,
    userId: string,
  ): Promise<
    BulkResult<TransactionDocument> & {
      exclues: (WithdrawablePosition & { motif: string })[];
    }
  > {
    const { retirables, exclues } = await this.computeWithdrawable(
      userId,
      dto.detentaireId,
      { siteId: dto.siteId, productId: dto.productId },
    );

    if (!retirables.length) {
      throw new BadRequestException(
        'Aucune position retirable chez ce détenteur avec ces filtres.',
      );
    }

    const result = await runBulk(
      retirables,
      async (position) =>
        this.firstTransaction(
          await this.createReturn(
            {
              detentaire: dto.detentaireId,
              ayant_droit: userId,
              productId: position.productId,
              siteOrigineId: position.siteOrigineId,
              siteDestinationId: dto.siteDestinationId,
              quantite: position.quantiteRetirable,
              prixUnitaire: position.prixUnitaire,
              observations: dto.observations,
            },
            userId,
          ),
        ),
      { idOf: (position) => position.actifId },
    );

    return { ...result, exclues };
  }

  /**
   * Crée une transaction d'initialisation de stock
   */
  async createInitialization(
    createInitDto: CreateInitializationDto,
    userId: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    await this.productService.assertQuantityPrecision(
      createInitDto.productId,
      createInitDto.quantite,
    );
    const transactionNumber = this.generateTransactionNumber();

    const transaction = new this.transactionModel({
      transactionNumber,
      type: TransactionType.INITIALISATION,
      status: TransactionStatus.APPROVED, // Initialisation est approuvée immédiatement
      initiatorId: new Types.ObjectId(userId),
      recipientId: new Types.ObjectId(userId),
      productId: new Types.ObjectId(createInitDto.productId),
      siteOrigineId: new Types.ObjectId(createInitDto.siteOrigineId),
      siteDestinationId: new Types.ObjectId(createInitDto.siteOrigineId),
      quantite: createInitDto.quantite,
      prixUnitaire: createInitDto.prixUnitaire || null,
      detentaire: new Types.ObjectId(userId),
      ayant_droit: new Types.ObjectId(userId),
      observations: createInitDto.observations || null,
      isActive: true,
      approvedAt: new Date(), // Date d'approbation immédiate
    });

    const savedTransaction = await transaction.save();

    // Faire update l'Actif du produit pour refléter la nouvelle quantité initialisée
    await this.actifsService.addOrIncreaseActif(
      userId, // userId: Propriétaire du bilan
      createInitDto.siteOrigineId, // depotId: Site d'initialisation
      createInitDto.productId, // productId: Le produit
      createInitDto.quantite, // quantite
      createInitDto.prixUnitaire || 0, // prixUnitaire
      userId, // detentaireId: Qui garde le produit (l'initialisateur)
      userId, // ayantDroitId: Qui possède le produit (l'initialisateur)
    );

    // Envoyer la notification de création (fire-and-forget)
    this.sendCreationNotification(savedTransaction).catch((error) => {
      console.error('Failed to send creation notification:', error);
    });

    return {
      status: 'success',
      message:
        "Transaction d'initialisation créée avec succès et en attente d'approbation",
      data: [savedTransaction],
      total: 1,
    };
  }

  /**
   * Crée une transaction d'achat/vente (VENTE)
   * L'acheteur initie l'achat, la quantite est réservée chez le vendeur
   */
  async createVente(
    createVenteDto: CreateVenteDto,
    acheteurId: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    await this.productService.assertQuantityPrecision(
      createVenteDto.productId,
      createVenteDto.quantite,
    );
    const transactionNumber = this.generateTransactionNumber();

    const contrepartieId = createVenteDto.contrepartieId
      ? new Types.ObjectId(createVenteDto.contrepartieId)
      : null;
    // La contrepartie est arrondie à la précision de son propre produit.
    const quantiteContrepartie = contrepartieId
      ? roundToDecimales(
          createVenteDto.quantite * createVenteDto.rapportEchange,
          await this.productService.getDecimales(
            createVenteDto.contrepartieId!,
          ),
        )
      : 0;

    const transaction = new this.transactionModel({
      transactionNumber,
      type: TransactionType.VENTE,
      status: TransactionStatus.PENDING,
      initiatorId: new Types.ObjectId(acheteurId),
      recipientId: new Types.ObjectId(createVenteDto.vendeurId),
      productId: new Types.ObjectId(createVenteDto.productId),
      contrepartieId,
      rapportEchange: createVenteDto.rapportEchange,
      siteOrigineId: new Types.ObjectId(createVenteDto.siteOrigineId),
      siteDestinationId: createVenteDto.siteDestinationId
        ? new Types.ObjectId(createVenteDto.siteDestinationId)
        : new Types.ObjectId(createVenteDto.siteOrigineId),
      quantite: createVenteDto.quantite,
      prixUnitaire: contrepartieId ? null : createVenteDto.rapportEchange,
      detentaire: new Types.ObjectId(createVenteDto.vendeurId),
      ayant_droit: new Types.ObjectId(acheteurId),
      observations: createVenteDto.observations || null,
      isActive: true,
    });

    const savedTransaction = await transaction.save();

    // Réserver la quantite du produit chez le vendeur
    await this.actifsService.decreaseActifForVente(
      createVenteDto.vendeurId,
      createVenteDto.siteOrigineId,
      createVenteDto.productId,
      createVenteDto.quantite,
    );

    // Si contrepartie produit : réserver aussi la contrepartie chez l'acheteur
    if (contrepartieId && quantiteContrepartie > 0) {
      const contrepartieSiteId =
        createVenteDto.siteDestinationId || createVenteDto.siteOrigineId;
      await this.actifsService.decreaseActif(
        acheteurId,
        contrepartieSiteId,
        createVenteDto.contrepartieId!,
        quantiteContrepartie,
      );
    }

    // Envoyer la notification de création (fire-and-forget)
    this.sendCreationNotification(savedTransaction).catch((error) => {
      console.error('Failed to send creation notification:', error);
    });

    return {
      status: 'success',
      message:
        "Transaction d'achat/vente créée avec succès et en attente d'approbation",
      data: [savedTransaction],
      total: 1,
    };
  }

  /**
   * Échange privé de droits (écran « Achat/Vente », cahier des charges §4.3).
   * L'initiateur (Agent1) cède X de A détenu par detA sur depotA ; la
   * contrepartie (Agent2) cède Y = X × rapport de B détenu par detB sur
   * depotB. Les deux quantités sont réservées (« En vente particulier »)
   * jusqu'à la décision d'Agent2. Aucun mouvement physique.
   */
  async createEchangePrive(
    dto: CreateEchangePriveDto,
    initiatorId: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    if (dto.contrepartieUserId === initiatorId) {
      throw new BadRequestException(
        'La contrepartie doit être un autre membre',
      );
    }
    if (dto.productAId === dto.productBId) {
      throw new BadRequestException(
        'Le produit de contrepartie doit être différent du produit cédé',
      );
    }
    await this.productService.assertQuantityPrecision(
      dto.productAId,
      dto.quantiteA,
    );
    const quantiteB = roundToDecimales(
      dto.quantiteA * dto.rapportEchange,
      await this.productService.getDecimales(dto.productBId),
    );
    if (quantiteB <= 0) {
      throw new BadRequestException(
        'Quantité trop faible : la contrepartie arrondie est nulle',
      );
    }
    await this.siteService.assertSiteBelongsTo(dto.depotAId, dto.detentaireAId);
    await this.siteService.assertSiteBelongsTo(dto.depotBId, dto.detentaireBId);

    const sideA = {
      ownerId: initiatorId,
      detentaireId: dto.detentaireAId,
      depotId: dto.depotAId,
      productId: dto.productAId,
      quantite: dto.quantiteA,
    };
    const sideB = {
      ownerId: dto.contrepartieUserId,
      detentaireId: dto.detentaireBId,
      depotId: dto.depotBId,
      productId: dto.productBId,
      quantite: quantiteB,
    };

    try {
      await this.actifsService.reserveRightHeldAt(sideA);
    } catch (error) {
      throw new BadRequestException(
        `Quantité de produit cédé insuffisante : ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    try {
      await this.actifsService.reserveRightHeldAt(sideB);
    } catch (error) {
      await this.actifsService.releaseRightHeldAt(sideA);
      throw new BadRequestException(
        `Quantité de contrepartie insuffisante chez la contrepartie : ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    let saved: TransactionDocument;
    try {
      saved = await new this.transactionModel({
        transactionNumber: this.generateTransactionNumber(),
        type: TransactionType.ECHANGE_PRIVE,
        status: TransactionStatus.PENDING,
        initiatorId: new Types.ObjectId(initiatorId),
        recipientId: new Types.ObjectId(dto.contrepartieUserId),
        productId: new Types.ObjectId(dto.productAId),
        siteOrigineId: new Types.ObjectId(dto.depotAId),
        siteDestinationId: new Types.ObjectId(dto.depotBId),
        quantite: dto.quantiteA,
        prixUnitaire: null,
        contrepartieId: new Types.ObjectId(dto.productBId),
        rapportEchange: dto.rapportEchange,
        detentaire: new Types.ObjectId(dto.detentaireAId),
        ayant_droit: new Types.ObjectId(initiatorId),
        observations: dto.observations || null,
        isActive: true,
        metadata: {
          quantiteB,
          productBId: dto.productBId,
          detentaireBId: dto.detentaireBId,
          depotBId: dto.depotBId,
        },
      }).save();
    } catch (error) {
      await this.actifsService.releaseRightHeldAt(sideB);
      await this.actifsService.releaseRightHeldAt(sideA);
      throw error;
    }

    this.sendCreationNotification(saved).catch((error) => {
      console.error('Failed to send creation notification:', error);
    });

    return {
      status: 'success',
      message:
        'Échange privé créé avec succès et en attente de validation par la contrepartie',
      data: [saved],
      total: 1,
    };
  }

  async createEchangePriveBulk(
    dto: BulkCreateEchangePriveDto,
    initiatorId: string,
  ): Promise<BulkResult<TransactionDocument>> {
    return runBulk(dto.items, async (item) =>
      this.firstTransaction(await this.createEchangePrive(item, initiatorId)),
    );
  }

  /** Les deux côtés d'un échange privé, tels qu'ils ont été réservés. */
  private echangePriveSides(transaction: TransactionDocument) {
    const meta = (transaction.metadata ?? {}) as {
      quantiteB?: number;
      productBId?: string;
      detentaireBId?: string;
      depotBId?: string;
    };
    if (!meta.quantiteB || !meta.productBId || !meta.detentaireBId) {
      throw new BadRequestException(
        `Échange privé ${transaction.transactionNumber} incomplet (contrepartie manquante)`,
      );
    }
    const agent1 = transaction.initiatorId.toString();
    const agent2 = transaction.recipientId.toString();
    return {
      agent1,
      agent2,
      sideA: {
        ownerId: agent1,
        detentaireId: transaction.detentaire.toString(),
        depotId: transaction.siteOrigineId.toString(),
        productId: transaction.productId.toString(),
        quantite: transaction.quantite,
      },
      sideB: {
        ownerId: agent2,
        detentaireId: String(meta.detentaireBId),
        depotId: String(meta.depotBId ?? transaction.siteDestinationId),
        productId: String(meta.productBId),
        quantite: meta.quantiteB,
      },
    };
  }

  /**
   * Validation d'un échange privé : les réservations sont levées puis les
   * deux droits changent de main (8 mouvements élémentaires, voir
   * « Mouvement Echange privé actifs.xlsx »). En cas d'échec sur B, le
   * transfert de A est inversé et les réservations sont reposées.
   */
  private async applyEchangePriveMovements(
    transaction: TransactionDocument,
  ): Promise<void> {
    const { agent1, agent2, sideA, sideB } =
      this.echangePriveSides(transaction);

    await this.actifsService.releaseRightHeldAt(sideA);
    await this.actifsService.releaseRightHeldAt(sideB);

    const restoreReservations = async () => {
      for (const side of [sideA, sideB]) {
        try {
          await this.actifsService.reserveRightHeldAt(side);
        } catch (error) {
          console.error(
            `[echange-prive ${transaction.transactionNumber}] Réservation non reposée: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    };

    try {
      await this.applyRightTransfer({
        detentaireId: sideA.detentaireId,
        depotId: sideA.depotId,
        productId: sideA.productId,
        fromId: agent1,
        toId: agent2,
        quantite: sideA.quantite,
      });
    } catch (error) {
      await restoreReservations();
      throw error;
    }

    try {
      await this.applyRightTransfer({
        detentaireId: sideB.detentaireId,
        depotId: sideB.depotId,
        productId: sideB.productId,
        fromId: agent2,
        toId: agent1,
        quantite: sideB.quantite,
      });
    } catch (error) {
      try {
        await this.applyRightTransfer({
          detentaireId: sideA.detentaireId,
          depotId: sideA.depotId,
          productId: sideA.productId,
          fromId: agent2,
          toId: agent1,
          quantite: sideA.quantite,
        });
      } catch (compensationError) {
        console.error(
          `[echange-prive ${transaction.transactionNumber}] Retour du droit sur A impossible: ${compensationError instanceof Error ? compensationError.message : String(compensationError)}`,
        );
      }
      await restoreReservations();
      throw error;
    }
  }

  /**
   * Virement de droit auprès d'un bénéficiaire tiers
   * X (ayant-droit/propriétaire) transfère ses droits sur un dépôt chez Y (détenteur) vers Z.
   * Opération validée immédiatement (pas de mouvement physique).
   */
  async createVirementDroit(
    dto: CreateVirementDroitDto,
    initiatorId: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    await this.productService.assertQuantityPrecision(
      dto.productId,
      dto.quantite,
    );
    const transactionNumber = this.generateTransactionNumber();

    // Chez un autre détenteur, X ne peut virer que ses propres droits. Sur
    // son propre site, toute quantité détenue est virable (retour client du
    // 10/12/2026) : son solde Actif − Passif peut devenir négatif. Le
    // détenteur reste débiteur ; seul le créancier change.
    await this.applyRightTransfer({
      detentaireId: dto.detentaireId,
      depotId: dto.siteId,
      productId: dto.productId,
      fromId: initiatorId,
      toId: dto.beneficiaryId,
      quantite: dto.quantite,
      allowHolderOverdraft: true,
    });

    const transaction = new this.transactionModel({
      transactionNumber,
      type: TransactionType.VIREMENT_DROIT,
      status: TransactionStatus.APPROVED,
      initiatorId: new Types.ObjectId(initiatorId),
      recipientId: new Types.ObjectId(dto.beneficiaryId),
      productId: new Types.ObjectId(dto.productId),
      siteOrigineId: new Types.ObjectId(dto.siteId),
      siteDestinationId: new Types.ObjectId(dto.siteId),
      quantite: dto.quantite,
      prixUnitaire: null,
      detentaire: new Types.ObjectId(dto.detentaireId),
      ayant_droit: new Types.ObjectId(dto.beneficiaryId),
      observations: dto.observations || null,
      isActive: true,
      approvedAt: new Date(),
      approuveurId: new Types.ObjectId(initiatorId),
      metadata: {
        previousAyantDroitId: initiatorId,
        beneficiaryId: dto.beneficiaryId,
        detentaireId: dto.detentaireId,
      },
    });

    const savedTransaction = await transaction.save();

    // Notifications: X, Y, Z
    this.sendVirementDroitNotifications(
      savedTransaction,
      initiatorId,
      dto.detentaireId,
      dto.beneficiaryId,
    ).catch((error) =>
      console.error('Failed to send virement notifications:', error),
    );

    return {
      status: 'success',
      message: 'Virement de droit effectué avec succès',
      data: [savedTransaction],
      total: 1,
    };
  }

  // ===================== OPÉRATIONS BULK =====================
  // Chaque élément passe par la méthode unitaire correspondante (mêmes règles
  // métier, emails et notifications). Voir runBulk pour la sémantique.

  async createDepositBulk(
    dto: BulkCreateDepositDto,
    deposantId: string,
  ): Promise<BulkResult<TransactionDocument>> {
    return runBulk(dto.items, async (item) =>
      this.firstTransaction(await this.createDeposit(item, deposantId)),
    );
  }

  async createReturnBulk(
    dto: BulkCreateReturnDto,
    retrayantId: string,
  ): Promise<BulkResult<TransactionDocument>> {
    return runBulk(dto.items, async (item) =>
      this.firstTransaction(await this.createReturn(item, retrayantId)),
    );
  }

  async createInitializationBulk(
    dto: BulkCreateInitializationDto,
    userId: string,
  ): Promise<BulkResult<TransactionDocument>> {
    return runBulk(dto.items, async (item) =>
      this.firstTransaction(await this.createInitialization(item, userId)),
    );
  }

  /** Lignes de l'écran « Virement de droit » (voir ActifsService.getVirementSources). */
  async getVirementSources(
    userId: string,
    query: { search?: string; page?: number; limit?: number },
  ) {
    return this.actifsService.getVirementSources(userId, query);
  }

  async createVirementDroitBulk(
    dto: BulkCreateVirementDroitDto,
    initiatorId: string,
  ): Promise<BulkResult<TransactionDocument>> {
    return runBulk(dto.items, async (item) =>
      this.firstTransaction(await this.createVirementDroit(item, initiatorId)),
    );
  }

  async createVenteBulk(
    dto: BulkCreateVenteDto,
    acheteurId: string,
  ): Promise<BulkResult<TransactionDocument>> {
    return runBulk(dto.items, async (item) =>
      this.firstTransaction(await this.createVente(item, acheteurId)),
    );
  }

  /**
   * Approuve plusieurs transactions PENDING. L'approbateur est l'utilisateur
   * authentifié (jamais un id fourni dans le body).
   */
  async approveTransactionsBulk(
    dto: BulkApproveTransactionsDto,
    actor: TransactionActor,
  ): Promise<BulkResult<TransactionDocument>> {
    return runBulk(
      dto.ids,
      async (id) =>
        this.firstTransaction(
          await this.approveTransaction(
            id,
            { observations: dto.observations },
            actor,
          ),
        ),
      { idOf: (id) => id },
    );
  }

  /**
   * Rejette plusieurs transactions PENDING avec le même motif. Le rejeteur est
   * l'utilisateur authentifié.
   */
  async rejectTransactionsBulk(
    dto: BulkRejectTransactionsDto,
    actor: TransactionActor,
  ): Promise<BulkResult<TransactionDocument>> {
    return runBulk(
      dto.ids,
      async (id) =>
        this.firstTransaction(
          await this.rejectTransaction(
            id,
            { motifRejet: dto.motifRejet },
            actor,
          ),
        ),
      { idOf: (id) => id },
    );
  }

  private firstTransaction(
    result: PaginationResult<TransactionDocument>,
  ): TransactionDocument {
    const transaction = result.data?.[0];
    if (!transaction) {
      throw new Error("L'opération n'a renvoyé aucune transaction");
    }
    return transaction;
  }

  /**
   * Approuve une transaction
   * Cela génère les mouvements d'actifs et de passifs correspondants.
   * Seul le destinataire (ou un Admin) peut approuver.
   *
   * RETRAIT chez un autre détenteur : l'approbation libère la marchandise
   * mais la transaction passe en AWAITING_CONFIRMATION ; elle ne devient
   * APPROVED qu'à la confirmation de réception par le retrayant.
   */
  async approveTransaction(
    transactionId: string,
    approveDto: ApproveTransactionDto,
    actor: TransactionActor,
  ): Promise<PaginationResult<TransactionDocument>> {
    const transaction = await this.transactionModel.findById(transactionId);

    if (!transaction) {
      throw new NotFoundException(`Transaction ${transactionId} not found`);
    }

    this.assertCanDecide(transaction, actor);

    if (transaction.status !== TransactionStatus.PENDING) {
      throw new BadRequestException(
        `Cannot approve transaction with status: ${transaction.status}`,
      );
    }

    // Préparer l'approbation en mémoire. Les écritures comptables doivent être
    // créées avant de rendre la transaction APPROVED persistante : autrement,
    // une erreur pendant applyTransactionMovements fait disparaître le dépôt de
    // la liste PENDING sans créer les actifs/passifs correspondants.
    transaction.status = this.requiresReceptionConfirmation(transaction)
      ? TransactionStatus.AWAITING_CONFIRMATION
      : TransactionStatus.APPROVED;
    transaction.approuveurId = new Types.ObjectId(actor.userId);
    transaction.approvedAt = new Date();

    if (approveDto.observations) {
      transaction.observations = approveDto.observations;
    }

    // Contrôle de couverture : on refuse une approbation qui créerait un passif
    // sans actif suffisant correspondant.
    await this.ensureActifCoverage(transaction);

    // Appliquer les mouvements d'actifs/passifs selon le type
    // (processDepot gère déjà confirmPendingActif pour les dépôts)
    await this.applyTransactionMovements(transaction);

    // Ne persister le nouveau statut qu'une fois tous les mouvements appliqués.
    const updatedTransaction = await transaction.save();

    // Envoyer la notification d'approbation (fire-and-forget)
    this.sendApprovalNotification(updatedTransaction, actor.userId).catch(
      (error) => {
        console.error('Failed to send approval notification:', error);
      },
    );

    if (updatedTransaction.status === TransactionStatus.AWAITING_CONFIRMATION) {
      this.notifyAwaitingConfirmation(updatedTransaction).catch((error) =>
        console.error('Failed to send confirmation request:', error),
      );
    }

    return {
      status: 'success',
      message:
        updatedTransaction.status === TransactionStatus.AWAITING_CONFIRMATION
          ? 'Retrait validé par le détenteur ; en attente de la confirmation de réception'
          : 'Transaction approuvée avec succès et mouvements appliqués',
      data: [updatedTransaction],
      total: 1,
    };
  }

  /**
   * Rejette une transaction. Seul le destinataire (ou un Admin) peut rejeter.
   */
  async rejectTransaction(
    transactionId: string,
    rejectDto: RejectTransactionDto,
    actor: TransactionActor,
  ): Promise<PaginationResult<TransactionDocument>> {
    const transaction = await this.transactionModel.findById(transactionId);

    if (!transaction) {
      throw new NotFoundException(`Transaction ${transactionId} not found`);
    }

    this.assertCanDecide(transaction, actor);

    if (transaction.status !== TransactionStatus.PENDING) {
      throw new BadRequestException(
        `Cannot reject transaction with status: ${transaction.status}`,
      );
    }

    transaction.status = TransactionStatus.REJECTED;
    transaction.approuveurId = new Types.ObjectId(actor.userId);
    transaction.motifRejet = rejectDto.motifRejet;
    transaction.approvedAt = new Date();

    const updatedTransaction = await transaction.save();

    await this.releaseReservations(transaction);

    // Envoyer la notification de rejet (fire-and-forget)
    this.sendRejectionNotification(
      updatedTransaction,
      rejectDto.motifRejet,
      actor.userId,
    ).catch((error) => {
      console.error('Failed to send rejection notification:', error);
    });

    return {
      status: 'success',
      message: 'Transaction rejetée avec succès',
      data: [updatedTransaction],
      total: 1,
    };
  }

  /**
   * Annule une transaction PENDING. Réservé à son initiateur, tant que le
   * destinataire n'a pas statué. Les réservations sont libérées comme pour
   * un rejet.
   */
  async cancelTransaction(
    transactionId: string,
    userId: string,
    motif?: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    if (!Types.ObjectId.isValid(transactionId)) {
      throw new BadRequestException('Identifiant de transaction invalide');
    }

    // Passage de statut atomique : deux annulations (ou une annulation et une
    // approbation) simultanées ne peuvent pas réussir toutes les deux.
    const cancelled = await this.transactionModel.findOneAndUpdate(
      {
        _id: new Types.ObjectId(transactionId),
        initiatorId: new Types.ObjectId(userId),
        status: TransactionStatus.PENDING,
      },
      {
        $set: {
          status: TransactionStatus.CANCELLED,
          cancelledAt: new Date(),
          motifAnnulation: motif?.trim() || null,
        },
      },
      { new: true },
    );

    if (!cancelled) {
      const existing = await this.transactionModel.findById(transactionId);
      if (!existing) {
        throw new NotFoundException(`Transaction ${transactionId} not found`);
      }
      if (existing.initiatorId?.toString() !== userId) {
        throw new ForbiddenException(
          "Seul l'initiateur peut annuler cette transaction",
        );
      }
      throw new BadRequestException(
        `Impossible d'annuler une transaction au statut ${existing.status}`,
      );
    }

    await this.releaseReservations(cancelled);

    this.sendCancellationNotification(cancelled).catch((error) =>
      console.error('Failed to send cancellation notification:', error),
    );

    return {
      status: 'success',
      message: 'Transaction annulée',
      data: [cancelled],
      total: 1,
    };
  }

  /**
   * Troisième étape d'un retrait : le retrayant confirme avoir reçu la
   * marchandise. La quantité arrivée au site de destination cesse d'être
   * « en attente » et la transaction devient APPROVED.
   */
  async confirmReception(
    transactionId: string,
    userId: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    if (!Types.ObjectId.isValid(transactionId)) {
      throw new BadRequestException('Identifiant de transaction invalide');
    }

    const filter = {
      _id: new Types.ObjectId(transactionId),
      initiatorId: new Types.ObjectId(userId),
      status: TransactionStatus.AWAITING_CONFIRMATION,
    };

    const transaction = await this.transactionModel.findOne(filter);
    if (!transaction) {
      const existing = await this.transactionModel.findById(transactionId);
      if (!existing) {
        throw new NotFoundException(`Transaction ${transactionId} not found`);
      }
      if (existing.initiatorId?.toString() !== userId) {
        throw new ForbiddenException(
          'Seul le retrayant peut confirmer la réception',
        );
      }
      throw new BadRequestException(
        `Aucune réception à confirmer : la transaction est au statut ${existing.status}`,
      );
    }

    // Réserver la confirmation avant de toucher aux actifs : une seconde
    // confirmation simultanée échoue ici.
    const confirmed = await this.transactionModel.findOneAndUpdate(
      filter,
      {
        $set: {
          status: TransactionStatus.APPROVED,
          confirmedAt: new Date(),
          confirmedBy: new Types.ObjectId(userId),
        },
      },
      { new: true },
    );
    if (!confirmed) {
      throw new BadRequestException('La réception a déjà été confirmée');
    }

    const ayantDroitId = transaction.ayant_droit.toString();
    try {
      await this.actifsService.confirmPendingActifAtDestination(
        ayantDroitId,
        transaction.siteDestinationId.toString(),
        transaction.productId.toString(),
        transaction.quantite,
      );
    } catch (error) {
      // Revenir à l'état précédent pour permettre une nouvelle tentative.
      await this.transactionModel.updateOne(
        { _id: transaction._id, status: TransactionStatus.APPROVED },
        {
          $set: {
            status: TransactionStatus.AWAITING_CONFIRMATION,
            confirmedAt: null,
            confirmedBy: null,
          },
        },
      );
      throw error;
    }

    this.sendReceptionConfirmedNotification(confirmed).catch((error) =>
      console.error('Failed to send reception notification:', error),
    );

    return {
      status: 'success',
      message: 'Réception confirmée, retrait terminé',
      data: [confirmed],
      total: 1,
    };
  }

  /**
   * Seul le destinataire de la transaction, ou un Admin, peut l'approuver
   * ou la rejeter.
   */
  private assertCanDecide(
    transaction: TransactionDocument,
    actor: TransactionActor,
  ): void {
    if (actor.isAdmin) return;
    if (transaction.recipientId?.toString() !== actor.userId) {
      throw new ForbiddenException(
        'Seul le destinataire de la transaction ou un administrateur peut la valider ou la rejeter',
      );
    }
  }

  /**
   * Un retrait chez un autre détenteur se termine par une confirmation de
   * réception du retrayant. Un retrait de son propre stock n'en a pas besoin.
   */
  private requiresReceptionConfirmation(
    transaction: TransactionDocument,
  ): boolean {
    return (
      transaction.type === TransactionType.RETRAIT &&
      transaction.detentaire?.toString() !== transaction.ayant_droit?.toString()
    );
  }

  /**
   * Libère ce qui avait été réservé à la création d'une transaction PENDING
   * (rejet ou annulation).
   */
  private async releaseReservations(
    transaction: TransactionDocument,
  ): Promise<void> {
    // Libérer la réservation (en attente) si depot
    if (transaction.type === TransactionType.DEPOT) {
      await this.actifsService.releasePendingActif(
        transaction.ayant_droit.toString(),
        transaction.siteOrigineId.toString(),
        transaction.productId.toString(),
        transaction.quantite,
      );
    } else if (transaction.type === TransactionType.RETRAIT) {
      // Libérer les réservations PENDING du retrait
      const detentaireId = transaction.detentaire.toString();
      const ayantDroitId = transaction.ayant_droit.toString();
      const productId = transaction.productId.toString();
      const siteOrigineId = transaction.siteOrigineId.toString();
      const siteDestinationId = transaction.siteDestinationId.toString();
      const quantite = transaction.quantite;

      // 1. Libérer réservation sur l'actif du retrayant chez le détenteur
      await this.actifsService.releasePendingActif(
        ayantDroitId,
        siteOrigineId,
        productId,
        quantite,
        { detentaireId, ayantDroitId },
      );

      if (detentaireId !== ayantDroitId) {
        // 2. Libérer réservation sur l'actif miroir du détenteur
        await this.actifsService.releasePendingActif(
          detentaireId,
          siteOrigineId,
          productId,
          quantite,
          { detentaireId, ayantDroitId },
        );

        // 3. Libérer réservation sur le passif du détenteur
        await this.passifsService.releasePendingPassif(
          detentaireId,
          productId,
          ayantDroitId,
          quantite,
        );
      }

      // 4. Annuler le provisionnement de retour au site destination
      //    (uniquement pour les retraits créés avant la correction).
      if (transaction.destinationProvisioned !== false) {
        try {
          await this.actifsService.releasePendingIncomingActif(
            ayantDroitId,
            siteDestinationId,
            productId,
            quantite,
          );
        } catch (err) {
          // Ignorer si l'actif n'existe pas encore
          console.warn(
            `[rejectTransaction] Impossible de libérer actif en attente destination: ${err.message}`,
          );
        }
      }
    } else if (transaction.type === TransactionType.ECHANGE_PRIVE) {
      const { sideA, sideB } = this.echangePriveSides(transaction);
      await this.actifsService.releaseRightHeldAt(sideA);
      await this.actifsService.releaseRightHeldAt(sideB);
    } else if (transaction.type === TransactionType.VENTE) {
      // Restaurer la quantite du produit chez le vendeur
      await this.actifsService.addOrIncreaseActif(
        transaction.detentaire.toString(),
        transaction.siteOrigineId.toString(),
        transaction.productId.toString(),
        transaction.quantite,
        transaction.prixUnitaire || 0,
        transaction.detentaire.toString(),
        transaction.detentaire.toString(),
      );

      // Restaurer la contrepartie chez l'acheteur si échange
      if (transaction.contrepartieId) {
        const contrepartieQte = transaction.rapportEchange
          ? Math.round(
              transaction.quantite * transaction.rapportEchange * 1e6,
            ) / 1e6
          : 0;
        if (contrepartieQte > 0) {
          const contrepartieSiteId =
            transaction.siteDestinationId?.toString() ||
            transaction.siteOrigineId.toString();
          const acheteurId = transaction.ayant_droit.toString();
          await this.actifsService.addOrIncreaseActif(
            acheteurId,
            contrepartieSiteId,
            transaction.contrepartieId.toString(),
            contrepartieQte,
            transaction.prixUnitaire || 0,
            acheteurId,
            acheteurId,
          );
        }
      }
    }
  }

  /**
   * Vérifie que l'actif disponible couvre la quantité de la transaction
   * avant d'approuver un retrait ou une vente. Empêche la création d'un passif
   * sans actif correspondant (ticket incohérence actifs/passifs).
   */
  private async ensureActifCoverage(
    transaction: TransactionDocument,
  ): Promise<void> {
    if (
      transaction.type !== TransactionType.RETRAIT &&
      transaction.type !== TransactionType.VENTE
    ) {
      return;
    }

    const detentaireId = transaction.detentaire.toString();
    const ayantDroitId = transaction.ayant_droit.toString();
    const depotId = transaction.siteOrigineId.toString();
    const productId = transaction.productId.toString();

    const actif =
      transaction.type === TransactionType.RETRAIT
        ? await this.actifsService.findOwnActifHeldByDetentaire({
            userId: ayantDroitId,
            detentaireId,
            productId,
            depotId,
            minQuantite: transaction.quantite,
          })
        : await this.actifsService.findDepositedActif({
            detentaireId,
            productId,
            ayantDroitId,
            depotId,
            minQuantite: transaction.quantite,
          });

    if (!actif) {
      throw new BadRequestException(
        `Couverture insuffisante: aucun actif de quantité ${transaction.quantite} disponible pour le produit ${productId} au dépôt ${depotId}.`,
      );
    }
  }

  /**
   * Applique les mouvements d'actifs et passifs
   * Appelle les services appropriés selon le type de transaction
   */
  private async applyTransactionMovements(
    transaction: TransactionDocument,
  ): Promise<void> {
    switch (transaction.type) {
      case TransactionType.DEPOT:
        await this.applyDepositMovements(transaction);
        break;
      case TransactionType.RETRAIT:
        await this.applyReturnMovements(transaction);
        break;
      case TransactionType.INITIALISATION:
        await this.applyInitializationMovements(transaction);
        break;
      case TransactionType.VENTE:
        await this.applyVenteMovements(transaction);
        break;
      case TransactionType.ECHANGE_PRIVE:
        await this.applyEchangePriveMovements(transaction);
        break;
    }
  }

  /**
   * Applique les mouvements pour un dépôt en créant un StockMovement
   * SOLUTION 1: Utilise StockService pour une source de vérité unique
   *
   * Flux:
   * 1. Transaction approuvée
   * 2. Crée un StockMovement type DEPOT
   * 3. StockMovement crée les actifs/passifs et marque isStocker=true
   *
   * Avantages:
   * - Une SOURCE DE VÉRITÉ (StockMovement)
   * - Traçabilité complète (Transaction + StockMovement lié)
   * - Pas de doublons
   * - Facile à audit/debug
   */
  private async applyDepositMovements(
    transaction: TransactionDocument,
  ): Promise<void> {
    try {
      // Construire un DTO pour StockMovement
      const movementDto: CreateMovementDto = {
        siteOrigineId: transaction.siteOrigineId?.toString(),
        siteDestinationId: transaction.siteDestinationId.toString(),
        productId: transaction.productId.toString(),
        quantite: transaction.quantite,
        prixUnitaire: transaction.prixUnitaire || 0,
        detentaire: transaction.recipientId?.toString(),
        ayant_droit: transaction.initiatorId?.toString(),
        observations: `Transaction DEPOT #${transaction.transactionNumber} approuvée`,
      };

      // Appeler StockService pour créer le mouvement
      // Cela crée les actifs/passifs automatiquement
      const stockMovement = await this.stockService.createMovement(
        movementDto,
        transaction.initiatorId.toString(),
        MovementType.DEPOT,
      );

      // Lier la transaction au StockMovement créé. La sauvegarde est faite par
      // approveTransaction après l'application complète des mouvements afin de
      // ne pas valider une transaction dont les écritures ont échoué.
      transaction.linkedStockMovementId = stockMovement._id;
    } catch (error) {
      console.error('Error applying deposit movements:', error);
      throw error;
    }
  }

  /**
   * Applique les mouvements pour un retour (retrait)
   * C'est l'inverse d'un dépôt : l'ayant-droit (propriétaire légal) récupère
   * physiquement la marchandise qui était gardée par le détenteur.
   * - L'ayant-droit sort sa créance du site d'origine
   * - Le détenteur sort l'actif qu'il gardait
   * - L'ayant-droit ré-entre la marchandise sur le site d'arrivée, MAINTENANT en
   *   tant que détenteur (il la détient physiquement) : changement de détenteur visible
   * - Le passif du détenteur envers l'ayant-droit est diminué/supprimé
   *
   * NB: quand le site d'arrivée = site d'origine (retrait non déplacé), l'entrée
   * crée une NOUVELLE ligne d'actif (addOrIncreaseActif ne fusionne qu'avec les
   * lignes actives) afin de ne pas ressusciter l'ancienne ligne archivée qui
   * portait l'ancien détenteur.
   */
  private async applyReturnMovements(
    transaction: TransactionDocument,
  ): Promise<void> {
    try {
      const detentaireId = transaction.detentaire.toString();
      const ayantDroitId = transaction.ayant_droit.toString();
      const productId = transaction.productId.toString();
      const originSiteId = transaction.siteOrigineId.toString();
      const destinationSiteId = transaction.siteDestinationId.toString();
      const quantity = transaction.quantite;
      const unitPrice = transaction.prixUnitaire || 0;

      // 1. Confirmer la réservation sur l'actif du retrayant chez le détenteur (site origine)
      //    Décrémente quantiteEnAttente ET quantite
      await this.actifsService.confirmPendingActif(
        ayantDroitId,
        originSiteId,
        productId,
        quantity,
        { detentaireId, ayantDroitId },
      );

      if (detentaireId !== ayantDroitId) {
        // 2. Confirmer la réservation sur l'actif miroir du détenteur
        await this.actifsService.confirmPendingActif(
          detentaireId,
          originSiteId,
          productId,
          quantity,
          { detentaireId, ayantDroitId },
        );

        // 3. Confirmer la réservation sur le passif du détenteur
        await this.passifsService.confirmPendingPassif(
          detentaireId,
          productId,
          ayantDroitId,
          quantity,
        );
      }

      // 4. Alimenter le site de destination (le retrayant détient désormais).
      if (this.requiresReceptionConfirmation(transaction)) {
        // Retrait chez un autre détenteur : la marchandise arrive « en
        // attente » au site de destination. Elle n'est confirmée qu'à la
        // réception (confirmReception). Les anciens retraits ont déjà été
        // provisionnés en attente à leur création : rien à ajouter.
        if (transaction.destinationProvisioned === false) {
          await this.actifsService.addOrIncreaseActifEnAttente(
            ayantDroitId,
            destinationSiteId,
            productId,
            quantity,
            unitPrice,
            ayantDroitId,
            ayantDroitId,
          );
        }
      } else if (transaction.destinationProvisioned === false) {
        // Nouveau flux : rien n'a été provisionné à la création.
        await this.actifsService.addOrIncreaseActif(
          ayantDroitId,
          destinationSiteId,
          productId,
          quantity,
          unitPrice,
          ayantDroitId, // détenteur = lui-même après retrait
          ayantDroitId, // ayant droit = lui-même
        );
      } else {
        // Retraits créés avant la correction : la quantité a déjà été ajoutée
        // à la création, on retire seulement le marqueur d'attente.
        await this.actifsService.confirmPendingActifAtDestination(
          ayantDroitId,
          destinationSiteId,
          productId,
          quantity,
        );
      }

      console.log(
        'Return movements applied for transaction:',
        transaction.transactionNumber,
      );
    } catch (error) {
      console.error('Error applying return movements:', error);
      throw error;
    }
  }

  /**
   * Applique les mouvements pour une initialisation
   * Crée un nouvel actif avec la quantité spécifiée
   */
  private async applyInitializationMovements(
    transaction: TransactionDocument,
  ): Promise<void> {
    try {
      const initiatorId = transaction.initiatorId.toString();
      const productId = transaction.productId.toString();
      const siteId = transaction.siteOrigineId.toString();
      const quantity = transaction.quantite;
      const unitPrice = transaction.prixUnitaire || 0;

      // 1. Créer un nouvel actif pour l'initiator
      await this.actifsService.addOrIncreaseActif(
        initiatorId, // userId: Propriétaire du bilan
        siteId, // depotId: Site d'initialisation
        productId, // productId: Le produit
        quantity, // quantite
        unitPrice, // prixUnitaire
        initiatorId, // detentaireId: Qui garde le produit
        initiatorId, // ayantDroitId: Qui possède le produit (lui-même)
      );

      // 2. Pas de passif pour l'initialisation (c'est pour l'utilisateur lui-même)

      console.log(
        'Initialization movements applied for transaction:',
        transaction.transactionNumber,
      );
    } catch (error) {
      console.error('Error applying initialization movements:', error);
      throw error;
    }
  }

  /**
   * Applique les mouvements pour un achat/vente (VENTE)
   * Transfère l'actif du vendeur vers l'acheteur
   */
  private async applyVenteMovements(
    transaction: TransactionDocument,
  ): Promise<void> {
    try {
      const vendeurId = transaction.detentaire.toString();
      const acheteurId = transaction.ayant_droit.toString();
      const productId = transaction.productId.toString();
      const siteOrigineId = transaction.siteOrigineId.toString();
      const siteDestinationId = transaction.siteDestinationId.toString();
      const quantity = transaction.quantite;
      const unitPrice = transaction.prixUnitaire || 0;

      // 1. Actif du produit pour l'acheteur
      await this.actifsService.addOrIncreaseActif(
        acheteurId,
        siteDestinationId,
        productId,
        quantity,
        unitPrice,
        acheteurId,
        acheteurId,
      );

      // 2. Transfert du passif du produit
      // Le détenteur (physique) ne doit plus au vendeur, mais à l'acheteur
      const sellerActif = await this.actifsService.findActifLight(
        vendeurId,
        siteOrigineId,
        productId,
      );
      const holderId = sellerActif?.detentaire?.toString() || vendeurId;

      await this.passifsService.decreasePassifByCreditor(
        holderId,
        productId,
        vendeurId,
        quantity,
      );
      await this.passifsService.addOrIncreasePassif(
        holderId,
        siteOrigineId,
        productId,
        quantity,
        acheteurId,
      );

      // 3. Contrepartie (échange ou monnaie)
      if (transaction.contrepartieId) {
        const contrepartieIdStr = transaction.contrepartieId.toString();
        const contrepartieQte = transaction.rapportEchange
          ? Math.round(quantity * transaction.rapportEchange * 1e6) / 1e6
          : 0;

        if (contrepartieQte > 0) {
          // Actif de la contrepartie pour le vendeur (au site de la contrepartie)
          await this.actifsService.addOrIncreaseActif(
            vendeurId,
            siteDestinationId,
            contrepartieIdStr,
            contrepartieQte,
            unitPrice,
            vendeurId,
            vendeurId,
          );

          // Transfert du passif de la contrepartie
          const buyerActif = await this.actifsService.findActifLight(
            acheteurId,
            siteDestinationId,
            contrepartieIdStr,
          );
          const contrepartieHolderId =
            buyerActif?.detentaire?.toString() || acheteurId;

          await this.passifsService.decreasePassifByCreditor(
            contrepartieHolderId,
            contrepartieIdStr,
            acheteurId,
            contrepartieQte,
          );
          await this.passifsService.addOrIncreasePassif(
            contrepartieHolderId,
            siteDestinationId,
            contrepartieIdStr,
            contrepartieQte,
            vendeurId,
          );
        }
      }

      console.log(
        'Vente movements applied for transaction:',
        transaction.transactionNumber,
        `Vendeur: ${vendeurId}, Acheteur: ${acheteurId}, Produit: ${productId}, Quantité: ${quantity}` +
          (transaction.contrepartieId
            ? `, Contrepartie: ${transaction.contrepartieId}`
            : ''),
      );
    } catch (error) {
      console.error('Error applying vente movements:', error);
      throw error;
    }
  }

  /**
   * Récupère les transactions en attente de validation
   */
  async getPendingTransactions(
    recipientId: string,
    page: number = 1,
    limit: number = 10,
  ): Promise<PaginationResult<TransactionDocument>> {
    const skip = (page - 1) * limit;
    const userObjectId = new Types.ObjectId(recipientId);
    // Ce que l'utilisateur doit faire : valider ou rejeter les demandes
    // reçues, et confirmer la réception de ses retraits validés.
    const filter = {
      $or: [
        { recipientId: userObjectId, status: TransactionStatus.PENDING },
        {
          initiatorId: userObjectId,
          status: TransactionStatus.AWAITING_CONFIRMATION,
        },
      ],
    };

    const data = await this.transactionModel
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate([
        'initiatorId',
        'recipientId',
        'productId',
        'siteOrigineId',
        'siteDestinationId',
      ])
      .exec();

    const total = await this.transactionModel.countDocuments(filter);

    return {
      status: 'success',
      message: 'Transactions en attente récupérées avec succès',
      data,
      page,
      limit,
      total,
    };
  }

  /**
   * Récupère toutes les transactions d'un utilisateur
   */
  async getUserTransactions(
    userId: string,
    page: number = 1,
    limit: number = 10,
    status?: TransactionStatus,
    type?: TransactionType,
  ): Promise<PaginationResult<TransactionDocument>> {
    const skip = (page - 1) * limit;
    const query: any = {
      $or: [
        { initiatorId: new Types.ObjectId(userId) },
        { recipientId: new Types.ObjectId(userId) },
      ],
    };

    if (status) {
      query.status = status;
    }

    if (type) {
      query.type = type;
    }

    const data = await this.transactionModel
      .find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate([
        'initiatorId',
        'recipientId',
        'productId',
        'siteOrigineId',
        'siteDestinationId',
      ])
      .exec();

    const total = await this.transactionModel.countDocuments(query);

    return {
      status: 'success',
      message: 'Transactions utilisateur récupérées avec succès',
      data,
      page,
      limit,
      total,
    };
  }

  /**
   * Récupère une transaction par ID
   */
  async getTransactionById(
    transactionId: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    const transaction = await this.transactionModel
      .findById(transactionId)
      .populate([
        'initiatorId',
        'recipientId',
        'productId',
        'siteOrigineId',
        'siteDestinationId',
      ])
      .exec();

    if (!transaction) {
      throw new NotFoundException(`Transaction ${transactionId} not found`);
    }

    return {
      status: 'success',
      message: 'Transaction récupérée avec succès',
      data: [transaction],
      total: 1,
    };
  }

  /**
   * Récupère les transactions par numéro
   */
  async getTransactionByNumber(
    transactionNumber: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    const transaction = await this.transactionModel
      .findOne({ transactionNumber })
      .populate([
        'initiatorId',
        'recipientId',
        'productId',
        'siteOrigineId',
        'siteDestinationId',
      ])
      .exec();

    if (!transaction) {
      throw new NotFoundException(`Transaction ${transactionNumber} not found`);
    }

    return {
      status: 'success',
      message: 'Transaction récupérée avec succès',
      data: [transaction],
      total: 1,
    };
  }

  /**
   * Récupère les transactions validées pour le grand livre
   */
  async getApprovedTransactions(
    userId?: string,
    page: number = 1,
    limit: number = 20,
  ): Promise<PaginationResult<TransactionDocument>> {
    const skip = (page - 1) * limit;
    const query = { status: TransactionStatus.APPROVED };

    if (userId) {
      query['$or'] = [
        { initiatorId: new Types.ObjectId(userId) },
        { recipientId: new Types.ObjectId(userId) },
      ];
    }

    const data = await this.transactionModel
      .find(query)
      .sort({ approvedAt: -1 })
      .skip(skip)
      .limit(limit)
      .populate([
        'initiatorId',
        'recipientId',
        'productId',
        'siteOrigineId',
        'siteDestinationId',
      ])
      .exec();

    const total = await this.transactionModel.countDocuments(query);

    return {
      status: 'success',
      message: 'Transactions approuvées récupérées avec succès',
      data,
      page,
      limit,
      total,
    };
  }

  /**
   * Récupère tous les dépôts APPROUVÉS où l'utilisateur est détenteur
   * et l'ayant-droit est un autre membre, et qui n'ont pas encore fait
   * l'objet d'un virement de droit (VIREMENT_DROIT).
   */
  async getAllDepositAtOthersMe(
    userId: string,
    page: number = 1,
    limit: number = 10,
    search?: string,
    siteId?: string,
    productId?: string,
    detentaireId?: string,
    onlyAtOthers: boolean = false,
  ) {
    // Les transactions constituent un historique et conservent donc les dépôts
    // déjà virés. Les Actifs portent l'état courant : après un VIREMENT_DROIT,
    // la ligne de l'ancien ayant-droit est diminuée ou archivée.
    return this.actifsService.getActiveDepositsAtOthers(userId, {
      detenteurId: detentaireId,
      siteId,
      productId,
      page,
      limit,
      search,
      onlyAtOthers,
    });

    /* Legacy transaction-history lookup kept below temporarily for reference.
     * It must not be used to determine the current state of a deposit.
     */
    const skip = (page - 1) * limit;
    const userObjId = new Types.ObjectId(userId);

    // 1) Trouver les VIREMENT_DROIT effectués sur les dépôts détenus par cet utilisateur
    const virements = await this.transactionModel
      .find({
        type: TransactionType.VIREMENT_DROIT,
        status: TransactionStatus.APPROVED,
        detentaire: { $ne: userObjId },
        ayant_droit: userObjId,
        isActive: true,
      })
      .select('productId detentaire ayant_droit siteOrigineId quantite')
      .lean()
      .exec();

    // Index: (productId|detentaire|siteOrigineId) -> quantité totale virée
    const viredMap = new Map<string, number>();
    for (const v of virements) {
      const key = `${v.productId.toString()}|${v.detentaire?.toString() || ''}|${v.siteOrigineId?.toString() || ''}`;
      viredMap.set(key, (viredMap.get(key) || 0) + v.quantite);
    }

    // 2) Construire la requête MongoDB avec les filtres directs
    const filters: any[] = [
      { type: TransactionType.DEPOT },
      { status: TransactionStatus.APPROVED },
      { detentaire: { $ne: userObjId } },
      { ayant_droit: userObjId },
      { isActive: true },
    ];

    if (productId) {
      filters.push({ productId: new Types.ObjectId(productId) });
    }

    if (siteId) {
      const siteObjId = new Types.ObjectId(siteId);
      filters.push({
        $or: [{ siteOrigineId: siteObjId }, { siteDestinationId: siteObjId }],
      });
    }

    if (detentaireId) {
      filters.push({ detentaire: new Types.ObjectId(detentaireId) });
    }

    const query = filters.length > 1 ? { $and: filters } : filters[0];

    const depots = await this.transactionModel
      .find(query)
      .sort({ createdAt: -1 })
      .populate([
        'initiatorId',
        'recipientId',
        'productId',
        'siteOrigineId',
        'siteDestinationId',
        'detentaire',
        'ayant_droit',
      ])
      .exec();

    // 3) Filtrer ceux dont la totalité de la quantité a déjà été virée
    const getId = (field: any): string => {
      if (!field) return '';
      if (field._id) return field._id.toString();
      return field.toString();
    };

    const filtered = depots.filter((d) => {
      const key = `${getId(d.productId)}|${getId(d.detentaire)}|${getId(d.siteOrigineId)}`;
      const viredQty = viredMap.get(key) || 0;
      return viredQty < d.quantite;
    });

    // 4) Filtre text search (post-filter sur les données peuplées)
    const searchLower = search?.toLowerCase();
    const searched = searchLower
      ? filtered.filter((d) => {
          const productName =
            (d.productId as any)?.productName?.toLowerCase() || '';
          const txNumber = d.transactionNumber?.toLowerCase() || '';
          return (
            productName.includes(searchLower!) ||
            txNumber.includes(searchLower!)
          );
        })
      : filtered;

    const total = searched.length;
    const data = searched.slice(skip, skip + limit);

    return {
      status: 'success',
      message:
        "Dépôts d'autres membres détenus par l'utilisateur sans virement de droit récupérés avec succès",
      data,
      page,
      limit,
      total,
    };
  }

  /**
   * Récupère tous les dépôts approuvés dont le détenteur est différent de
   * l'ayant-droit, sans exclure les dépôts ayant fait l'objet d'un virement.
   */
  async getAllDepositAtOthersWithVirement(
    page: number = 1,
    limit: number = 10,
    search?: string,
    siteId?: string,
    productId?: string,
    detentaireId?: string,
  ): Promise<PaginationResult<TransactionDocument>> {
    const skip = (page - 1) * limit;
    const filters: any[] = [
      { type: TransactionType.DEPOT },
      { status: TransactionStatus.APPROVED },
      { isActive: true },
      { $expr: { $ne: ['$detentaire', '$ayant_droit'] } },
    ];

    if (productId) {
      filters.push({ productId: new Types.ObjectId(productId) });
    }

    if (siteId) {
      const siteObjId = new Types.ObjectId(siteId);
      filters.push({
        $or: [{ siteOrigineId: siteObjId }, { siteDestinationId: siteObjId }],
      });
    }

    if (detentaireId) {
      filters.push({ detentaire: new Types.ObjectId(detentaireId) });
    }

    const query = { $and: filters };
    const depots = await this.transactionModel
      .find(query)
      .sort({ createdAt: -1 })
      .populate([
        'initiatorId',
        'recipientId',
        'productId',
        'siteOrigineId',
        'siteDestinationId',
        'detentaire',
        'ayant_droit',
      ])
      .exec();

    const searchLower = search?.toLowerCase();
    const searched = searchLower
      ? depots.filter((d) => {
          const productName =
            (d.productId as any)?.productName?.toLowerCase() || '';
          const txNumber = d.transactionNumber?.toLowerCase() || '';
          return (
            productName.includes(searchLower) || txNumber.includes(searchLower)
          );
        })
      : depots;

    const total = searched.length;
    const data = searched.slice(skip, skip + limit);

    return {
      status: 'success',
      message:
        'Dépôts chez les autres membres, avec ou sans virement de droit, récupérés avec succès',
      data,
      page,
      limit,
      total,
    };
  }

  /**
   * Envoie les notifications d'approbation de transaction
   * Notifie le destinataire que sa transaction a été approuvée
   * Notifie aussi le déposant/initiator que sa transaction a été approuvée
   * Fire-and-forget: n'attend pas la confirmation d'envoi
   */
  private async sendApprovalNotification(
    transaction: TransactionDocument,
    approverId: string,
  ): Promise<void> {
    try {
      this.loggers.debug(
        'sendApprovalNotification',
        `Sending approval notification for transaction: ${transaction.transactionNumber}`,
      );
      const approverUser = await this.usersService.getById(approverId);
      const approverName = approverUser.userName;

      // Récupérer le nom du produit
      const product = await this.productService.findById(
        transaction.productId.toString(),
      );
      const productName = product?.data?.[0]?.productName || 'Produit';

      // Initiateur = destinataire (ex: auto-retrait) : une seule notification,
      // envoyée plus bas côté initiateur.
      if (!this.isSelfTransaction(transaction)) {
        // Récupérer les infos du destinataire via la base de données
        const recipientUser = await this.usersService.getById(
          transaction.recipientId?.toString(),
        );
        const recipientEmail = recipientUser.userEmail;

        const recipientType = this.getTransactionTypeLabel(
          transaction.type,
          false,
        );

        await this.mailService.notificationTransactionApproved(
          recipientEmail,
          recipientUser.userName,
          recipientType,
          productName,
          transaction.quantite,
          transaction.transactionNumber,
          approverName,
        );

        console.log(
          `Approval notification sent for transaction (destinataire): ${transaction.transactionNumber} type: ${recipientType}`,
        );
        // WebSocket to recipient
        const recipientId = transaction.recipientId?.toString();
        if (recipientId) {
          this.notificationsService
            .notifyUser(
              recipientId,
              `${recipientType} approuvé`,
              `Votre ${recipientType.toLowerCase()} de ${transaction.quantite} ${productName} a été approuvé par ${approverName} (${transaction.transactionNumber})`,
            )
            .catch((e) =>
              console.error('WS notify approval recipient failed:', e),
            );
        }
      }

      // Envoyer aussi la notification au déposant/initiator que sa transaction a été approuvée
      const initiatorUser = await this.usersService.getById(
        transaction.initiatorId.toString(),
      );
      const initiatorEmail = initiatorUser.userEmail;
      const initiatorType = this.getTransactionTypeLabel(
        transaction.type,
        true,
      );
      await this.mailService.notificationTransactionApproved(
        initiatorEmail,
        initiatorUser.userName,
        initiatorType,
        productName,
        transaction.quantite,
        transaction.transactionNumber,
        approverName,
      );
      console.log(
        `Approval notification sent to initiator for transaction: ${transaction.transactionNumber} type: ${initiatorType}`,
      );
      // WebSocket to initiator
      const initiatorId = transaction.initiatorId?.toString();
      if (initiatorId) {
        this.notificationsService
          .notifyUser(
            initiatorId,
            `Votre ${initiatorType} approuvé`,
            `Votre ${initiatorType.toLowerCase()} de ${transaction.quantite} ${productName} a été approuvé par ${approverName} (${transaction.transactionNumber})`,
          )
          .catch((e) =>
            console.error('WS notify approval initiator failed:', e),
          );
      }
    } catch (error) {
      console.error(
        `Failed to send approval notification: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      // Ne pas throw pour ne pas bloquer l'approbation
    }
  }

  /**
   * Envoie les notifications de rejet de transaction
   * Notifie le destinataire que sa transaction a été rejetée
   * Notifie aussi le déposant/initiator que sa transaction a été rejetée
   * Fire-and-forget: n'attend pas la confirmation d'envoi
   */
  private async sendRejectionNotification(
    transaction: TransactionDocument,
    rejectionReason: string,
    approuverId: string,
  ): Promise<void> {
    try {
      const approverUser = await this.usersService.getById(approuverId);
      const approverName = approverUser.userName;

      // Récupérer le nom du produit
      const product = await this.productService.findById(
        transaction.productId.toString(),
      );
      const productName = product?.data?.[0]?.productName || 'Produit';

      // Initiateur = destinataire (ex: auto-retrait) : une seule notification,
      // envoyée plus bas côté initiateur.
      if (!this.isSelfTransaction(transaction)) {
        // Récupérer les infos du destinataire via la base de données
        const recipientUser = await this.usersService.getById(
          transaction.recipientId.toString(),
        );
        const recipientEmail = recipientUser.userEmail;
        const recipientType = this.getTransactionTypeLabel(
          transaction.type,
          false,
        );

        await this.mailService.notificationTransactionRejected(
          recipientEmail,
          recipientUser.userName,
          recipientType,
          productName,
          transaction.quantite,
          transaction.transactionNumber,
          rejectionReason,
          approverName,
        );

        console.log(
          `Rejection notification sent for transaction: ${transaction.transactionNumber} type: ${recipientType}`,
        );
        // WebSocket to recipient
        const recipientId = transaction.recipientId?.toString();
        if (recipientId) {
          this.notificationsService
            .notifyUser(
              recipientId,
              `${recipientType} rejeté`,
              `Votre ${recipientType.toLowerCase()} de ${transaction.quantite} ${productName} a été rejeté par ${approverName} : ${rejectionReason} (${transaction.transactionNumber})`,
            )
            .catch((e) =>
              console.error('WS notify rejection recipient failed:', e),
            );
        }
      }

      // Envoyer aussi la notification au déposant/initiator que sa transaction a été rejetée
      const initiatorUser = await this.usersService.getById(
        transaction.initiatorId.toString(),
      );
      const initiatorEmail = initiatorUser.userEmail;
      const initiatorType = this.getTransactionTypeLabel(
        transaction.type,
        true,
      );
      await this.mailService.notificationTransactionRejected(
        initiatorEmail,
        initiatorUser.userName,
        initiatorType,
        productName,
        transaction.quantite,
        transaction.transactionNumber,
        rejectionReason,
        approverName,
      );
      console.log(
        `Rejection notification sent to initiator for transaction: ${transaction.transactionNumber}`,
      );
      // WebSocket to initiator
      const initiatorId = transaction.initiatorId?.toString();
      if (initiatorId) {
        this.notificationsService
          .notifyUser(
            initiatorId,
            `Votre ${initiatorType} rejeté`,
            `Votre ${initiatorType.toLowerCase()} de ${transaction.quantite} ${productName} a été rejeté par ${approverName} : ${rejectionReason} (${transaction.transactionNumber})`,
          )
          .catch((e) =>
            console.error('WS notify rejection initiator failed:', e),
          );
      }
    } catch (error) {
      console.error(
        `Failed to send rejection notification: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      // Ne pas throw pour ne pas bloquer le rejet
    }
  }

  /**
   * Envoie les notifications de création de transaction
   */
  private async sendCreationNotification(
    transaction: TransactionDocument,
  ): Promise<void> {
    try {
      this.loggers.debug(
        'sendCreationNotification',
        `Demarrage notification pour transaction: ${transaction.transactionNumber}`,
      );

      // 1. Récupération des utilisateurs
      const initiatorId = transaction.initiatorId?.toString();
      const recipientId = transaction.recipientId?.toString();

      const initiatorUser = initiatorId
        ? await this.usersService.getById(initiatorId)
        : null;
      const recipientUser = recipientId
        ? await this.usersService.getById(recipientId)
        : null;

      if (!initiatorUser) {
        console.error(
          `[Notification Error] Initiateur introuvable: ${initiatorId}`,
        );
        return;
      }

      // Recuperer le nom du produit
      const product = await this.productService.findById(
        transaction.productId.toString(),
      );
      const productName = product?.data?.[0]?.productName || 'Produit';

      // --- CAS SPÉCIFIQUE : INITIALISATION ---
      if (transaction.type === TransactionType.INITIALISATION) {
        if (initiatorUser.userEmail) {
          try {
            // Récupérer le nom du site
            let siteName = 'Site Principal';
            if (transaction.siteOrigineId) {
              const site = await this.siteService.findOne(
                transaction.siteOrigineId.toString(),
              );
              if (site) siteName = site.siteName;
            }

            await this.mailService.notificationTransactionInitialized(
              initiatorUser.userEmail,
              initiatorUser.userName,
              productName,
              transaction.quantite,
              transaction.transactionNumber,
              siteName,
            );
            console.log(
              `Mail d'initialisation envoyé à (${initiatorUser.userName})`,
            );
          } catch (error: unknown) {
            console.error(
              `Échec envoi mail initialisation: ${error instanceof Error ? error.message : 'Unknown error'}`,
            );
          }
        }
        return; // Fin du traitement pour l'initialisation
      }

      // Initiateur = destinataire (ex: auto-retrait) : une seule notification,
      // celle de l'initiateur (étape 2).
      const isSelf = this.isSelfTransaction(transaction);

      // --- ÉTAPE 1 : Mail au DESTINATAIRE (vendeur pour VENTE) ---
      if (isSelf) {
        // rien : traité à l'étape 2
      } else if (recipientUser) {
        console.log(
          `[Mail Debug] Destinataire trouvé: ${recipientUser.userName}, email: ${recipientUser.userEmail || 'NON DEFINI'}`,
        );
      } else {
        console.warn(
          `[Mail Debug] Destinataire INTROUVABLE avec ID: ${recipientId}`,
        );
      }

      if (!isSelf && recipientUser && recipientUser.userEmail) {
        try {
          const recipientType = this.getTransactionTypeLabel(
            transaction.type,
            false,
          );
          await this.mailService.notificationTransactionCreated(
            recipientUser.userEmail,
            recipientUser.userName,
            recipientType,
            productName,
            transaction.quantite,
            transaction.transactionNumber,
            true, // isDestinataire: TRUE
            initiatorUser.userName,
            transaction.type,
            recipientUser.userEmail,
          );
          console.log(
            `[Mail OK] Destinataire (${recipientUser.userName} → ${recipientUser.userEmail}) type: ${recipientType}`,
          );
          // WebSocket notification to recipient
          this.notificationsService
            .notifyUser(
              recipientId,
              `Nouveau ${recipientType}`,
              `Vous avez reçu un ${recipientType.toLowerCase()} de ${transaction.quantite} ${productName} (${transaction.transactionNumber})`,
            )
            .catch((e) => console.error('WS notify recipient failed:', e));
        } catch (error: unknown) {
          const errorMessage =
            error instanceof Error ? error.message : 'Unknown error';
          console.error(`[Mail FAIL] Destinataire: ${errorMessage}`);
        }
      } else if (!isSelf && recipientId) {
        console.warn(
          `[Mail SKIP] Destinataire introuvable ou sans email: ${recipientId}`,
        );
      }

      // --- ÉTAPE 2 : Mail à l'INITIATEUR (acheteur pour VENTE) ---
      if (initiatorUser.userEmail) {
        try {
          const initiatorType = this.getTransactionTypeLabel(
            transaction.type,
            true,
          );
          await this.mailService.notificationTransactionCreated(
            initiatorUser.userEmail,
            initiatorUser.userName,
            initiatorType,
            productName,
            transaction.quantite,
            transaction.transactionNumber,
            false, // isDestinataire: FALSE
            recipientUser?.userName || 'Inconnu',
            transaction.type,
            recipientUser?.userEmail,
          );
          console.log(
            `[Mail OK] Initiateur (${initiatorUser.userName} → ${initiatorUser.userEmail}) type: ${initiatorType}`,
          );
          // WebSocket notification to initiator
          const initiatorId = transaction.initiatorId?.toString();
          if (initiatorId) {
            this.notificationsService
              .notifyUser(
                initiatorId,
                `Votre ${initiatorType} créé`,
                `Votre ${initiatorType.toLowerCase()} de ${transaction.quantite} ${productName} a été envoyé (${transaction.transactionNumber})`,
              )
              .catch((e) => console.error('WS notify initiator failed:', e));
          }
        } catch (error: unknown) {
          const errorMessage =
            error instanceof Error ? error.message : 'Unknown error';
          console.error(`[Mail FAIL] Initiateur: ${errorMessage}`);
        }
      }
    } catch (globalError: unknown) {
      const errorMessage =
        globalError instanceof Error ? globalError.message : 'Inconnue';
      console.error(`Erreur globale sendCreationNotification: ${errorMessage}`);
    }
  }

  /**
   * Prévient un membre par mail et par WebSocket. Ne lève jamais : une
   * notification ratée ne doit pas défaire l'opération.
   */
  /**
   * Prévient un membre par mail (gabarit générique) et en temps réel.
   * N'échoue jamais : une notification perdue ne doit pas annuler l'opération.
   */
  async notifyMember(
    userId: string | undefined,
    notification: Omit<OperationMailParams, 'recipientName'>,
  ): Promise<void> {
    if (!userId) return;
    try {
      const user = await this.usersService.getById(userId);
      if (user.userEmail) {
        await this.mailService.notificationOperation(user.userEmail, {
          ...notification,
          recipientName: user.userName,
        });
      }
    } catch (error) {
      console.error(
        `Mail de notification non envoyé à ${userId}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    await this.notificationsService
      .notifyUser(userId, notification.title, notification.message)
      .catch((error) => console.error('WS notify failed:', error));
  }

  /** Nom du produit et lignes de détail communes aux notifications. */
  private async describeTransaction(transaction: TransactionDocument): Promise<{
    productName: string;
    details: { label: string; value: string | number }[];
  }> {
    const product = await this.productService.findById(
      transaction.productId.toString(),
    );
    const productName = product?.data?.[0]?.productName || 'Produit';
    return {
      productName,
      details: [
        {
          label: 'Type',
          value: this.getTransactionTypeLabel(transaction.type),
        },
        { label: 'Produit', value: productName },
        { label: 'Quantité', value: transaction.quantite },
      ],
    };
  }

  /** Le destinataire n'a plus rien à faire : l'initiateur a annulé. */
  private async sendCancellationNotification(
    transaction: TransactionDocument,
  ): Promise<void> {
    if (this.isSelfTransaction(transaction)) return;
    const { productName, details } =
      await this.describeTransaction(transaction);
    const label = this.getTransactionTypeLabel(transaction.type, false);
    await this.notifyMember(transaction.recipientId?.toString(), {
      title: `${label} annulé`,
      tone: 'warning',
      message: `La demande de ${label.toLowerCase()} de ${transaction.quantite} ${productName} a été annulée par son initiateur. Aucune action n'est plus attendue de votre part.`,
      reference: transaction.transactionNumber,
      details,
      reason: transaction.motifAnnulation || undefined,
    });
  }

  /** Le détenteur a validé un retrait : le retrayant doit confirmer la réception. */
  private async notifyAwaitingConfirmation(
    transaction: TransactionDocument,
  ): Promise<void> {
    const { productName, details } =
      await this.describeTransaction(transaction);
    await this.notifyMember(transaction.initiatorId?.toString(), {
      title: 'Retrait validé : confirmez la réception',
      tone: 'info',
      message: `Le détenteur a validé votre retrait de ${transaction.quantite} ${productName}. Le retrait sera terminé quand vous aurez confirmé la réception.`,
      reference: transaction.transactionNumber,
      details,
      actionText:
        'Confirmez la réception dans « Transactions à valider » dès que la marchandise vous a été remise.',
    });
  }

  /** Le retrayant a confirmé la réception : le détenteur en est informé. */
  private async sendReceptionConfirmedNotification(
    transaction: TransactionDocument,
  ): Promise<void> {
    const { productName, details } =
      await this.describeTransaction(transaction);
    await this.notifyMember(transaction.detentaire?.toString(), {
      title: 'Réception confirmée',
      tone: 'success',
      message: `Le retrayant a confirmé la réception de ${transaction.quantite} ${productName}. Le retrait est terminé.`,
      reference: transaction.transactionNumber,
      details,
    });
  }

  /** L'initiateur est aussi le destinataire (auto-retrait, dépôt vers soi). */
  private isSelfTransaction(transaction: TransactionDocument): boolean {
    const initiatorId = transaction.initiatorId?.toString();
    return !!initiatorId && initiatorId === transaction.recipientId?.toString();
  }

  /**
   * Retourne le label lisible du type de transaction
   */
  private getTransactionTypeLabel(
    type: TransactionType,
    isInitiator = true,
  ): string {
    if (type === TransactionType.VENTE) {
      return isInitiator ? 'Achat' : 'Vente';
    }
    const labels: Partial<Record<TransactionType, string>> = {
      [TransactionType.DEPOT]: 'Dépôt',
      [TransactionType.RETRAIT]: 'Retrait',
      [TransactionType.INITIALISATION]: 'Initialisation',
      [TransactionType.VIREMENT_DROIT]: 'Virement de droit',
      [TransactionType.ECHANGE]: 'Échange d’actifs',
      [TransactionType.ECHANGE_PRIVE]: 'Échange privé',
    };
    return labels[type] || (type as string);
  }

  private async sendVirementDroitNotifications(
    transaction: TransactionDocument,
    initiatorId: string,
    detentaireId: string,
    beneficiaryId: string,
  ) {
    const [initiatorUser, detentaireUser, beneficiaryUser] = await Promise.all([
      this.usersService.getById(initiatorId),
      this.usersService.getById(detentaireId),
      this.usersService.getById(beneficiaryId),
    ]);

    const product = await this.productService.findById(
      transaction.productId.toString(),
    );
    const productName = product?.data?.[0]?.productName || 'Produit';
    const txType = this.getTransactionTypeLabel(TransactionType.VIREMENT_DROIT);

    const sendTo = async (user: any, recipientName: string) => {
      if (!user?.userEmail) return;
      await this.mailService.notificationTransactionApproved(
        user.userEmail,
        recipientName,
        txType,
        productName,
        transaction.quantite,
        transaction.transactionNumber,
        initiatorUser.userName,
      );
    };

    await Promise.all([
      sendTo(initiatorUser, initiatorUser.userName),
      sendTo(detentaireUser, detentaireUser.userName),
      sendTo(beneficiaryUser, beneficiaryUser.userName),
    ]);
  }

  /**
   * Exporte les transactions d'un utilisateur en CSV
   */
  async exportUserTransactions(
    userId: string,
    format: 'csv' | 'excel' | 'pdf' = 'csv',
  ): Promise<ExportResult> {
    const transactions = await this.transactionModel
      .find({
        $or: [
          { initiatorId: new Types.ObjectId(userId) },
          { recipientId: new Types.ObjectId(userId) },
        ],
      })
      .sort({ createdAt: -1 })
      .populate([
        { path: 'initiatorId', select: 'userFirstname userName' },
        { path: 'recipientId', select: 'userFirstname userName' },
        { path: 'productId', select: 'productName' },
        { path: 'siteOrigineId', select: 'siteName' },
        { path: 'siteDestinationId', select: 'siteName' },
      ])
      .exec();

    if (transactions.length === 0) {
      throw new NotFoundException(
        'Aucune transaction à exporter pour cet utilisateur',
      );
    }

    const columns = [
      { header: 'N° Transaction', key: 'transactionNumber' },
      { header: 'Type', key: 'type' },
      { header: 'Statut', key: 'status' },
      { header: 'Initiateur', key: 'initiatorId' },
      { header: 'Destinataire', key: 'recipientId' },
      { header: 'Produit', key: 'productId' },
      { header: 'Quantité', key: 'quantite' },
      { header: 'Prix Unitaire', key: 'prixUnitaire' },
      { header: 'Date', key: 'createdAt' },
    ];

    if (format === 'excel') {
      const records = transactions.map((t: any) => ({
        transactionNumber: t.transactionNumber,
        type: this.getTransactionTypeLabel(t.type),
        status: t.status,
        initiatorId: this.getName(t.initiatorId),
        recipientId: this.getName(t.recipientId),
        productId: t.productId?.productName || 'N/A',
        quantite: t.quantite,
        prixUnitaire: t.prixUnitaire ?? 'N/A',
        createdAt: t.createdAt ? new Date(t.createdAt).toLocaleString() : 'N/A',
      }));
      return this.exportService.exportExcel(
        records,
        columns,
        'Transactions',
        `export_transactions_user_${userId}_${Date.now()}.xlsx`,
      );
    }
    if (format === 'pdf') {
      const rows = transactions.map((t: any) => [
        t.transactionNumber,
        this.getTransactionTypeLabel(t.type),
        t.status,
        this.getName(t.initiatorId),
        this.getName(t.recipientId),
        t.productId?.productName || 'N/A',
        String(t.quantite ?? ''),
        String(t.prixUnitaire ?? ''),
        t.createdAt ? new Date(t.createdAt).toLocaleString() : 'N/A',
      ]);
      return this.exportService.exportPDF(
        'Transactions',
        columns.map((c) => c.header),
        rows,
        `export_transactions_user_${userId}_${Date.now()}.pdf`,
      );
    }

    return this.generateCsv(
      transactions,
      `export_transactions_user_${userId}_${Date.now()}.csv`,
    );
  }

  /**
   * Exporte toutes les transactions du système en CSV
   */
  async exportAllTransactions(
    format: 'csv' | 'excel' | 'pdf' = 'csv',
  ): Promise<ExportResult> {
    const transactions = await this.transactionModel
      .find()
      .sort({ createdAt: -1 })
      .populate([
        { path: 'initiatorId', select: 'userFirstname userName' },
        { path: 'recipientId', select: 'userFirstname userName' },
        { path: 'productId', select: 'productName' },
        { path: 'siteOrigineId', select: 'siteName' },
        { path: 'siteDestinationId', select: 'siteName' },
      ])
      .exec();

    if (transactions.length === 0) {
      throw new NotFoundException('Aucune transaction à exporter');
    }

    const columns = [
      { header: 'N° Transaction', key: 'transactionNumber' },
      { header: 'Type', key: 'type' },
      { header: 'Statut', key: 'status' },
      { header: 'Initiateur', key: 'initiatorId' },
      { header: 'Destinataire', key: 'recipientId' },
      { header: 'Produit', key: 'productId' },
      { header: 'Quantité', key: 'quantite' },
      { header: 'Prix Unitaire', key: 'prixUnitaire' },
      { header: 'Date', key: 'createdAt' },
    ];

    if (format === 'excel') {
      const records = transactions.map((t: any) => ({
        transactionNumber: t.transactionNumber,
        type: this.getTransactionTypeLabel(t.type),
        status: t.status,
        initiatorId: this.getName(t.initiatorId),
        recipientId: this.getName(t.recipientId),
        productId: t.productId?.productName || 'N/A',
        quantite: t.quantite,
        prixUnitaire: t.prixUnitaire ?? 'N/A',
        createdAt: t.createdAt ? new Date(t.createdAt).toLocaleString() : 'N/A',
      }));
      return this.exportService.exportExcel(
        records,
        columns,
        'Transactions',
        `export_transactions_all_${Date.now()}.xlsx`,
      );
    }
    if (format === 'pdf') {
      const rows = transactions.map((t: any) => [
        t.transactionNumber,
        this.getTransactionTypeLabel(t.type),
        t.status,
        this.getName(t.initiatorId),
        this.getName(t.recipientId),
        t.productId?.productName || 'N/A',
        String(t.quantite ?? ''),
        String(t.prixUnitaire ?? ''),
        t.createdAt ? new Date(t.createdAt).toLocaleString() : 'N/A',
      ]);
      return this.exportService.exportPDF(
        'Transactions',
        columns.map((c) => c.header),
        rows,
        `export_transactions_all_${Date.now()}.pdf`,
      );
    }

    return this.generateCsv(
      transactions,
      `export_transactions_all_${Date.now()}.csv`,
    );
  }

  /**
   * Génère un fichier CSV à partir d'une liste de transactions
   */
  private async generateCsv(
    transactions: any[],
    fileName: string,
  ): Promise<ExportResult> {
    const fields = [
      'date',
      'transactionNumber',
      'type',
      'status',
      'product',
      'quantite',
      'prixUnitaire',
      'valeurTotale',
      'initiator',
      'recipient',
      'siteOrigine',
      'siteDestination',
      'observations',
    ];

    const data = transactions.map((t) => ({
      date: t.createdAt ? new Date(t.createdAt).toLocaleString() : 'N/A',
      transactionNumber: t.transactionNumber,
      type: this.getTransactionTypeLabel(t.type),
      status: t.status,
      product: t.productId?.productName || 'N/A',
      quantite: t.quantite,
      prixUnitaire: t.prixUnitaire,
      valeurTotale: (t.quantite || 0) * (t.prixUnitaire || 0),
      initiator: this.getName(t.initiatorId),
      recipient: this.getName(t.recipientId),
      siteOrigine: t.siteOrigineId?.siteName || 'N/A',
      siteDestination: t.siteDestinationId?.siteName || 'N/A',
      observations: t.observations,
    }));

    return this.exportService.exportCSV(data, fields, fileName);
  }

  /**
   * Helper pour extraire un nom lisible d'un document peuplé
   */
  private getName(doc: any): string {
    if (!doc) return 'N/A';
    if (doc.userFirstname && doc.userName)
      return `${doc.userFirstname} ${doc.userName}`;
    if (doc.userName) return doc.userName;
    if (doc.name) return doc.name;
    if (doc.productName) return doc.productName;
    if (doc.siteName) return doc.siteName;
    if (doc._id) return doc._id.toString();
    return 'N/A';
  }
}
