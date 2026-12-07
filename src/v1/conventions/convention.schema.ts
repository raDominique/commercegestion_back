import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type ConventionDocument = Convention & Document;

export enum ConventionStatut {
  /** Créée, en attente de la signature de toutes les parties prenantes. */
  EN_ATTENTE_SIGNATURES = 'EN_ATTENTE_SIGNATURES',
  /** Signée par tous : les échéances peuvent être exécutées. */
  ACTIVE = 'ACTIVE',
  /** Toutes les échéances ont été exécutées. */
  TERMINEE = 'TERMINEE',
  /** Refusée par une partie ou annulée par l'initiateur avant activation. */
  ANNULEE = 'ANNULEE',
}

export enum EcheanceStatut {
  A_VENIR = 'A_VENIR',
  /** Exécution en cours (verrou contre une double exécution). */
  EN_COURS = 'EN_COURS',
  EXECUTEE = 'EXECUTEE',
}

@Schema({ _id: false })
export class ConventionPartie {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  userId: Types.ObjectId;

  @Prop({ type: Date, default: null })
  signedAt: Date | null;
}
export const ConventionPartieSchema =
  SchemaFactory.createForClass(ConventionPartie);

@Schema({ _id: false })
export class EcheanceLigne {
  @Prop({ type: Types.ObjectId, ref: 'Product', required: true })
  productId: Types.ObjectId;

  @Prop({ type: Number, required: true, min: 0 })
  quantite: number;
}
export const EcheanceLigneSchema = SchemaFactory.createForClass(EcheanceLigne);

/**
 * À la date prévue, le débiteur cède au créancier son droit sur les produits
 * des lignes, détenus par `detentaireId` sur `siteId` (virement de droit).
 */
@Schema()
export class Echeance {
  readonly _id?: Types.ObjectId;

  @Prop({ type: Number, required: true })
  numero: number;

  @Prop({ type: Date, required: true })
  dateEcheance: Date;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  debiteurId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  creancierId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  detentaireId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Site', required: true })
  siteId: Types.ObjectId;

  @Prop({ type: [EcheanceLigneSchema], default: [] })
  lignes: EcheanceLigne[];

  @Prop({
    type: String,
    enum: Object.values(EcheanceStatut),
    default: EcheanceStatut.A_VENIR,
  })
  statut: EcheanceStatut;

  @Prop({ type: Date, default: null })
  executedAt: Date | null;

  @Prop({ type: [Types.ObjectId], ref: 'Transaction', default: [] })
  transactionIds: Types.ObjectId[];
}
export const EcheanceSchema = SchemaFactory.createForClass(Echeance);

@Schema({ timestamps: true })
export class Convention {
  readonly _id?: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  initiatorId: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  objet: string;

  @Prop({ type: String, default: null })
  description: string | null;

  @Prop({ type: [ConventionPartieSchema], default: [] })
  parties: ConventionPartie[];

  @Prop({
    type: String,
    enum: Object.values(ConventionStatut),
    default: ConventionStatut.EN_ATTENTE_SIGNATURES,
    index: true,
  })
  statut: ConventionStatut;

  @Prop({ type: [EcheanceSchema], default: [] })
  echeances: Echeance[];

  @Prop({ type: Date, default: null })
  activatedAt: Date | null;

  @Prop({ type: Date, default: null })
  completedAt: Date | null;

  @Prop({ type: Date, default: null })
  cancelledAt: Date | null;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  cancelledBy: Types.ObjectId | null;

  @Prop({ type: String, default: null })
  motifAnnulation: string | null;
}

export const ConventionSchema = SchemaFactory.createForClass(Convention);

ConventionSchema.index({ 'parties.userId': 1, statut: 1, createdAt: -1 });
ConventionSchema.index({ initiatorId: 1, createdAt: -1 });
