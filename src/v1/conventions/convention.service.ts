import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryFilter, Types } from 'mongoose';
import { ActifsService } from '../actifs/actifs.service';
import { ProductService } from '../products/products.service';
import { Site, SiteDocument } from '../sites/sites.schema';
import { TransactionType } from '../transactions/transactions.schema';
import { TransactionsService } from '../transactions/transactions.service';
import { UsersService } from '../users/users.service';
import {
  Convention,
  ConventionDocument,
  ConventionStatut,
  Echeance,
  EcheanceStatut,
} from './convention.schema';
import {
  CreateConventionDto,
  CreateEcheanceDto,
} from './dto/create-convention.dto';
import { ConventionListQueryDto } from './dto/convention-query.dto';

/** Appelant authentifié (les Admins peuvent consulter toute convention). */
export interface ConventionActor {
  userId: string;
  isAdmin: boolean;
}

const USER_FIELDS = 'userFirstname userName userNickName';

const CONVENTION_POPULATE = [
  { path: 'initiatorId', select: USER_FIELDS },
  { path: 'parties.userId', select: USER_FIELDS },
  { path: 'echeances.debiteurId', select: USER_FIELDS },
  { path: 'echeances.creancierId', select: USER_FIELDS },
  { path: 'echeances.detentaireId', select: USER_FIELDS },
  { path: 'echeances.siteId', select: 'siteName siteAddress' },
  { path: 'echeances.lignes.productId', select: 'productName codeCPC' },
];

const LINK_PATH = '/conventions';

const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

@Injectable()
export class ConventionService {
  constructor(
    @InjectModel(Convention.name)
    private readonly conventionModel: Model<ConventionDocument>,
    @InjectModel(Site.name)
    private readonly siteModel: Model<SiteDocument>,
    private readonly usersService: UsersService,
    private readonly productService: ProductService,
    private readonly actifsService: ActifsService,
    private readonly transactionsService: TransactionsService,
  ) {}

  // ===================== CRÉATION =====================

  async create(dto: CreateConventionDto, initiatorId: string) {
    const partiesIds = dto.partiesIds;
    if (new Set(partiesIds).size !== partiesIds.length) {
      throw new BadRequestException(
        'Une partie prenante ne peut figurer qu’une fois',
      );
    }
    await Promise.all(partiesIds.map((id) => this.assertConfirmedMember(id)));

    const now = new Date();
    const echeances = [...dto.echeances].sort(
      (a, b) =>
        new Date(a.dateEcheance).getTime() - new Date(b.dateEcheance).getTime(),
    );
    for (const [index, echeance] of echeances.entries()) {
      await this.validateEcheance(echeance, index + 1, partiesIds, now);
    }

    const convention = new this.conventionModel({
      initiatorId: new Types.ObjectId(initiatorId),
      objet: dto.objet.trim(),
      description: dto.description?.trim() || null,
      parties: partiesIds.map((id) => ({
        userId: new Types.ObjectId(id),
        // Créer la convention vaut accord de l'initiateur.
        signedAt: id === initiatorId ? now : null,
      })),
      statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
      echeances: echeances.map((e, index) => ({
        numero: index + 1,
        dateEcheance: new Date(e.dateEcheance),
        debiteurId: new Types.ObjectId(e.debiteurId),
        creancierId: new Types.ObjectId(e.creancierId),
        detentaireId: new Types.ObjectId(e.detentaireId),
        siteId: new Types.ObjectId(e.siteId),
        lignes: e.lignes.map((l) => ({
          productId: new Types.ObjectId(l.productId),
          quantite: l.quantite,
        })),
        statut: EcheanceStatut.A_VENIR,
      })),
    });
    const saved = await convention.save();

    this.notifyParties(
      saved,
      partiesIds.filter((id) => id !== initiatorId),
      {
        title: 'Convention à signer',
        tone: 'info',
        message: `Une convention « ${saved.objet} » vous a été soumise. Elle prendra effet quand toutes les parties l'auront signée.`,
        actionText: 'Consultez-la, puis signez-la ou refusez-la.',
      },
    );

    return {
      status: 'success',
      message: 'Convention créée et soumise aux signatures',
      data: [saved],
      total: 1,
    };
  }

  // ===================== CONSULTATION =====================

  async findMine(userId: string, query: ConventionListQueryDto) {
    const me = new Types.ObjectId(userId);
    const filter: QueryFilter<ConventionDocument> = {
      $or: [{ initiatorId: me }, { 'parties.userId': me }],
    };
    if (query.statut) filter.statut = query.statut;
    return this.paginate(filter, query, 'Mes conventions');
  }

  /**
   * Historique (F047) : conventions terminées ou annulées (refusées
   * comprises) dont je suis initiateur ou partie prenante. Lu dans la même
   * collection que « Mes conventions », filtrée sur les statuts terminaux.
   */
  async findHistory(userId: string, query: ConventionListQueryDto) {
    const me = new Types.ObjectId(userId);
    const terminal = [ConventionStatut.TERMINEE, ConventionStatut.ANNULEE];
    if (query.statut && !terminal.includes(query.statut)) {
      throw new BadRequestException(
        "L'historique ne contient que les conventions TERMINEE ou ANNULEE",
      );
    }
    const filter: QueryFilter<ConventionDocument> = {
      $or: [{ initiatorId: me }, { 'parties.userId': me }],
      statut: query.statut ?? { $in: terminal },
    };
    return this.paginate(filter, query, 'Historique des conventions');
  }

  async findToSign(userId: string, query: ConventionListQueryDto) {
    const filter: QueryFilter<ConventionDocument> = {
      statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
      parties: {
        $elemMatch: { userId: new Types.ObjectId(userId), signedAt: null },
      },
    };
    return this.paginate(filter, query, 'Conventions à signer');
  }

  async findOne(conventionId: string, actor: ConventionActor) {
    const convention = await this.conventionModel
      .findById(this.toObjectId(conventionId))
      .populate(CONVENTION_POPULATE)
      .exec();
    if (!convention) throw new NotFoundException('Convention introuvable');

    const ids = this.involvedIds(convention);
    if (!actor.isAdmin && !ids.has(actor.userId)) {
      throw new ForbiddenException('Cette convention ne vous concerne pas');
    }

    return {
      status: 'success',
      message: 'Convention',
      data: [convention],
      total: 1,
    };
  }

  // ===================== SIGNATURES =====================

  async sign(conventionId: string, userId: string) {
    const _id = this.toObjectId(conventionId);
    const me = new Types.ObjectId(userId);

    // Signature atomique : seule une partie qui n'a pas encore signé, sur une
    // convention encore en attente, peut signer.
    const signed = await this.conventionModel.findOneAndUpdate(
      {
        _id,
        statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
        parties: { $elemMatch: { userId: me, signedAt: null } },
      },
      { $set: { 'parties.$.signedAt': new Date() } },
      { new: true },
    );
    if (!signed) {
      const existing = await this.getOr404(_id);
      if (!this.isParty(existing, userId)) {
        throw new ForbiddenException(
          "Vous n'êtes pas partie prenante de cette convention",
        );
      }
      if (existing.statut !== ConventionStatut.EN_ATTENTE_SIGNATURES) {
        throw new BadRequestException(
          `La convention n'attend plus de signature (statut ${existing.statut})`,
        );
      }
      throw new BadRequestException('Vous avez déjà signé cette convention');
    }

    // Dernière signature : activer. La condition évite une double activation.
    const activated = await this.conventionModel.findOneAndUpdate(
      {
        _id,
        statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
        parties: { $not: { $elemMatch: { signedAt: null } } },
      },
      {
        $set: { statut: ConventionStatut.ACTIVE, activatedAt: new Date() },
      },
      { new: true },
    );

    if (activated) {
      this.notifyParties(activated, this.partyIds(activated), {
        title: 'Convention active',
        tone: 'success',
        message: `Toutes les parties ont signé la convention « ${activated.objet} ». Ses échéances peuvent désormais être exécutées par les débiteurs à leur date.`,
      });
    }

    const result = activated ?? signed;
    return {
      status: 'success',
      message: activated
        ? 'Signature enregistrée : la convention est active'
        : 'Signature enregistrée',
      data: [result],
      total: 1,
    };
  }

  /** Une partie refuse : la convention est abandonnée. */
  async refuse(conventionId: string, userId: string, motif?: string) {
    const _id = this.toObjectId(conventionId);
    const refused = await this.conventionModel.findOneAndUpdate(
      {
        _id,
        statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
        'parties.userId': new Types.ObjectId(userId),
      },
      { $set: this.cancellation(userId, motif) },
      { new: true },
    );
    if (!refused) {
      const existing = await this.getOr404(_id);
      if (!this.isParty(existing, userId)) {
        throw new ForbiddenException(
          "Vous n'êtes pas partie prenante de cette convention",
        );
      }
      throw new BadRequestException(
        `La convention ne peut plus être refusée (statut ${existing.statut})`,
      );
    }

    this.notifyParties(
      refused,
      [...this.partyIds(refused), refused.initiatorId.toString()].filter(
        (id) => id !== userId,
      ),
      {
        title: 'Convention refusée',
        tone: 'warning',
        message: `Une partie prenante a refusé la convention « ${refused.objet} ». Elle est annulée.`,
        reason: refused.motifAnnulation ?? undefined,
      },
    );

    return {
      status: 'success',
      message: 'Convention refusée et annulée',
      data: [refused],
      total: 1,
    };
  }

  /** L'initiateur annule avant que toutes les parties aient signé. */
  async cancel(conventionId: string, userId: string, motif?: string) {
    const _id = this.toObjectId(conventionId);
    const cancelled = await this.conventionModel.findOneAndUpdate(
      {
        _id,
        statut: ConventionStatut.EN_ATTENTE_SIGNATURES,
        initiatorId: new Types.ObjectId(userId),
      },
      { $set: this.cancellation(userId, motif) },
      { new: true },
    );
    if (!cancelled) {
      const existing = await this.getOr404(_id);
      if (existing.initiatorId.toString() !== userId) {
        throw new ForbiddenException(
          "Seul l'initiateur peut annuler la convention",
        );
      }
      throw new BadRequestException(
        `La convention ne peut plus être annulée (statut ${existing.statut})`,
      );
    }

    this.notifyParties(
      cancelled,
      this.partyIds(cancelled).filter((id) => id !== userId),
      {
        title: 'Convention annulée',
        tone: 'warning',
        message: `L'initiateur a annulé la convention « ${cancelled.objet} ».`,
        reason: cancelled.motifAnnulation ?? undefined,
      },
    );

    return {
      status: 'success',
      message: 'Convention annulée',
      data: [cancelled],
      total: 1,
    };
  }

  // ===================== EXÉCUTION D'UNE ÉCHÉANCE =====================

  /**
   * Le débiteur exécute une échéance échue : pour chaque ligne, il cède au
   * créancier son droit sur les produits détenus par le détenteur.
   *
   * Pas de transaction MongoDB : l'échéance est verrouillée (EN_COURS) avant
   * tout mouvement, les soldes sont vérifiés pour toutes les lignes, puis les
   * lignes sont appliquées ; un échec défait les lignes déjà passées.
   */
  async executeEcheance(
    conventionId: string,
    echeanceId: string,
    userId: string,
  ) {
    const _id = this.toObjectId(conventionId);
    const echeanceOid = this.toObjectId(echeanceId);

    const convention = await this.getOr404(_id);
    const echeance = convention.echeances.find(
      (e) => e._id?.toString() === echeanceId,
    );
    if (!echeance) throw new NotFoundException('Échéance introuvable');
    if (echeance.debiteurId.toString() !== userId) {
      throw new ForbiddenException(
        'Seul le débiteur de cette échéance peut l’exécuter',
      );
    }
    if (convention.statut !== ConventionStatut.ACTIVE) {
      throw new BadRequestException(
        `La convention n'est pas active (statut ${convention.statut})`,
      );
    }
    if (echeance.statut !== EcheanceStatut.A_VENIR) {
      throw new BadRequestException(
        echeance.statut === EcheanceStatut.EXECUTEE
          ? 'Échéance déjà exécutée'
          : 'Échéance en cours d’exécution',
      );
    }
    if (echeance.dateEcheance.getTime() > Date.now()) {
      throw new BadRequestException(
        `Échéance non encore échue (prévue le ${echeance.dateEcheance.toISOString()})`,
      );
    }

    // 1) Verrou : une seule exécution possible.
    const locked = await this.conventionModel.findOneAndUpdate(
      {
        _id,
        statut: ConventionStatut.ACTIVE,
        echeances: {
          $elemMatch: { _id: echeanceOid, statut: EcheanceStatut.A_VENIR },
        },
      },
      { $set: { 'echeances.$.statut': EcheanceStatut.EN_COURS } },
    );
    if (!locked) {
      throw new BadRequestException('Échéance déjà en cours d’exécution');
    }

    const unlock = () =>
      this.conventionModel
        .updateOne(
          { _id, 'echeances._id': echeanceOid },
          { $set: { 'echeances.$.statut': EcheanceStatut.A_VENIR } },
        )
        .catch((error) =>
          console.error(
            `Échéance ${echeanceId} restée EN_COURS: ${errorMessage(error)}`,
          ),
        );

    const debiteurId = userId;
    const creancierId = echeance.creancierId.toString();
    const detentaireId = echeance.detentaireId.toString();
    const siteId = echeance.siteId.toString();

    // 2) Vérifier tous les soldes avant de bouger quoi que ce soit.
    try {
      await this.assertBalances(echeance, debiteurId);
    } catch (error) {
      await unlock();
      throw error;
    }

    // 3) Appliquer les lignes ; en cas d'échec, défaire celles déjà passées.
    const applied: { productId: string; quantite: number }[] = [];
    try {
      for (const ligne of echeance.lignes) {
        const productId = ligne.productId.toString();
        await this.transactionsService.applyRightTransfer({
          detentaireId,
          depotId: siteId,
          productId,
          fromId: debiteurId,
          toId: creancierId,
          quantite: ligne.quantite,
        });
        applied.push({ productId, quantite: ligne.quantite });
      }
    } catch (error) {
      for (const line of applied.reverse()) {
        await this.transactionsService
          .applyRightTransfer({
            detentaireId,
            depotId: siteId,
            productId: line.productId,
            fromId: creancierId,
            toId: debiteurId,
            quantite: line.quantite,
          })
          .catch((undoError) =>
            console.error(
              `Ligne ${line.productId} de l'échéance ${echeanceId} non défaite: ${errorMessage(undoError)}`,
            ),
          );
      }
      await unlock();
      throw error;
    }

    // 4) Trace au grand livre : un VIREMENT_DROIT par ligne.
    const transactionIds: Types.ObjectId[] = [];
    for (const line of applied) {
      try {
        const tx = await this.transactionsService.recordAppliedTransaction({
          type: TransactionType.VIREMENT_DROIT,
          initiatorId: debiteurId,
          recipientId: creancierId,
          productId: line.productId,
          siteOrigineId: siteId,
          siteDestinationId: siteId,
          quantite: line.quantite,
          detentaireId,
          ayantDroitId: creancierId,
          observations: `Convention « ${convention.objet} », échéance n°${echeance.numero}`,
          metadata: {
            conventionId,
            echeanceId,
            echeanceNumero: echeance.numero,
          },
        });
        transactionIds.push(tx._id as Types.ObjectId);
      } catch (error) {
        console.error(
          `Échéance ${echeanceId} exécutée mais ligne ${line.productId} non enregistrée: ${errorMessage(error)}`,
        );
      }
    }

    // 5) Clore l'échéance, puis la convention si c'était la dernière.
    const now = new Date();
    let updated = await this.conventionModel.findOneAndUpdate(
      { _id, 'echeances._id': echeanceOid },
      {
        $set: {
          'echeances.$.statut': EcheanceStatut.EXECUTEE,
          'echeances.$.executedAt': now,
          'echeances.$.transactionIds': transactionIds,
        },
      },
      { new: true },
    );
    const completed = await this.conventionModel.findOneAndUpdate(
      {
        _id,
        statut: ConventionStatut.ACTIVE,
        echeances: {
          $not: { $elemMatch: { statut: { $ne: EcheanceStatut.EXECUTEE } } },
        },
      },
      { $set: { statut: ConventionStatut.TERMINEE, completedAt: now } },
      { new: true },
    );
    updated = completed ?? updated;

    this.notifyExecution(convention, echeance, completed !== null).catch(
      (error) =>
        console.error('Failed to send convention notifications:', error),
    );

    return {
      status: 'success',
      message: completed
        ? 'Échéance exécutée : la convention est terminée'
        : 'Échéance exécutée',
      data: [updated],
      total: 1,
    };
  }

  // ===================== OUTILS INTERNES =====================

  private async validateEcheance(
    echeance: CreateEcheanceDto,
    numero: number,
    partiesIds: string[],
    now: Date,
  ): Promise<void> {
    const label = `Échéance n°${numero}`;
    const date = new Date(echeance.dateEcheance);
    if (Number.isNaN(date.getTime())) {
      throw new BadRequestException(`${label} : date invalide`);
    }
    // Tolérance d'un jour : une échéance « aujourd'hui » reste acceptée.
    if (date.getTime() < now.getTime() - 24 * 3600 * 1000) {
      throw new BadRequestException(`${label} : date déjà passée`);
    }
    if (!partiesIds.includes(echeance.debiteurId)) {
      throw new BadRequestException(
        `${label} : le débiteur doit être une partie prenante`,
      );
    }
    if (!partiesIds.includes(echeance.creancierId)) {
      throw new BadRequestException(
        `${label} : le créancier doit être une partie prenante`,
      );
    }
    if (echeance.debiteurId === echeance.creancierId) {
      throw new BadRequestException(
        `${label} : le débiteur et le créancier doivent être différents`,
      );
    }
    if (!partiesIds.includes(echeance.detentaireId)) {
      await this.assertConfirmedMember(echeance.detentaireId);
    }

    const siteOwned = await this.siteModel.exists({
      _id: new Types.ObjectId(echeance.siteId),
      siteUserID: new Types.ObjectId(echeance.detentaireId),
    });
    if (!siteOwned) {
      throw new BadRequestException(
        `${label} : le site n'appartient pas au détenteur`,
      );
    }

    for (const ligne of echeance.lignes) {
      const product = await this.productService.findById(ligne.productId);
      if (!product.data?.[0]?.productValidation) {
        throw new BadRequestException(
          `${label} : le produit ${ligne.productId} n'est pas validé`,
        );
      }
      await this.productService.assertQuantityPrecision(
        ligne.productId,
        ligne.quantite,
        `${label} : la quantité`,
      );
    }
  }

  /** Le débiteur doit avoir, pour chaque produit, assez de disponible. */
  private async assertBalances(
    echeance: Echeance,
    debiteurId: string,
  ): Promise<void> {
    const totals = new Map<string, number>();
    for (const ligne of echeance.lignes) {
      const productId = ligne.productId.toString();
      totals.set(productId, (totals.get(productId) ?? 0) + ligne.quantite);
    }

    for (const [productId, quantite] of totals) {
      const actif = await this.actifsService.findOwnActifHeldByDetentaire({
        userId: debiteurId,
        detentaireId: echeance.detentaireId.toString(),
        productId,
        depotId: echeance.siteId.toString(),
        minDisponible: quantite,
      });
      if (!actif) {
        const product = await this.productService
          .findById(productId)
          .catch(() => null);
        const name = product?.data?.[0]?.productName ?? productId;
        throw new BadRequestException(
          `Solde disponible insuffisant pour exécuter l'échéance : ${quantite} ${name} requis chez le détenteur, sur le site prévu`,
        );
      }
    }
  }

  private async assertConfirmedMember(userId: string): Promise<void> {
    const user = await this.usersService.getById(userId);
    if (!user.userValidated) {
      throw new BadRequestException(
        `Le membre ${userId} n'est pas un membre confirmé`,
      );
    }
  }

  private async paginate(
    filter: QueryFilter<ConventionDocument>,
    query: ConventionListQueryDto,
    message: string,
  ) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [data, total] = await Promise.all([
      this.conventionModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate(CONVENTION_POPULATE)
        .exec(),
      this.conventionModel.countDocuments(filter),
    ]);
    return { status: 'success', message, data, total, page, limit };
  }

  private async getOr404(_id: Types.ObjectId): Promise<ConventionDocument> {
    const convention = await this.conventionModel.findById(_id);
    if (!convention) throw new NotFoundException('Convention introuvable');
    return convention;
  }

  private toObjectId(id: string): Types.ObjectId {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Identifiant invalide');
    }
    return new Types.ObjectId(id);
  }

  private cancellation(userId: string, motif?: string) {
    return {
      statut: ConventionStatut.ANNULEE,
      cancelledAt: new Date(),
      cancelledBy: new Types.ObjectId(userId),
      motifAnnulation: motif?.trim() || null,
    };
  }

  /** Identifiant d'un champ, peuplé ou non. */
  private refId(ref: unknown): string {
    if (ref && typeof ref === 'object' && '_id' in ref) {
      return String((ref as { _id: Types.ObjectId })._id);
    }
    return String(ref);
  }

  private partyIds(convention: ConventionDocument): string[] {
    return convention.parties.map((p) => this.refId(p.userId));
  }

  private isParty(convention: ConventionDocument, userId: string): boolean {
    return this.partyIds(convention).includes(userId);
  }

  /** Initiateur, parties et détenteurs des échéances. */
  private involvedIds(convention: ConventionDocument): Set<string> {
    return new Set([
      this.refId(convention.initiatorId),
      ...this.partyIds(convention),
      ...convention.echeances.map((e) => this.refId(e.detentaireId)),
    ]);
  }

  private notifyParties(
    convention: ConventionDocument,
    userIds: string[],
    notification: {
      title: string;
      tone: 'info' | 'success' | 'warning' | 'error';
      message: string;
      actionText?: string;
      reason?: string;
    },
  ): void {
    const reference = convention.objet;
    for (const userId of new Set(userIds)) {
      void this.transactionsService.notifyMember(userId, {
        ...notification,
        reference,
        linkPath: LINK_PATH,
      });
    }
  }

  private async notifyExecution(
    convention: ConventionDocument,
    echeance: Echeance,
    completed: boolean,
  ): Promise<void> {
    const names = await Promise.all(
      echeance.lignes.map(async (l) => {
        const product = await this.productService
          .findById(l.productId.toString())
          .catch(() => null);
        return {
          label: product?.data?.[0]?.productName ?? 'Produit',
          value: l.quantite,
        };
      }),
    );
    const suffix = completed
      ? ' Toutes les échéances sont exécutées : la convention est terminée.'
      : '';
    const creancierId = echeance.creancierId.toString();
    const detentaireId = echeance.detentaireId.toString();
    const debiteurId = echeance.debiteurId.toString();
    const base = {
      title: `Échéance n°${echeance.numero} exécutée`,
      tone: 'success' as const,
      reference: convention.objet,
      details: names,
      linkPath: LINK_PATH,
    };

    await this.transactionsService.notifyMember(creancierId, {
      ...base,
      message: `Le débiteur a exécuté l'échéance n°${echeance.numero} de la convention « ${convention.objet} » : les produits ci-dessous vous appartiennent désormais.${suffix}`,
    });
    // Le détenteur est prévenu, sauf s'il est lui-même débiteur ou créancier.
    if (detentaireId !== creancierId && detentaireId !== debiteurId) {
      await this.transactionsService.notifyMember(detentaireId, {
        ...base,
        message: `Les produits ci-dessous, que vous détenez, ont changé d'ayant droit (convention « ${convention.objet} »).`,
      });
    }
  }
}
