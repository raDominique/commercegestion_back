import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type ExchangeOfferDocument = ExchangeOffer & Document;

/** Lieu où le vendeur accepte d'être payé : un site d'un détenteur Y. */
@Schema({ _id: false })
export class PaymentLocation {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  detenteurId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Site', required: true })
  siteId: Types.ObjectId;
}

export const PaymentLocationSchema =
  SchemaFactory.createForClass(PaymentLocation);

@Schema({ timestamps: true })
export class ExchangeOffer {
  readonly _id?: any;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  vendeurId: Types.ObjectId;

  // Produit A vendu
  @Prop({ type: Types.ObjectId, ref: 'Product', required: true, index: true })
  productAId: Types.ObjectId;

  /** Quantité de A encore disponible dans l'offre (diminue à chaque achat). */
  @Prop({ required: true, min: 0 })
  quantiteA: number;

  // Détenteur W + site où le produit A est déposé
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  detentaireAId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Site', required: true, index: true })
  depotAId: Types.ObjectId;

  // Produit B de contrepartie demandé
  @Prop({ type: Types.ObjectId, ref: 'Product', required: true, index: true })
  productBId: Types.ObjectId;

  // Quantité de B pour 1 unité de A
  @Prop({ type: Number, required: true, min: 0 })
  tauxEchange: number;

  /**
   * Détenteurs Y acceptés pour le produit B. Toujours renseigné : union des
   * détenteurs listés seuls (n'importe lequel de leurs sites convient) et des
   * détenteurs de `acceptedPaymentLocations`.
   */
  @Prop({ type: [Types.ObjectId], ref: 'User', default: [] })
  acceptedDetenteurBIds: Types.ObjectId[];

  /**
   * Lieux de paiement précis (détenteur + site). Un détenteur présent ici
   * n'est accepté que sur les sites listés.
   */
  @Prop({ type: [PaymentLocationSchema], default: [] })
  acceptedPaymentLocations: PaymentLocation[];

  /**
   * La quantité restante est réservée sur l'actif du vendeur
   * (quantiteEnAttente). Faux pour les offres publiées avant la réservation.
   */
  @Prop({ type: Boolean, default: false })
  isReserved: boolean;

  @Prop({ type: Boolean, default: true, index: true })
  isActive: boolean;

  /** Retrait de l'offre par le vendeur. */
  @Prop({ type: Date, default: null })
  cancelledAt: Date | null;

  /**
   * Publication à plusieurs lignes dont l'offre fait partie : toutes les
   * lignes publiées ensemble partagent cet identifiant. Null pour une offre
   * publiée seule.
   */
  @Prop({ type: Types.ObjectId, default: null, index: true })
  publicationId: Types.ObjectId | null;
}

export const ExchangeOfferSchema = SchemaFactory.createForClass(ExchangeOffer);

ExchangeOfferSchema.index({ productAId: 1, isActive: 1, createdAt: -1 });
ExchangeOfferSchema.index({ vendeurId: 1, isActive: 1, createdAt: -1 });
ExchangeOfferSchema.index({ isActive: 1, tauxEchange: 1 });
