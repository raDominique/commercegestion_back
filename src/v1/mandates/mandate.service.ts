import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryFilter, Types } from 'mongoose';
import {
  resolveConfirmedMember,
  refId,
  toObjectId,
} from 'src/shared/helpers/member.helper';
import { MemberNotifierService } from 'src/shared/notify/member-notifier.service';
import { UsersService } from '../users/users.service';
import { CreateMandateDto, MandateListQueryDto } from './dto/mandate.dto';
import { FormCatalogService } from './form-catalog.service';
import {
  Mandate,
  MandateDocument,
  MandateEventType,
  MandateStatus,
} from './mandate.schema';

const USER_FIELDS = 'userFirstname userName userNickName userEmail userId';
const POPULATE = [
  { path: 'principalId', select: USER_FIELDS },
  { path: 'agentId', select: USER_FIELDS },
  { path: 'allowedCounterpartyIds', select: USER_FIELDS },
];
const LINK_PATH = '/mandats';

/** Transitions autorisées : statut cible → statuts de départ. */
const TRANSITIONS: Record<
  'activate' | 'suspend' | 'revoke',
  { from: MandateStatus[]; to: MandateStatus; event: MandateEventType }
> = {
  activate: {
    from: [MandateStatus.SUSPENDED],
    to: MandateStatus.ACTIVE,
    event: MandateEventType.ACTIVATED,
  },
  suspend: {
    from: [MandateStatus.ACTIVE],
    to: MandateStatus.SUSPENDED,
    event: MandateEventType.SUSPENDED,
  },
  revoke: {
    from: [MandateStatus.SUSPENDED, MandateStatus.ACTIVE],
    to: MandateStatus.REVOKED,
    event: MandateEventType.REVOKED,
  },
};

@Injectable()
export class MandateService {
  constructor(
    @InjectModel(Mandate.name)
    private readonly mandateModel: Model<MandateDocument>,
    private readonly usersService: UsersService,
    private readonly forms: FormCatalogService,
    private readonly notifier: MemberNotifierService,
  ) {}

  // ===================== CRÉATION (F075) =====================

  async create(dto: CreateMandateDto, principalId: string) {
    const agent = await resolveConfirmedMember(
      this.usersService,
      { id: dto.agentId, email: dto.agentEmail },
      "l'agent",
    );
    const agentId = refId(agent._id);
    if (agentId === principalId) {
      throw new BadRequestException(
        "L'agent doit être un autre membre que le mandant",
      );
    }

    await this.assertDelegablePermissions(dto.permissions);

    const counterparties = dto.allowedCounterpartyIds ?? [];
    for (const id of counterparties) {
      await resolveConfirmedMember(
        this.usersService,
        { id },
        'la contrepartie',
      );
    }

    let endsAt: Date | null = null;
    if (dto.endsAt) {
      endsAt = new Date(dto.endsAt);
      if (endsAt.getTime() <= Date.now()) {
        throw new BadRequestException('La date de fin doit être dans le futur');
      }
    }

    const now = new Date();
    const mandate = await this.mandateModel.create({
      principalId: new Types.ObjectId(principalId),
      agentId: new Types.ObjectId(agentId),
      name: dto.name.trim(),
      note: dto.note?.trim() || null,
      permissions: [...dto.permissions].sort(),
      allowedCounterpartyIds: counterparties.map(
        (id) => new Types.ObjectId(id),
      ),
      endsAt,
      status: MandateStatus.SUSPENDED,
      events: [
        {
          type: MandateEventType.CREATED,
          at: now,
          by: new Types.ObjectId(principalId),
        },
      ],
    });

    return {
      status: 'success',
      message:
        'Mandat créé avec le statut Suspendu : activez-le pour que la délégation prenne effet',
      data: [await mandate.populate(POPULATE)],
      total: 1,
    };
  }

  // ===================== CONSULTATION (F076, F077, F078) =====================

  async list(userId: string, query: MandateListQueryDto) {
    await this.expireDue();
    const me = new Types.ObjectId(userId);
    const role = query.role ?? 'principal';
    const filter: QueryFilter<MandateDocument> =
      role === 'agent' ? { agentId: me } : { principalId: me };
    if (query.status) filter.status = query.status;

    const page = query.page ?? 1;
    const limit = query.limit ?? 20;
    const [data, total] = await Promise.all([
      this.mandateModel
        .find(filter)
        .sort({ createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate(POPULATE)
        .exec(),
      this.mandateModel.countDocuments(filter),
    ]);
    return {
      status: 'success',
      message: role === 'agent' ? 'Mes mandats' : 'Mes agents',
      data,
      total,
      page,
      limit,
    };
  }

  async findOne(mandateId: string, userId: string) {
    await this.expireDue();
    const mandate = await this.mandateModel
      .findById(toObjectId(mandateId, 'Identifiant de mandat'))
      .populate(POPULATE)
      .exec();
    // 404 plutôt que 403 : pas de fuite d'existence.
    if (!mandate || !this.involves(mandate, userId)) {
      throw new NotFoundException('Mandat introuvable');
    }
    return { status: 'success', message: 'Mandat', data: [mandate], total: 1 };
  }

  /** Notifications de mandat de l'agent (F078), les plus récentes d'abord. */
  async notifications(agentId: string, page = 1, limit = 20) {
    await this.expireDue();
    const mandates = await this.mandateModel
      .find({ agentId: new Types.ObjectId(agentId) })
      .select('name principalId status events')
      .populate({ path: 'principalId', select: USER_FIELDS })
      .lean()
      .exec();
    const events = mandates
      .flatMap((m) =>
        m.events.map((e, seq) => ({
          mandateId: refId(m._id),
          mandateName: m.name,
          mandant: m.principalId,
          currentStatus: m.status,
          type: e.type,
          at: e.at,
          seq,
        })),
      )
      // Du plus récent au plus ancien ; à date égale, l'ordre d'ajout.
      .sort(
        (a, b) =>
          new Date(b.at).getTime() - new Date(a.at).getTime() || b.seq - a.seq,
      )
      .map(({ seq: _seq, ...event }) => event);
    return {
      status: 'success',
      message: 'Notifications de mandat',
      data: events.slice((page - 1) * limit, page * limit),
      total: events.length,
      page,
      limit,
    };
  }

  // ===================== CYCLE DE VIE =====================

  activate(mandateId: string, principalId: string) {
    return this.transition(mandateId, principalId, 'activate');
  }

  suspend(mandateId: string, principalId: string) {
    return this.transition(mandateId, principalId, 'suspend');
  }

  revoke(mandateId: string, principalId: string) {
    return this.transition(mandateId, principalId, 'revoke');
  }

  // ===================== CONTRÔLE (MandateGuard) =====================

  /**
   * Mandat utilisable par `agentId` pour le compte de `principalId` sur le
   * parcours `formCode` : actif, non expiré, parcours délégué. L'expiration
   * est contrôlée ici, à la lecture, sans attendre de traitement différé.
   */
  async findUsable(
    principalId: string,
    agentId: string,
    formCode: string,
  ): Promise<MandateDocument | null> {
    if (!Types.ObjectId.isValid(principalId)) return null;
    return this.mandateModel
      .findOne({
        principalId: new Types.ObjectId(principalId),
        agentId: new Types.ObjectId(agentId),
        status: MandateStatus.ACTIVE,
        permissions: formCode,
        $or: [{ endsAt: null }, { endsAt: { $gt: new Date() } }],
      })
      .exec();
  }

  // ===================== INTERNES =====================

  private async transition(
    mandateId: string,
    principalId: string,
    action: keyof typeof TRANSITIONS,
  ) {
    await this.expireDue();
    const _id = toObjectId(mandateId, 'Identifiant de mandat');
    const rule = TRANSITIONS[action];
    const now = new Date();
    const filter: QueryFilter<MandateDocument> = {
      _id,
      principalId: new Types.ObjectId(principalId),
      status: { $in: rule.from },
    };
    if (action === 'activate') {
      filter.$or = [{ endsAt: null }, { endsAt: { $gt: now } }];
    }

    const updated = await this.mandateModel
      .findOneAndUpdate(
        filter,
        {
          $set: { status: rule.to },
          $push: {
            events: {
              type: rule.event,
              at: now,
              by: new Types.ObjectId(principalId),
            },
          },
        },
        { new: true },
      )
      .populate(POPULATE)
      .exec();

    if (!updated) {
      const existing = await this.mandateModel.findById(_id).exec();
      if (!existing || refId(existing.principalId) !== principalId) {
        throw new NotFoundException('Mandat introuvable');
      }
      throw new ConflictException({
        code: 'MANDATE_INVALID_TRANSITION',
        message: `Action impossible sur un mandat au statut ${existing.status}`,
      });
    }

    const labels = {
      activate: ['Mandat activé', 'success', 'est désormais actif'],
      suspend: ['Mandat suspendu', 'warning', 'a été suspendu'],
      revoke: ['Mandat révoqué', 'warning', 'a été révoqué'],
    } as const;
    const [title, tone, verb] = labels[action];
    this.notifier.send(refId(updated.agentId), {
      title,
      tone,
      message: `Le mandat « ${updated.name} » ${verb} par votre mandant.`,
      reference: updated.name,
      details: [
        { label: 'Parcours délégués', value: updated.permissions.join(', ') },
      ],
      linkPath: LINK_PATH,
    });

    return { status: 'success', message: title, data: [updated], total: 1 };
  }

  /** Passe en EXPIRED les mandats actifs dont la date de fin est atteinte. */
  private async expireDue(): Promise<void> {
    const now = new Date();
    await this.mandateModel.updateMany(
      { status: MandateStatus.ACTIVE, endsAt: { $ne: null, $lte: now } },
      {
        $set: { status: MandateStatus.EXPIRED },
        $push: {
          events: { type: MandateEventType.EXPIRED, at: now, by: null },
        },
      },
    );
  }

  private async assertDelegablePermissions(codes: string[]): Promise<void> {
    const refused: string[] = [];
    for (const code of codes) {
      const form = await this.forms.get(code);
      if (!form || !form.connected || !form.delegable) refused.push(code);
    }
    if (refused.length) {
      throw new BadRequestException(
        `Parcours non raccordés ou non délégables : ${refused.join(', ')}`,
      );
    }
  }

  private involves(mandate: MandateDocument, userId: string): boolean {
    return (
      refId(mandate.principalId) === userId || refId(mandate.agentId) === userId
    );
  }
}
