import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

@Schema({ _id: false })
export class CartItem {
  @Prop({ type: Types.ObjectId, ref: 'ShopAvailable', required: true })
  shopItemId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Product', required: true })
  productId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  vendeurId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Site', required: true })
  siteId: Types.ObjectId;

  @Prop({ required: true })
  productName: string;

  @Prop()
  productImage: string;

  @Prop({ required: true, min: 1 })
  quantite: number;

  @Prop({ required: true, min: 0 })
  prixUnitaire: number;

  @Prop({ default: Date.now })
  addedAt: Date;
}

export type CartDocument = Cart & Document;

@Schema({ timestamps: true })
export class Cart {
  @Prop({
    type: Types.ObjectId,
    ref: 'User',
    required: true,
    unique: true,
    index: true,
  })
  userId: Types.ObjectId;

  @Prop({ type: [CartItem], default: [] })
  items: CartItem[];
}

export const CartSchema = SchemaFactory.createForClass(Cart);

/**
 * Statut d'une commande, déduit de ses transactions VENTE :
 * - PENDING : au moins une transaction attend encore le vendeur ;
 * - APPROVED : toutes approuvées ;
 * - PARTIALLY_APPROVED : certaines approuvées, les autres rejetées ou annulées ;
 * - REJECTED : aucune approuvée, au moins une rejetée ;
 * - CANCELLED : toutes annulées par l'acheteur.
 */
export enum OrderStatus {
  PENDING = 'PENDING',
  APPROVED = 'APPROVED',
  PARTIALLY_APPROVED = 'PARTIALLY_APPROVED',
  REJECTED = 'REJECTED',
  CANCELLED = 'CANCELLED',
}

/** Article de commande : l'article du panier et la transaction VENTE créée. */
@Schema({ _id: false })
export class OrderItem extends CartItem {
  @Prop({ type: Types.ObjectId, ref: 'Transaction', default: null })
  transactionId: Types.ObjectId | null;

  /** Dernier statut connu de la transaction (mis à jour à la lecture). */
  @Prop({ type: String, default: null })
  transactionStatus: string | null;
}

export const OrderItemSchema = SchemaFactory.createForClass(OrderItem);

export type OrderDocument = Order & Document;

@Schema({ timestamps: true })
export class Order {
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  userId: Types.ObjectId;

  @Prop({ type: [OrderItemSchema], default: [] })
  items: OrderItem[];

  @Prop({ required: true, min: 0 })
  total: number;

  @Prop({
    type: String,
    enum: Object.values(OrderStatus),
    default: OrderStatus.PENDING,
  })
  status: OrderStatus;

  @Prop({ type: [Types.ObjectId], ref: 'Transaction', default: [] })
  transactionIds: Types.ObjectId[];

  /** Annulation demandée par l'acheteur (PATCH orders/:id/cancel). */
  @Prop({ type: Date, default: null })
  cancelledAt: Date | null;
}

export const OrderSchema = SchemaFactory.createForClass(Order);
