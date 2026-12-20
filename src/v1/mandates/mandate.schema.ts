import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type MandateDocument = Mandate & Document;

export enum MandateStatus {
  /** État initial : aucune délégation effective (RG-MAN-01). */
  SUSPENDED = 'SUSPENDED',
  ACTIVE = 'ACTIVE',
  /** Date de fin atteinte. Calculé à la lecture, puis enregistré. */
  EXPIRED = 'EXPIRED',
  /** Fin définitive décidée par le mandant. */
  REVOKED = 'REVOKED',
}

export enum MandateEventType {
  CREATED = 'CREATED',
  ACTIVATED = 'ACTIVATED',
  SUSPENDED = 'SUSPENDED',
  REVOKED = 'REVOKED',
  EXPIRED = 'EXPIRED',
}

/** Événement du mandat : sert d'historique et de notifications (F078). */
@Schema({ _id: true, timestamps: false })
export class MandateEvent {
  readonly _id?: Types.ObjectId;

  @Prop({ type: String, enum: Object.values(MandateEventType), required: true })
  type!: MandateEventType;

  @Prop({ type: Date, required: true })
  at!: Date;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  by!: Types.ObjectId | null;
}
export const MandateEventSchema = SchemaFactory.createForClass(MandateEvent);

@Schema({ timestamps: true, optimisticConcurrency: true })
export class Mandate {
  readonly _id?: Types.ObjectId;

  /** Mandant : le membre pour le compte de qui l'agent agit. */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  principalId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  agentId!: Types.ObjectId;

  @Prop({ type: String, required: true, trim: true })
  name!: string;

  @Prop({ type: String, default: null })
  note!: string | null;

  /** Codes de parcours Fxxx délégués. */
  @Prop({ type: [String], required: true })
  permissions!: string[];

  /**
   * « Agent initiateur » : contreparties vers lesquelles l'agent peut initier
   * des opérations (liste blanche, chaque membre vérifié). Vide = aucune
   * restriction. Portée exacte à confirmer avec le client (question 11).
   */
  @Prop({ type: [Types.ObjectId], ref: 'User', default: [] })
  allowedCounterpartyIds!: Types.ObjectId[];

  /** Fin du mandat (UTC). Null = sans échéance. */
  @Prop({ type: Date, default: null })
  endsAt!: Date | null;

  @Prop({
    type: String,
    enum: Object.values(MandateStatus),
    default: MandateStatus.SUSPENDED,
    index: true,
  })
  status!: MandateStatus;

  @Prop({ type: [MandateEventSchema], default: [] })
  events!: MandateEvent[];

  createdAt?: Date;
  updatedAt?: Date;
}

export const MandateSchema = SchemaFactory.createForClass(Mandate);
MandateSchema.index({ agentId: 1, principalId: 1, status: 1 });
