import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type AuditLogDocument = AuditLog & Document;

export enum AuditAction {
  CREATE = 'CREATE',
  UPDATE = 'UPDATE',
  DELETE = 'DELETE',
  LOGIN = 'LOGIN',
  LOGOUT = 'LOGOUT',
  REFRESH_TOKEN = 'REFRESH_TOKEN',
  VERIFY_EMAIL = 'VERIFY_EMAIL',
  ACTIVATE_ACCOUNT = 'ACTIVATE_ACCOUNT',
  CHANGE_ROLE = 'CHANGE_ROLE',
  PASSWORD_RESET = 'PASSWORD_RESET',
  PASSWORD_CHANGED = 'PASSWORD_CHANGED',
  TWO_FA_CHOSEN_METHOD = '2FA_CHOSEN_METHOD',
  TWO_FA_EMAIL_CODE_SENT = '2FA_EMAIL_CODE_SENT',
  TWO_FA_FAILED = '2FA_FAILED',
  TWO_FA_FORCED_SETUP = '2FA_FORCED_SETUP',
  LOGIN_REMEMBER_ME = 'LOGIN_REMEMBER_ME',
  /** Un dépositaire consulte le profil d'un déposant (relation de garde). */
  VIEW_DEPOSITOR_PROFILE = 'VIEW_DEPOSITOR_PROFILE',
  /** Changement de statut d'une relation de garde ou d'un mandat. */
  STATUS_CHANGE = 'STATUS_CHANGE',
}

export enum EntityType {
  USER = 'USER',
  SITE = 'SITE',
  PRODUCT = 'PRODUCT',
  CPC = 'CPC',
  CUSTODY_RELATIONSHIP = 'CUSTODY_RELATIONSHIP',
  MANDATE = 'MANDATE',
  DEFAULT_PRICE = 'DEFAULT_PRICE',
}

@Schema({ timestamps: { createdAt: 'timestamp', updatedAt: false } })
export class AuditLog {
  @Prop({ required: true, enum: AuditAction })
  action: AuditAction;

  @Prop({ required: true, enum: EntityType })
  entityType: EntityType;

  @Prop({ type: Types.ObjectId })
  entityId: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: false })
  userId: Types.ObjectId | null;

  @Prop({ type: Object })
  previousState?: Record<string, any>;

  @Prop({ type: Object })
  newState?: Record<string, any>;

  @Prop()
  ipAddress: string;

  @Prop()
  userAgent: string;
}

export const AuditLogSchema = SchemaFactory.createForClass(AuditLog);
