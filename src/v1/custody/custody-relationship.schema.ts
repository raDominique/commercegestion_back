import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type CustodyRelationshipDocument = CustodyRelationship & Document;

/** Périmètre des produits couverts par la relation. */
export enum ScopeMode {
  ALL = 'ALL',
  /** Uniquement les produits sélectionnés. */
  INCLUDE = 'INCLUDE',
  /** Tous les produits sauf la sélection (un nouveau produit est couvert). */
  EXCLUDE = 'EXCLUDE',
}

/** Niveau de partage du profil du déposant avec le dépositaire. */
export enum SharingLevel {
  MINIMAL = 'MINIMAL',
  EXTENDED = 'EXTENDED',
  FULL = 'FULL',
}

export enum RelationshipStatus {
  PENDING = 'PENDING',
  ACTIVE = 'ACTIVE',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
  /** Réservé : suspension par le dépositaire (à clarifier avec le client). */
  SUSPENDED = 'SUSPENDED',
  TERMINATED = 'TERMINATED',
}

/** Version du texte de consentement affiché par le formulaire F026. */
export const CUSTODY_CONSENT_TEXT_VERSION = '2026-12-20';

/** Consentement immuable : un changement ajoute un enregistrement. */
@Schema({ _id: false })
export class ConsentRecord {
  @Prop({ type: Date, required: true })
  givenAt!: Date;

  @Prop({ type: String, required: true })
  textVersion!: string;

  @Prop({ type: String, enum: Object.values(SharingLevel), required: true })
  sharingLevel!: SharingLevel;

  @Prop({ type: Boolean, required: true })
  shareSponsors!: boolean;
}
export const ConsentRecordSchema = SchemaFactory.createForClass(ConsentRecord);

/**
 * Relation orientée déposant → dépositaire. Elle ne crée aucune écriture et ne
 * modifie aucun solde (RG-REL-03) ; une fois active, elle autorise les Dépôts
 * des produits de son périmètre (RG-REL-06).
 */
@Schema({ timestamps: true, optimisticConcurrency: true })
export class CustodyRelationship {
  readonly _id?: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  depositorId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  custodianId!: Types.ObjectId;

  @Prop({ type: String, enum: Object.values(ScopeMode), required: true })
  scopeMode!: ScopeMode;

  @Prop({ type: [Types.ObjectId], ref: 'Product', default: [] })
  scopeProductIds!: Types.ObjectId[];

  /** Ajout seul, jamais modifié. Le dernier fait foi. */
  @Prop({ type: [ConsentRecordSchema], default: [] })
  consents!: ConsentRecord[];

  @Prop({ type: String, default: null })
  message!: string | null;

  /** Justificatifs (clés de fichiers). Pas encore alimenté : à clarifier. */
  @Prop({ type: [String], default: [] })
  attachments!: string[];

  @Prop({
    type: String,
    enum: Object.values(RelationshipStatus),
    default: RelationshipStatus.PENDING,
    index: true,
  })
  status!: RelationshipStatus;

  @Prop({ type: Date, default: null })
  decidedAt!: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  decidedBy!: Types.ObjectId | null;

  @Prop({ type: String, default: null })
  motif!: string | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const CustodyRelationshipSchema =
  SchemaFactory.createForClass(CustodyRelationship);

/** Une seule relation PENDING ou ACTIVE par couple orienté (RG-REL-02). */
CustodyRelationshipSchema.index(
  { depositorId: 1, custodianId: 1 },
  {
    unique: true,
    partialFilterExpression: {
      status: { $in: [RelationshipStatus.PENDING, RelationshipStatus.ACTIVE] },
    },
  },
);
