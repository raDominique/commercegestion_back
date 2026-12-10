import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type TransactionDocument = Transaction & Document;

export enum TransactionType {
  DEPOT = 'DÉPÔT',
  RETRAIT = 'RETRAIT',
  INITIALISATION = 'INITIALISATION',
  VENTE = 'VENTE',
  VIREMENT_DROIT = 'VIREMENT_DROIT',
  ECHANGE = 'ECHANGE',
  /** Échange privé de droits entre deux membres, validé par la contrepartie. */
  ECHANGE_PRIVE = 'ECHANGE_PRIVE',
}

export enum TransactionStatus {
  PENDING = 'PENDING', // En attente de validation
  APPROVED = 'APPROVED', // Approuvée
  REJECTED = 'REJECTED', // Rejetée
  CANCELLED = 'CANCELLED', // Annulée par l'initiateur avant validation
  AWAITING_CONFIRMATION = 'AWAITING_CONFIRMATION', // Retrait validé par le détenteur, réception à confirmer par le retrayant
}

/** Statuts qui ne déplacent rien : la transaction est close sans effet. */
export const CLOSED_WITHOUT_EFFECT_STATUSES: readonly TransactionStatus[] = [
  TransactionStatus.REJECTED,
  TransactionStatus.CANCELLED,
];

export enum MovementType {
  ACTIF = 'ACTIF', // Mouvement d'actif
  PASSIF = 'PASSIF', // Mouvement de passif
}

/**
 * Représente un mouvement dans le grand livre des transactions.
 * Chaque transaction peut créer plusieurs mouvements (actifs et passifs).
 */
@Schema({ timestamps: true })
export class Transaction {
  readonly _id?: any;

  // Identifiants de base
  @Prop({ required: true, unique: true, index: true })
  transactionNumber: string; // YYYY-MM-DD-HH-MM-SS-XXXX

  @Prop({
    type: String,
    enum: Object.values(TransactionType),
    required: true,
    index: true,
  })
  type: TransactionType; // DÉPÔT, RETOUR, INITIALISATION, VENTE

  @Prop({
    type: String,
    enum: Object.values(TransactionStatus),
    default: TransactionStatus.PENDING,
    index: true,
  })
  status: TransactionStatus; // PENDING, APPROVED, REJECTED

  // Acteurs
  @Prop({ type: Types.ObjectId, ref: 'User', required: true, index: true })
  initiatorId: Types.ObjectId; // Qui a initié la transaction (Déposant ou Recevant)

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  recipientId: Types.ObjectId; // Destinataire (Recevant dans un dépôt)

  // Détails du mouvement
  @Prop({ type: Types.ObjectId, ref: 'Product', required: true, index: true })
  productId: Types.ObjectId; // Le produit concerné

  @Prop({ type: Types.ObjectId, ref: 'Site', required: true, index: true })
  siteOrigineId: Types.ObjectId; // Site d'origine (où on prend)

  @Prop({ type: Types.ObjectId, ref: 'Site', default: null })
  siteDestinationId: Types.ObjectId; // Site de destination (où on met)

  @Prop({ required: true, min: 0 })
  quantite: number; // Quantité transférée

  @Prop({ type: Number, default: null })
  prixUnitaire: number; // Prix unitaire au moment de la transaction

  @Prop({ type: Types.ObjectId, ref: 'Product', default: null })
  contrepartieId: Types.ObjectId; // Produit reçu en échange (null = vente monétaire)

  @Prop({ type: Number, default: null })
  rapportEchange: number; // Rapport d'échange (quantité de contrepartie par unité du produit)

  // Pour les dépôts: qui détient et qui possède
  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  detentaire: Types.ObjectId; // Qui garde physiquement l'actif (hangar ou utilisateur)

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  ayant_droit: Types.ObjectId; // Qui possède légalement l'actif

  /**
   * RETRAIT uniquement : la quantité a-t-elle été provisionnée au site de
   * destination dès la création ?
   * - absent (retraits créés avant la correction) : oui, ancienne logique ;
   * - false : non, le site de destination n'est alimenté qu'à l'approbation.
   * Pas de valeur par défaut : l'absence identifie les anciens retraits.
   */
  @Prop({ type: Boolean })
  destinationProvisioned?: boolean;

  // Validation et dates
  @Prop({ type: Date, default: null })
  approvedAt: Date; // Date d'approbation

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  approuveurId: Types.ObjectId; // Qui a approuvé/rejeté

  @Prop({ type: String, default: null })
  motifRejet: string; // Raison du rejet (si rejetée)

  @Prop({ type: String, default: null })
  observations: string; // Observations ou notes sur la transaction

  // Annulation par l'initiateur (statut CANCELLED)
  @Prop({ type: Date, default: null })
  cancelledAt: Date;

  @Prop({ type: String, default: null })
  motifAnnulation: string;

  // Confirmation de réception d'un retrait (AWAITING_CONFIRMATION -> APPROVED)
  @Prop({ type: Date, default: null })
  confirmedAt: Date;

  @Prop({ type: Types.ObjectId, ref: 'User', default: null })
  confirmedBy: Types.ObjectId;

  // SOLUTION 1: Lien vers StockMovement créé à l'approbation
  @Prop({
    type: Types.ObjectId,
    ref: 'StockMovement',
    default: null,
    index: true,
  })
  linkedStockMovementId: Types.ObjectId; // Référence au StockMovement créé lors de l'approbation

  // Métadonnées
  @Prop({ type: Object, default: {} })
  metadata: Record<string, any>; // Données additionnelles (notes, pièces jointes, etc.)

  @Prop({ default: true, index: true })
  isActive: boolean; // Marque si la transaction est active/valide
}

export const TransactionSchema = SchemaFactory.createForClass(Transaction);

// Indexes composés pour les recherches efficaces
TransactionSchema.index({ transactionNumber: 1, status: 1 });
TransactionSchema.index({ initiatorId: 1, type: 1 });
TransactionSchema.index({ recipientId: 1, type: 1 });
TransactionSchema.index({ createdAt: -1, status: 1 });
