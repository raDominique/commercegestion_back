import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { QueryFilter, Model, SortOrder, Types } from 'mongoose';
import { ActifsService } from '../actifs/actifs.service';
import { ProductService } from '../products/products.service';
import { MAX_DECIMALES, roundToDecimales } from '../products/product-precision';
import { Site, SiteDocument } from '../sites/sites.schema';
import { TransactionsService } from '../transactions/transactions.service';
import { TransactionType } from '../transactions/transactions.schema';
import { ExchangeOffer, ExchangeOfferDocument } from './exchange.schema';
import {
  BuyExchangeOfferDto,
  CreateExchangeOfferDto,
  CreateExchangePublicationDto,
  ExchangeOfferSort,
  MyExchangeOffersQueryDto,
  PaymentLocationDto,
  SearchExchangeOffersDto,
} from './exchange.dto';

/** En dessous de ce reste, une offre est considérée épuisée. */
const EXHAUSTED_EPSILON = 1e-9;

/** Arrondi à la précision maximale de la plateforme (reste d'une offre). */
const roundQuantity = (value: number): number =>
  roundToDecimales(value, MAX_DECIMALES);

const OFFER_POPULATE = [
  { path: 'vendeurId', select: 'userFirstname userName userNickName' },
  { path: 'detentaireAId', select: 'userFirstname userName userNickName' },
  { path: 'depotAId', select: 'siteName siteAddress' },
  { path: 'productAId', select: 'productName codeCPC productImage' },
  { path: 'productBId', select: 'productName codeCPC productImage' },
  {
    path: 'acceptedDetenteurBIds',
    select: 'userFirstname userName userNickName',
  },
  {
    path: 'acceptedPaymentLocations.detenteurId',
    select: 'userFirstname userName userNickName',
  },
  { path: 'acceptedPaymentLocations.siteId', select: 'siteName siteAddress' },
];

const SORTS: Record<ExchangeOfferSort, Record<string, SortOrder>> = {
  recent: { createdAt: -1 },
  taux_asc: { tauxEchange: 1, createdAt: -1 },
  taux_desc: { tauxEchange: -1, createdAt: -1 },
};

/** Lieu où l'acheteur peut payer : un détenteur, et un site précis ou non. */
interface PaymentCandidate {
  detenteurId: string;
  siteId?: string;
}

@Injectable()
export class ExchangeService {
  constructor(
    @InjectModel(ExchangeOffer.name)
    private readonly offerModel: Model<ExchangeOfferDocument>,
    @InjectModel(Site.name)
    private readonly siteModel: Model<SiteDocument>,
    private readonly actifsService: ActifsService,
    private readonly transactionsService: TransactionsService,
    private readonly productService: ProductService,
  ) {}

  // ===================== PUBLICATION =====================

  async createOffer(
    dto: CreateExchangeOfferDto,
    vendeurId: string,
    publicationId: Types.ObjectId | null = null,
  ) {
    if (dto.productAId === dto.productBId) {
      throw new BadRequestException(
        'Le produit demandé en contrepartie doit être différent du produit vendu',
      );
    }

    await this.productService.assertQuantityPrecision(
      dto.productAId,
      dto.quantiteA,
      'La quantité mise en vente',
    );

    const locations = this.uniqueLocations(dto.acceptedPaymentLocations ?? []);
    await this.assertLocationsBelongToHolders(locations);

    // Détenteurs acceptés : ceux listés seuls + ceux des lieux précis.
    const detenteurIds = new Set<string>(dto.acceptedDetenteurBIds ?? []);
    locations.forEach((l) => detenteurIds.add(l.detenteurId));
    if (detenteurIds.size === 0) {
      // Cas Y = W : le détenteur de A sert aussi de lieu de paiement.
      detenteurIds.add(dto.detentaireAId);
    }

    // Réserver la quantité mise en vente : elle ne peut plus être retirée,
    // virée ou vendue ailleurs tant que l'offre est active.
    await this.reserveOfferQuantity(
      {
        vendeurId,
        detentaireAId: dto.detentaireAId,
        depotAId: dto.depotAId,
        productAId: dto.productAId,
      },
      dto.quantiteA,
    );

    const offer = new this.offerModel({
      vendeurId: new Types.ObjectId(vendeurId),
      productAId: new Types.ObjectId(dto.productAId),
      quantiteA: dto.quantiteA,
      detentaireAId: new Types.ObjectId(dto.detentaireAId),
      depotAId: new Types.ObjectId(dto.depotAId),
      productBId: new Types.ObjectId(dto.productBId),
      tauxEchange: dto.tauxEchange,
      acceptedDetenteurBIds: [...detenteurIds].map(
        (id) => new Types.ObjectId(id),
      ),
      acceptedPaymentLocations: locations.map((l) => ({
        detenteurId: new Types.ObjectId(l.detenteurId),
        siteId: new Types.ObjectId(l.siteId),
      })),
      isReserved: true,
      isActive: true,
      publicationId,
    });

    let saved: ExchangeOfferDocument;
    try {
      saved = await offer.save();
    } catch (error) {
      await this.releaseOfferQuantity(
        {
          vendeurId,
          detentaireAId: dto.detentaireAId,
          depotAId: dto.depotAId,
          productAId: dto.productAId,
        },
        dto.quantiteA,
      );
      throw error;
    }

    return {
      status: 'success',
      message: 'Offre d’échange créée',
      data: [saved],
      total: 1,
    };
  }

  /**
   * Publie plusieurs offres en une fois, avec des lieux de paiement communs.
   * Tout ou rien : si une ligne est refusée (stock insuffisant, précision,
   * produit identique...), les lignes déjà publiées sont retirées et leur
   * réservation libérée.
   */
  async createPublication(
    dto: CreateExchangePublicationDto,
    vendeurId: string,
  ) {
    const publicationId = new Types.ObjectId();
    const created: ExchangeOfferDocument[] = [];

    for (const [index, ligne] of dto.lignes.entries()) {
      try {
        const result = await this.createOffer(
          {
            ...ligne,
            acceptedDetenteurBIds: dto.acceptedDetenteurBIds,
            acceptedPaymentLocations: dto.acceptedPaymentLocations,
          },
          vendeurId,
          publicationId,
        );
        created.push(result.data[0]);
      } catch (error) {
        await this.rollbackPublication(created);
        const reason = error instanceof Error ? error.message : String(error);
        throw new BadRequestException(
          `Ligne ${index + 1} : ${reason}. Aucune offre n'a été publiée.`,
        );
      }
    }

    return {
      status: 'success',
      message: `${created.length} offre(s) d’échange publiée(s)`,
      publicationId,
      data: created,
      total: created.length,
    };
  }

  /** Retire toutes les lignes encore actives d'une publication. */
  async cancelPublication(publicationId: string, vendeurId: string) {
    this.assertObjectId(publicationId);
    const filter = {
      publicationId: new Types.ObjectId(publicationId),
      vendeurId: new Types.ObjectId(vendeurId),
    };

    const offers = await this.offerModel
      .find({ ...filter, isActive: true })
      .select('_id')
      .exec();
    if (!offers.length) {
      const exists = await this.offerModel.exists({
        publicationId: filter.publicationId,
      });
      if (!exists) throw new NotFoundException('Publication introuvable');
      const mine = await this.offerModel.exists(filter);
      if (!mine) {
        throw new ForbiddenException(
          'Seul le vendeur peut retirer sa publication',
        );
      }
      throw new BadRequestException(
        'Toutes les offres de cette publication sont déjà retirées ou épuisées',
      );
    }

    const withdrawn: ExchangeOfferDocument[] = [];
    for (const { _id } of offers) {
      const offer = await this.withdrawOffer({ ...filter, _id });
      if (offer) withdrawn.push(offer);
    }

    return {
      status: 'success',
      message: `${withdrawn.length} offre(s) retirée(s), les quantités restantes sont de nouveau disponibles`,
      data: withdrawn,
      total: withdrawn.length,
    };
  }

  /** Le vendeur retire son offre ; le reste réservé est libéré. */
  async cancelOffer(offerId: string, vendeurId: string) {
    this.assertObjectId(offerId);

    const cancelled = await this.withdrawOffer({
      _id: new Types.ObjectId(offerId),
      vendeurId: new Types.ObjectId(vendeurId),
    });

    if (!cancelled) {
      const existing = await this.offerModel.findById(offerId);
      if (!existing) throw new NotFoundException('Offre introuvable');
      if (existing.vendeurId.toString() !== vendeurId) {
        throw new ForbiddenException('Seul le vendeur peut retirer son offre');
      }
      throw new BadRequestException('Offre déjà retirée ou épuisée');
    }

    return {
      status: 'success',
      message: 'Offre retirée, la quantité restante est de nouveau disponible',
      data: [cancelled],
      total: 1,
    };
  }

  // ===================== CONSULTATION =====================

  async searchOffers(query: SearchExchangeOffersDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const filter: QueryFilter<ExchangeOfferDocument> = { isActive: true };
    if (query.productAId) {
      filter.productAId = new Types.ObjectId(query.productAId);
    }
    if (query.productBId) {
      filter.productBId = new Types.ObjectId(query.productBId);
    }
    if (query.detentaireAId) {
      filter.detentaireAId = new Types.ObjectId(query.detentaireAId);
    }
    if (query.vendeurId) {
      filter.vendeurId = new Types.ObjectId(query.vendeurId);
    }
    if (query.acceptedDetenteurBId) {
      filter.acceptedDetenteurBIds = new Types.ObjectId(
        query.acceptedDetenteurBId,
      );
    }
    if (query.minTaux !== undefined || query.maxTaux !== undefined) {
      const taux: { $gte?: number; $lte?: number } = {};
      if (query.minTaux !== undefined) taux.$gte = query.minTaux;
      if (query.maxTaux !== undefined) taux.$lte = query.maxTaux;
      filter.tauxEchange = taux;
    }

    const [data, total] = await Promise.all([
      this.offerModel
        .find(filter)
        .sort(SORTS[query.sort ?? 'recent'])
        .skip((page - 1) * limit)
        .limit(limit)
        .populate(OFFER_POPULATE)
        .exec(),
      this.offerModel.countDocuments(filter),
    ]);

    return {
      status: 'success',
      message: 'Offres d’échange',
      data,
      total,
      page,
      limit,
    };
  }

  async getMyOffers(vendeurId: string, query: MyExchangeOffersQueryDto) {
    const page = query.page ?? 1;
    const limit = query.limit ?? 20;

    const filter: QueryFilter<ExchangeOfferDocument> = {
      vendeurId: new Types.ObjectId(vendeurId),
    };
    if (query.statut === 'active') filter.isActive = true;
    if (query.statut === 'inactive') filter.isActive = false;
    if (query.publicationId) {
      filter.publicationId = new Types.ObjectId(query.publicationId);
    }

    const [data, total] = await Promise.all([
      this.offerModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate(OFFER_POPULATE)
        .exec(),
      this.offerModel.countDocuments(filter),
    ]);

    return {
      status: 'success',
      message: 'Mes offres',
      data,
      total,
      page,
      limit,
    };
  }

  // ===================== ACHAT =====================

  /**
   * L'acheteur X prend `quantiteA` de A et paie `quantiteA × taux` de B.
   *
   * Pas de transaction MongoDB : la quantité de l'offre est prise de façon
   * atomique, puis les deux transferts de droit sont appliqués. Si le second
   * échoue, le premier est inversé et la quantité est rendue à l'offre.
   */
  async buyOffer(
    offerId: string,
    dto: BuyExchangeOfferDto,
    acheteurId: string,
  ) {
    this.assertObjectId(offerId);

    const offer = await this.offerModel.findById(offerId);
    if (!offer || !offer.isActive) {
      throw new NotFoundException('Offre introuvable ou inactive');
    }
    if (offer.vendeurId.toString() === acheteurId) {
      throw new BadRequestException(
        'Vous ne pouvez pas acheter votre propre offre',
      );
    }

    const qtyA = dto.quantiteA;
    if (qtyA > offer.quantiteA + EXHAUSTED_EPSILON) {
      throw new BadRequestException(
        `Quantité demandée supérieure à la quantité disponible (${offer.quantiteA})`,
      );
    }
    await this.productService.assertQuantityPrecision(
      offer.productAId.toString(),
      qtyA,
      'La quantité achetée',
    );
    // Le montant payé suit la précision du produit demandé (RG-EP-04).
    const qtyB = roundToDecimales(
      qtyA * (offer.tauxEchange || 0),
      await this.productService.getDecimales(offer.productBId.toString()),
    );
    if (qtyB <= 0) {
      throw new BadRequestException(
        'Quantité trop faible : la contrepartie arrondie est nulle',
      );
    }

    const payment = await this.findPayment(offer, dto, acheteurId, qtyB);
    const actors = this.offerActors(offer);
    const productBId = offer.productBId.toString();

    // 1) Prendre la quantité dans l'offre : deux acheteurs simultanés ne
    //    peuvent pas obtenir ensemble plus que le reste.
    const taken = await this.offerModel.findOneAndUpdate(
      { _id: offer._id, isActive: true, quantiteA: { $gte: qtyA } },
      { $inc: { quantiteA: -qtyA } },
      { new: true },
    );
    if (!taken) {
      throw new BadRequestException(
        "La quantité demandée n'est plus disponible dans cette offre",
      );
    }

    // 2) Transferts de droit.
    let reservationReleased = false;
    let rightATransferred = false;
    try {
      if (offer.isReserved) {
        await this.releaseOfferQuantity(actors, qtyA);
        reservationReleased = true;
      }

      await this.transactionsService.applyRightTransfer({
        detentaireId: actors.detentaireAId,
        depotId: actors.depotAId,
        productId: actors.productAId,
        fromId: actors.vendeurId,
        toId: acheteurId,
        quantite: qtyA,
      });
      rightATransferred = true;

      await this.transactionsService.applyRightTransfer({
        detentaireId: payment.detentaireBId,
        depotId: payment.depotBId,
        productId: productBId,
        fromId: acheteurId,
        toId: actors.vendeurId,
        quantite: qtyB,
      });
    } catch (error) {
      await this.compensateFailedPurchase({
        offer,
        acheteurId,
        qtyA,
        reservationReleased,
        rightATransferred,
      });
      throw error;
    }

    // 3) Offre épuisée : la désactiver.
    if (taken.quantiteA <= EXHAUSTED_EPSILON) {
      await this.offerModel.updateOne(
        {
          _id: offer._id,
          isActive: true,
          quantiteA: { $lte: EXHAUSTED_EPSILON },
        },
        { $set: { isActive: false } },
      );
    }

    // 4) Trace au grand livre. Les droits ont déjà changé de main : un échec
    //    ici est journalisé sans défaire l'échange.
    const transactionNumber =
      this.transactionsService.generateTransactionNumber();
    let transactionId: string | null = null;
    try {
      const recorded = await this.transactionsService.recordAppliedTransaction({
        transactionNumber,
        type: TransactionType.ECHANGE,
        initiatorId: acheteurId,
        recipientId: actors.vendeurId,
        productId: actors.productAId,
        // A ne bouge pas physiquement : il reste chez W au même dépôt.
        siteOrigineId: actors.depotAId,
        siteDestinationId: actors.depotAId,
        quantite: qtyA,
        detentaireId: actors.detentaireAId,
        ayantDroitId: acheteurId,
        contrepartieId: productBId,
        rapportEchange: offer.tauxEchange,
        metadata: {
          offerId: actors.offerId,
          vendeurId: actors.vendeurId,
          quantiteB: qtyB,
          detentaireBId: payment.detentaireBId,
          depotBId: payment.depotBId,
        },
      });
      transactionId = (recorded._id as Types.ObjectId).toString();
    } catch (error) {
      console.error(
        `Échange ${transactionNumber} appliqué mais non enregistré: ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    this.sendExchangeNotifications({
      transactionNumber,
      vendeurId: actors.vendeurId,
      detentaireAId: actors.detentaireAId,
      acheteurId,
      detentaireBId: payment.detentaireBId,
      productAId: actors.productAId,
      productBId,
      qtyA,
      qtyB,
    }).catch((error) =>
      console.error('Failed to send exchange notifications:', error),
    );

    return {
      status: 'success',
      message: 'Échange réalisé',
      data: [
        {
          offerId: actors.offerId,
          transactionId,
          transactionNumber,
          quantiteA: qtyA,
          quantiteB: qtyB,
          quantiteRestante: Math.max(0, roundQuantity(taken.quantiteA)),
          detentaireBId: payment.detentaireBId,
          depotBId: payment.depotBId,
        },
      ],
      total: 1,
    };
  }

  // ===================== OUTILS INTERNES =====================

  /**
   * Choisit où l'acheteur paie : parmi les lieux acceptés (filtrés par son
   * choix éventuel), le premier où il possède assez de B disponible.
   */
  private async findPayment(
    offer: ExchangeOfferDocument,
    dto: BuyExchangeOfferDto,
    acheteurId: string,
    qtyB: number,
  ): Promise<{ detentaireBId: string; depotBId: string }> {
    let candidates = this.paymentCandidates(offer);
    if (candidates.length === 0) {
      throw new BadRequestException(
        'Aucun détenteur de contrepartie accepté pour le produit B',
      );
    }

    if (dto.detentaireBId) {
      candidates = candidates.filter(
        (c) => c.detenteurId === dto.detentaireBId,
      );
    }
    if (dto.depotBId) {
      candidates = candidates
        .filter((c) => !c.siteId || c.siteId === dto.depotBId)
        .map((c) => ({ ...c, siteId: dto.depotBId }));
    }
    if (candidates.length === 0) {
      throw new BadRequestException(
        "Le détenteur de contrepartie choisi n'est pas accepté par cette offre",
      );
    }

    for (const candidate of candidates) {
      const actifB = await this.actifsService.findOwnActifHeldByDetentaire({
        userId: acheteurId,
        detentaireId: candidate.detenteurId,
        productId: offer.productBId.toString(),
        depotId: candidate.siteId,
        minDisponible: qtyB,
      });
      if (actifB) {
        return {
          detentaireBId: candidate.detenteurId,
          depotBId: actifB.depotId.toString(),
        };
      }
    }

    throw new BadRequestException(
      `Contrepartie insuffisante : il vous faut ${qtyB} de produit B disponible chez un détenteur de contrepartie accepté par l'offre`,
    );
  }

  /**
   * Lieux acceptés : les lieux précis, puis les détenteurs acceptés sans
   * lieu précis (tous leurs sites conviennent).
   */
  private paymentCandidates(offer: ExchangeOfferDocument): PaymentCandidate[] {
    const locations = (offer.acceptedPaymentLocations ?? []).map((l) => ({
      detenteurId: l.detenteurId.toString(),
      siteId: l.siteId.toString(),
    }));
    const withLocation = new Set(locations.map((l) => l.detenteurId));
    const anySite = (offer.acceptedDetenteurBIds ?? [])
      .map((id) => id.toString())
      .filter((id) => !withLocation.has(id))
      .map((detenteurId) => ({ detenteurId }));
    return [...locations, ...anySite];
  }

  /** Défait un achat interrompu ; chaque étape est tentée et journalisée. */
  private async compensateFailedPurchase(params: {
    offer: ExchangeOfferDocument;
    acheteurId: string;
    qtyA: number;
    reservationReleased: boolean;
    rightATransferred: boolean;
  }): Promise<void> {
    const { offer, acheteurId, qtyA } = params;
    const actors = this.offerActors(offer);
    const log = (step: string, error: unknown) =>
      console.error(
        `Compensation de l'achat sur l'offre ${actors.offerId} (${step}) impossible: ${error instanceof Error ? error.message : String(error)}`,
      );

    if (params.rightATransferred) {
      try {
        await this.transactionsService.applyRightTransfer({
          detentaireId: actors.detentaireAId,
          depotId: actors.depotAId,
          productId: actors.productAId,
          fromId: acheteurId,
          toId: actors.vendeurId,
          quantite: qtyA,
        });
      } catch (error) {
        log('retour du droit sur A', error);
      }
    }

    // Rendre la quantité à l'offre seulement si elle est encore active : une
    // offre retirée entre-temps a déjà libéré son reste.
    let restored = false;
    try {
      restored = !!(await this.offerModel.findOneAndUpdate(
        { _id: offer._id, isActive: true },
        { $inc: { quantiteA: qtyA } },
      ));
    } catch (error) {
      log("remise de la quantité dans l'offre", error);
    }

    if (restored && params.reservationReleased) {
      try {
        await this.reserveOfferQuantity(actors, qtyA);
      } catch (error) {
        log('nouvelle réservation', error);
      }
    }
  }

  private offerActors(offer: ExchangeOfferDocument) {
    return {
      offerId: (offer._id as Types.ObjectId).toString(),
      vendeurId: offer.vendeurId.toString(),
      detentaireAId: offer.detentaireAId.toString(),
      depotAId: offer.depotAId.toString(),
      productAId: offer.productAId.toString(),
    };
  }

  /**
   * Réserve `quantite` de A sur la ligne du vendeur et, s'il dépose chez un
   * tiers, sur la ligne miroir du détenteur (comme un RETRAIT).
   */
  private async reserveOfferQuantity(
    actors: {
      vendeurId: string;
      detentaireAId: string;
      depotAId: string;
      productAId: string;
    },
    quantite: number,
  ): Promise<void> {
    const { vendeurId, detentaireAId, depotAId, productAId } = actors;
    const lineActors = { detentaireId: detentaireAId, ayantDroitId: vendeurId };

    try {
      await this.actifsService.reserveActif(
        vendeurId,
        depotAId,
        productAId,
        quantite,
        lineActors,
      );
    } catch (error) {
      throw new BadRequestException(
        `Stock insuffisant pour publier l'offre : ${error instanceof Error ? error.message : String(error)}`,
      );
    }

    if (detentaireAId === vendeurId) return;

    try {
      await this.actifsService.reserveActif(
        detentaireAId,
        depotAId,
        productAId,
        quantite,
        lineActors,
      );
    } catch (error) {
      await this.actifsService.releasePendingActif(
        vendeurId,
        depotAId,
        productAId,
        quantite,
        lineActors,
      );
      throw new BadRequestException(
        `Stock insuffisant chez le détenteur pour publier l'offre : ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async releaseOfferQuantity(
    actors: {
      vendeurId: string;
      detentaireAId: string;
      depotAId: string;
      productAId: string;
    },
    quantite: number,
  ): Promise<void> {
    const { vendeurId, detentaireAId, depotAId, productAId } = actors;
    const lineActors = { detentaireId: detentaireAId, ayantDroitId: vendeurId };

    await this.actifsService.releasePendingActif(
      vendeurId,
      depotAId,
      productAId,
      quantite,
      lineActors,
    );
    if (detentaireAId !== vendeurId) {
      await this.actifsService.releasePendingActif(
        detentaireAId,
        depotAId,
        productAId,
        quantite,
        lineActors,
      );
    }
  }

  private uniqueLocations(locations: PaymentLocationDto[]) {
    const seen = new Map<string, PaymentLocationDto>();
    for (const l of locations) seen.set(`${l.detenteurId}|${l.siteId}`, l);
    return [...seen.values()];
  }

  /** Chaque site doit appartenir au détenteur avec lequel il est listé. */
  /**
   * Passe une offre active à inactive (de façon atomique : un achat
   * simultané ne peut pas prendre ce qui est libéré), puis libère le reste
   * réservé. Renvoie null si aucune offre active ne correspond au filtre.
   */
  private async withdrawOffer(
    filter: QueryFilter<ExchangeOfferDocument>,
  ): Promise<ExchangeOfferDocument | null> {
    const withdrawn = await this.offerModel.findOneAndUpdate(
      { ...filter, isActive: true },
      { $set: { isActive: false, cancelledAt: new Date() } },
      { new: true },
    );
    if (
      withdrawn &&
      withdrawn.isReserved &&
      withdrawn.quantiteA > EXHAUSTED_EPSILON
    ) {
      await this.releaseOfferQuantity(
        this.offerActors(withdrawn),
        withdrawn.quantiteA,
      );
    }
    return withdrawn;
  }

  /** Défait les lignes déjà publiées quand une ligne suivante échoue. */
  private async rollbackPublication(
    offers: ExchangeOfferDocument[],
  ): Promise<void> {
    for (const offer of offers) {
      try {
        await this.withdrawOffer({ _id: offer._id as Types.ObjectId });
      } catch (error) {
        console.error(
          `[exchange] Retrait de compensation impossible pour l'offre ${String(offer._id)}:`,
          error instanceof Error ? error.message : String(error),
        );
      }
    }
  }

  private async assertLocationsBelongToHolders(
    locations: PaymentLocationDto[],
  ): Promise<void> {
    for (const l of locations) {
      const owned = await this.siteModel.exists({
        _id: new Types.ObjectId(l.siteId),
        siteUserID: new Types.ObjectId(l.detenteurId),
      });
      if (!owned) {
        throw new BadRequestException(
          `Le site ${l.siteId} n'appartient pas au détenteur ${l.detenteurId}`,
        );
      }
    }
  }

  private assertObjectId(id: string): void {
    if (!Types.ObjectId.isValid(id)) {
      throw new BadRequestException('Identifiant invalide');
    }
  }

  /** Prévient V, W, X et Y (une seule fois chacun, même s'ils se confondent). */
  private async sendExchangeNotifications(params: {
    transactionNumber: string;
    vendeurId: string;
    detentaireAId: string;
    acheteurId: string;
    detentaireBId: string;
    productAId: string;
    productBId: string;
    qtyA: number;
    qtyB: number;
  }): Promise<void> {
    const [prodA, prodB] = await Promise.all([
      this.productService.findById(params.productAId),
      this.productService.findById(params.productBId),
    ]);
    const nameA = prodA?.data?.[0]?.productName || 'Produit A';
    const nameB = prodB?.data?.[0]?.productName || 'Produit B';

    const details = [
      {
        label: 'Produit cédé par le vendeur',
        value: `${params.qtyA} ${nameA}`,
      },
      { label: 'Contrepartie payée', value: `${params.qtyB} ${nameB}` },
    ];

    const messages = new Map<string, string>();
    const add = (userId: string, message: string) => {
      const previous = messages.get(userId);
      messages.set(userId, previous ? `${previous} ${message}` : message);
    };
    add(
      params.vendeurId,
      `Votre offre a été prise : vous cédez ${params.qtyA} ${nameA} et recevez ${params.qtyB} ${nameB}.`,
    );
    add(
      params.acheteurId,
      `Échange réalisé : vous recevez ${params.qtyA} ${nameA} contre ${params.qtyB} ${nameB}.`,
    );
    // Un détenteur qui est aussi vendeur ou acheteur est déjà prévenu.
    const parties = new Set([params.vendeurId, params.acheteurId]);
    if (!parties.has(params.detentaireAId)) {
      add(
        params.detentaireAId,
        `Vous détenez ${params.qtyA} ${nameA} dont l'ayant droit a changé (échange public).`,
      );
    }
    if (!parties.has(params.detentaireBId)) {
      add(
        params.detentaireBId,
        `Vous détenez ${params.qtyB} ${nameB} dont l'ayant droit a changé (échange public).`,
      );
    }

    await Promise.all(
      [...messages].map(([userId, message]) =>
        this.transactionsService.notifyMember(userId, {
          title: 'Échange réalisé',
          tone: 'success',
          message,
          reference: params.transactionNumber,
          details,
        }),
      ),
    );
  }
}
