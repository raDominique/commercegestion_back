import { BadRequestException, NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';
import type { UserDocument } from 'src/v1/users/users.schema';
import type { UsersService } from 'src/v1/users/users.service';

/** Membre désigné par son identifiant ou son adresse e-mail. */
export interface MemberRef {
  id?: string;
  email?: string;
}

/**
 * Retrouve un membre confirmé (`userValidated`) à partir de son ID ou de son
 * e-mail. `label` sert aux messages d'erreur (« le dépositaire », « l'agent »).
 */
export async function resolveConfirmedMember(
  usersService: UsersService,
  ref: MemberRef,
  label: string,
): Promise<UserDocument> {
  let user: UserDocument | null = null;
  if (ref.id) {
    if (!Types.ObjectId.isValid(ref.id)) {
      throw new BadRequestException(`Identifiant invalide pour ${label}`);
    }
    user = await usersService.getById(ref.id);
  } else if (ref.email) {
    const found = await usersService.findByEmail(ref.email.trim());
    user = (found.data?.[0] as UserDocument | undefined) ?? null;
  } else {
    throw new BadRequestException(
      `Indiquez l'identifiant ou l'adresse e-mail pour ${label}`,
    );
  }
  if (!user) {
    throw new NotFoundException(`Aucun membre trouvé pour ${label}`);
  }
  if (!user.userValidated) {
    throw new BadRequestException(
      `${capitalize(label)} n'est pas un membre confirmé`,
    );
  }
  return user;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Convertit un identifiant en ObjectId, ou lève une 400. */
export function toObjectId(id: string, label = 'Identifiant'): Types.ObjectId {
  if (!Types.ObjectId.isValid(id)) {
    throw new BadRequestException(`${label} invalide`);
  }
  return new Types.ObjectId(id);
}

/** Identifiant d'une référence Mongoose, peuplée ou non. */
export function refId(ref: unknown): string {
  if (ref && typeof ref === 'object' && '_id' in ref) {
    return String((ref as { _id: Types.ObjectId })._id);
  }
  if (ref instanceof Types.ObjectId) return ref.toHexString();
  return typeof ref === 'string' ? ref : '';
}
