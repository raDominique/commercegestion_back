import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type DefaultPriceDocument = DefaultPrice & Document;

/**
 * Prix par défaut d'un membre pour un produit détenu par un détenteur sur un
 * site. Simple suggestion qui pré-remplit les échanges (RG-PRIX-02) : le prix
 * retenu est toujours celui de la transaction validée (RG-PRIX-03).
 */
@Schema({ timestamps: true })
export class DefaultPrice {
  readonly _id?: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Product', required: true })
  productId!: Types.ObjectId;

  /** Membre chez qui le produit est détenu. */
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  detentaireId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Site', required: true })
  siteId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Product', required: true })
  counterProductId!: Types.ObjectId;

  /**
   * Unités de contrepartie pour 1 unité de produit (même convention que le
   * rapport de l'échange public). Stocké en Number comme les autres
   * quantités et rapports de la plateforme.
   */
  @Prop({ type: Number, required: true, min: 0 })
  rate!: number;

  createdAt?: Date;
  updatedAt?: Date;
}

export const DefaultPriceSchema = SchemaFactory.createForClass(DefaultPrice);

/** Un seul prix par (membre, produit, détenteur, site) (RG-PRIX-01). */
DefaultPriceSchema.index(
  { ownerId: 1, productId: 1, detentaireId: 1, siteId: 1 },
  { unique: true },
);
