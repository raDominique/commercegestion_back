import { ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import {
  CustodyRelationship,
  CustodyRelationshipDocument,
  RelationshipStatus,
  ScopeMode,
} from './custody-relationship.schema';

/** Variable d'environnement qui rend la relation de garde obligatoire. */
export const CUSTODY_REQUIRED_ENV = 'CUSTODY_RELATIONSHIP_REQUIRED';

type ScopeFields = Pick<CustodyRelationship, 'scopeMode' | 'scopeProductIds'>;

/** Le produit entre-t-il dans le périmètre de la relation ? */
export function scopeCovers(relation: ScopeFields, productId: string): boolean {
  const listed = relation.scopeProductIds.some(
    (id) => String(id) === productId,
  );
  switch (relation.scopeMode) {
    case ScopeMode.ALL:
      return true;
    case ScopeMode.INCLUDE:
      return listed;
    case ScopeMode.EXCLUDE:
      return !listed;
    default:
      return false;
  }
}

/**
 * Politique de garde (RG-REL-06) : un Dépôt chez un autre membre exige une
 * relation ACTIVE avec lui, dont le périmètre couvre le produit.
 *
 * Le contrôle ne s'applique que si `CUSTODY_RELATIONSHIP_REQUIRED=true`, pour
 * laisser le temps de formaliser les relations des dépôts existants.
 */
@Injectable()
export class CustodyPolicyService {
  constructor(
    @InjectModel(CustodyRelationship.name)
    private readonly relationModel: Model<CustodyRelationshipDocument>,
    private readonly config: ConfigService,
  ) {}

  isEnforced(): boolean {
    return this.config.get<string>(CUSTODY_REQUIRED_ENV) === 'true';
  }

  async assertCanDeposit(
    depositorId: string,
    custodianId: string,
    productId: string,
  ): Promise<void> {
    if (depositorId === custodianId || !this.isEnforced()) return;

    const relation = await this.relationModel
      .findOne({
        depositorId: new Types.ObjectId(depositorId),
        custodianId: new Types.ObjectId(custodianId),
        status: RelationshipStatus.ACTIVE,
      })
      .select('scopeMode scopeProductIds')
      .lean<ScopeFields>()
      .exec();

    if (!relation) {
      throw new ForbiddenException(
        "Dépôt impossible : aucune relation de garde active avec ce dépositaire. Envoyez d'abord une demande de relation (Mes dépositaires).",
      );
    }
    if (!scopeCovers(relation, productId)) {
      throw new ForbiddenException(
        'Dépôt impossible : ce produit est hors du périmètre de la relation de garde avec ce dépositaire.',
      );
    }
  }
}
