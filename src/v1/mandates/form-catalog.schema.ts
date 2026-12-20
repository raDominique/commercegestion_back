import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document } from 'mongoose';

export type FormCatalogDocument = FormCatalog & Document;

/**
 * Référentiel des parcours (formulaires Fxxx). Le code Fxxx est l'unité de
 * permission des mandats : un parcours non raccordé, ou non délégable, ne
 * peut pas être exercé par un agent.
 */
@Schema({ timestamps: true, collection: 'formcatalog' })
export class FormCatalog {
  @Prop({ type: String, required: true, unique: true, trim: true })
  code!: string;

  @Prop({ type: String, required: true })
  label!: string;

  @Prop({ type: String, required: true })
  module!: string;

  /** Parcours raccordé au système de permissions. */
  @Prop({ type: Boolean, default: false })
  connected!: boolean;

  /** Faux pour les actions sensibles (mandats, profil, consentements). */
  @Prop({ type: Boolean, default: true })
  delegable!: boolean;
}

export const FormCatalogSchema = SchemaFactory.createForClass(FormCatalog);
