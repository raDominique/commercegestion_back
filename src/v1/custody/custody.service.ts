import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryFilter, Types } from 'mongoose';
import {
  refId,
  resolveConfirmedMember,
  toObjectId,
} from 'src/shared/helpers/member.helper';
import { MemberNotifierService } from 'src/shared/notify/member-notifier.service';
import { Actif, ActifDocument } from '../actifs/actifs.schema';
import { AuditAction, EntityType } from '../audit/audit-log.schema';
import { AuditService } from '../audit/audit.service';
import { ProductService } from '../products/products.service';
import { UsersService } from '../users/users.service';
import {
  CUSTODY_CONSENT_TEXT_VERSION,
  CustodyRelationship,
  CustodyRelationshipDocument,
  RelationshipStatus,
  ScopeMode,
} from './custody-relationship.schema';
import { projectDepositorProfile } from './depositor-profile';
import {
  CreateCustodyRequestDto,
  CustodyListQueryDto,
} from './dto/custody.dto';

const USER_FIELDS = 'userFirstname userName userNickName userEmail userId';
const POPULATE = [
  { path: 'depositorId', select: USER_FIELDS },
  { path: 'custodianId', select: USER_FIELDS },
  { path: 'scopeProductIds', select: 'productName codeCPC' },
];
const LINK_PATH = '/depositaires';

/** Erreur Mongo de clé dupliquée (index unique partiel). */
const isDuplicateKey = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: number }).code === 11000;

@Injectable()
export class CustodyService {
  constructor(
    @InjectModel(CustodyRelationship.name)
    private readonly relationModel: Model<CustodyRelationshipDocument>,
    @InjectModel(Actif.name)
    private readonly actifModel: Model<ActifDocument>,
    private readonly usersService: UsersService,
    private readonly productService: ProductService,
    private readonly auditService: AuditService,
    private readonly notifier: MemberNotifierService,
  ) {}

  // ===================== DEMANDE (F026) =====================

  async request(dto: CreateCustodyRequestDto, depositorId: string) {
    const custodian = await resolveConfirmedMember(
      this.usersService,
      { id: dto.custodianId, email: dto.custodianEmail },
      'le dépositaire',
    );
    const custodianId = refId(custodian._id);
    if (custodianId === depositorId) {
      throw new BadRequestException(
        'Le dépositaire doit être un autre membre que le demandeur',
      );
    }

    const productIds = dto.productIds ?? [];
    if (dto.scopeMode === ScopeMode.ALL && productIds.length) {
      throw new BadRequestException(
        'Le périmètre « Tous les produits » ne prend pas de sélection',
      );
    }
    if (dto.scopeMode !== ScopeMode.ALL && !productIds.length) {
      throw new BadRequestException(
        'Sélectionnez au moins un produit pour une liste inclusive ou exclusive',
      );
    }
    for (const productId of productIds) {
      const product = await this.productService.findById(productId);
      if (!product.data?.[0]?.productValidation) {
        throw new BadRequestException(
          `Le produit ${productId} n'est pas validé`,
        );
      }
    }

    const shareSponsors = dto.shareSponsors ?? false;
    let relation: CustodyRelationshipDocument;
    try {
      relation = await this.relationModel.create({
        depositorId: new Types.ObjectId(depositorId),
        custodianId: new Types.ObjectId(custodianId),
        scopeMode: dto.scopeMode,
        scopeProductIds: productIds.map((id) => new Types.ObjectId(id)),
        consents: [
          {
            givenAt: new Date(),
            textVersion: CUSTODY_CONSENT_TEXT_VERSION,
            sharingLevel: dto.sharingLevel,
            shareSponsors,
          },
        ],
        message: dto.message?.trim() || null,
        status: RelationshipStatus.PENDING,
      });
    } catch (error) {
      if (isDuplicateKey(error)) {
        throw new ConflictException({
          code: 'RELATIONSHIP_ALREADY_EXISTS',
          message:
            'Une relation en attente ou active existe déjà avec ce dépositaire',
        });
      }
      throw error;
    }

    this.notifier.send(custodianId, {
      title: 'Nouvelle demande de relation de garde',
      tone: 'info',
      message:
        'Un membre demande à vous confier ses droits. Examinez le périmètre proposé avant d’accepter la conservation.',
      details: [
        { label: 'Périmètre', value: dto.scopeMode },
        { label: 'Partage du profil', value: dto.sharingLevel },
      ],
      reason: relation.message ?? undefined,
      linkPath: '/deposants',
    });

    return {
      status: 'success',
      message:
        'Demande de relation envoyée : elle doit être acceptée avant tout nouveau dépôt',
      data: [await relation.populate(POPULATE)],
      total: 1,
    };
  }

  // ===================== CONSULTATION (F027, F028, F030) =====================

  async list(userId: string, query: CustodyListQueryDto) {
    const me = new Types.ObjectId(userId);
    const role = query.role ?? 'depositor';
    const filter: QueryFilter<CustodyRelationshipDocument> =
      role === 'custodian' ? { custodianId: me } : { depositorId: me };
    if (query.status) filter.status = query.status;

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [data, total] = await Promise.all([
      this.relationModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate(POPULATE)
        .exec(),
      this.relationModel.countDocuments(filter),
    ]);
    return {
      status: 'success',
      message: role === 'custodian' ? 'Mes déposants' : 'Mes dépositaires',
      data,
      total,
      page,
      limit,
    };
  }

  async findOne(relationId: string, userId: string) {
    const relation = await this.relationModel
      .findById(toObjectId(relationId, 'Identifiant de relation'))
      .populate(POPULATE)
      .exec();
    if (!relation || !this.involves(relation, userId)) {
      throw new NotFoundException('Relation introuvable');
    }
    return {
      status: 'success',
      message: 'Relation',
      data: [relation],
      total: 1,
    };
  }

  /**
   * Profil du déposant vu par le dépositaire (F030), filtré selon le dernier
   * consentement. Chaque consultation est auditée.
   */
  async depositorProfile(
    relationId: string,
    custodianId: string,
    meta: { ipAddress?: string; userAgent?: string } = {},
  ) {
    const relation = await this.relationModel
      .findById(toObjectId(relationId, 'Identifiant de relation'))
      .exec();
    if (
      !relation ||
      refId(relation.custodianId) !== custodianId ||
      ![RelationshipStatus.PENDING, RelationshipStatus.ACTIVE].includes(
        relation.status,
      )
    ) {
      throw new NotFoundException('Relation introuvable');
    }
    const consent = relation.consents[relation.consents.length - 1];
    const depositor = await this.usersService.getById(
      refId(relation.depositorId),
    );
    const profile = projectDepositorProfile(
      depositor.toObject() as Record<string, unknown>,
      consent.sharingLevel,
    );

    await this.auditService
      .log({
        action: AuditAction.VIEW_DEPOSITOR_PROFILE,
        entityType: EntityType.CUSTODY_RELATIONSHIP,
        entityId: refId(relation._id),
        userId: custodianId,
        newState: {
          depositorId: refId(relation.depositorId),
          sharingLevel: consent.sharingLevel,
          consentTextVersion: consent.textVersion,
        },
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
      })
      .catch(() => undefined);

    return {
      status: 'success',
      message: 'Profil du déposant',
      data: [profile],
      total: 1,
    };
  }

  // ===================== DÉCISIONS =====================

  /** Le dépositaire accepte : la relation devient ACTIVE (F029). */
  async accept(relationId: string, custodianId: string) {
    const relation = await this.transition(
      relationId,
      { custodianId: new Types.ObjectId(custodianId) },
      [RelationshipStatus.PENDING],
      {
        status: RelationshipStatus.ACTIVE,
        decidedAt: new Date(),
        decidedBy: new Types.ObjectId(custodianId),
      },
    );
    this.notifier.send(refId(relation.depositorId), {
      title: 'Relation de garde acceptée',
      tone: 'success',
      message:
        'Le dépositaire a accepté de conserver vos droits : vos dépôts chez lui sont possibles dans la limite du périmètre convenu.',
      linkPath: LINK_PATH,
    });
    return {
      status: 'success',
      message: 'Relation acceptée',
      data: [relation],
      total: 1,
    };
  }

  /** Le dépositaire refuse (F029). */
  async reject(relationId: string, custodianId: string, motif?: string) {
    const relation = await this.transition(
      relationId,
      { custodianId: new Types.ObjectId(custodianId) },
      [RelationshipStatus.PENDING],
      {
        status: RelationshipStatus.REJECTED,
        decidedAt: new Date(),
        decidedBy: new Types.ObjectId(custodianId),
        motif: motif?.trim() || null,
      },
    );
    this.notifier.send(refId(relation.depositorId), {
      title: 'Relation de garde refusée',
      tone: 'warning',
      message:
        'Le dépositaire a refusé votre demande : aucun dépôt n’est possible chez lui.',
      reason: relation.motif ?? undefined,
      linkPath: LINK_PATH,
    });
    return {
      status: 'success',
      message: 'Relation refusée',
      data: [relation],
      total: 1,
    };
  }

  /** Le déposant retire sa demande avant décision. */
  async cancel(relationId: string, depositorId: string) {
    const relation = await this.transition(
      relationId,
      { depositorId: new Types.ObjectId(depositorId) },
      [RelationshipStatus.PENDING],
      {
        status: RelationshipStatus.CANCELLED,
        decidedAt: new Date(),
        decidedBy: new Types.ObjectId(depositorId),
      },
    );
    this.notifier.send(refId(relation.custodianId), {
      title: 'Demande de relation retirée',
      tone: 'info',
      message: 'Le demandeur a retiré sa demande de relation de garde.',
      linkPath: '/deposants',
    });
    return {
      status: 'success',
      message: 'Demande retirée',
      data: [relation],
      total: 1,
    };
  }

  /**
   * Fin d'une relation active, à l'initiative de l'un ou l'autre. Refusée
   * tant que le déposant détient des droits chez le dépositaire (RG-REL-10).
   */
  async terminate(relationId: string, userId: string, motif?: string) {
    const _id = toObjectId(relationId, 'Identifiant de relation');
    const existing = await this.relationModel.findById(_id).exec();
    if (!existing || !this.involves(existing, userId)) {
      throw new NotFoundException('Relation introuvable');
    }
    const remaining = await this.actifModel.exists({
      userId: existing.depositorId,
      detentaire: existing.custodianId,
      isActive: true,
      $or: [{ quantite: { $ne: 0 } }, { quantiteEnAttente: { $gt: 0 } }],
    });
    if (remaining) {
      throw new ConflictException({
        code: 'RELATIONSHIP_HAS_BALANCES',
        message:
          'Des soldes subsistent chez ce dépositaire : effectuez d’abord le retrait intégral',
      });
    }

    const me = new Types.ObjectId(userId);
    const relation = await this.transition(
      relationId,
      { $or: [{ depositorId: me }, { custodianId: me }] },
      [RelationshipStatus.ACTIVE],
      {
        status: RelationshipStatus.TERMINATED,
        decidedAt: new Date(),
        decidedBy: new Types.ObjectId(userId),
        motif: motif?.trim() || null,
      },
    );
    const other =
      refId(relation.depositorId) === userId
        ? refId(relation.custodianId)
        : refId(relation.depositorId);
    this.notifier.send(other, {
      title: 'Relation de garde terminée',
      tone: 'warning',
      message: 'La relation de garde a pris fin.',
      reason: relation.motif ?? undefined,
      linkPath: LINK_PATH,
    });
    return {
      status: 'success',
      message: 'Relation terminée',
      data: [relation],
      total: 1,
    };
  }

  // ===================== INTERNES =====================

  /**
   * Transition atomique : n'aboutit que si la relation appartient à
   * l'appelant (`owner`) et a un statut de départ autorisé. Sinon 404 (pas
   * de fuite d'existence) ou 409 (transition invalide).
   */
  private async transition(
    relationId: string,
    owner: QueryFilter<CustodyRelationshipDocument>,
    from: RelationshipStatus[],
    set: Partial<CustodyRelationship>,
  ): Promise<CustodyRelationshipDocument> {
    const _id = toObjectId(relationId, 'Identifiant de relation');
    const updated = await this.relationModel
      .findOneAndUpdate(
        { ...owner, _id, status: { $in: from } },
        { $set: set },
        { new: true },
      )
      .populate(POPULATE)
      .exec();
    if (updated) return updated;

    const existing = await this.relationModel.findOne({ ...owner, _id }).exec();
    if (!existing) throw new NotFoundException('Relation introuvable');
    throw new ConflictException({
      code:
        from.length === 1 && from[0] === RelationshipStatus.PENDING
          ? 'RELATIONSHIP_NOT_PENDING'
          : 'RELATIONSHIP_NOT_ACTIVE',
      message: `Action impossible sur une relation au statut ${existing.status}`,
    });
  }

  private involves(
    relation: CustodyRelationshipDocument,
    userId: string,
  ): boolean {
    return (
      refId(relation.depositorId) === userId ||
      refId(relation.custodianId) === userId
    );
  }
}
