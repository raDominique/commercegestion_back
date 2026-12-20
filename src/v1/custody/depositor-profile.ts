import { UserType } from '../users/users.schema';
import { SharingLevel } from './custody-relationship.schema';

export enum ProfileType {
  INDIVIDUAL = 'INDIVIDUAL',
  LEGAL_ENTITY = 'LEGAL_ENTITY',
}

/**
 * Champs du profil visibles par le dépositaire, par niveau de partage
 * (chaque niveau inclut les précédents). Répartition proposée, à valider par
 * le client (question 2 de la spécification).
 */
const FIELDS_BY_LEVEL: Record<SharingLevel, readonly string[]> = {
  [SharingLevel.MINIMAL]: [
    'userId',
    'userNickName',
    'userFirstname',
    'userName',
    'userImage',
    'raisonSocial',
  ],
  [SharingLevel.EXTENDED]: [
    'userEmail',
    'userPhone',
    'userAddress',
    'type',
    'logo',
  ],
  [SharingLevel.FULL]: [
    'userDateOfBirth',
    'documentType',
    'identityCardNumber',
    'identityDocument',
    'nif',
    'rcs',
    'managerName',
    'managerEmail',
    'carteStat',
    'carteFiscal',
  ],
};

const LEVEL_ORDER = [
  SharingLevel.MINIMAL,
  SharingLevel.EXTENDED,
  SharingLevel.FULL,
];

export function profileTypeOf(userType: string | undefined): ProfileType {
  return userType === (UserType.PARTICULIER as string) || !userType
    ? ProfileType.INDIVIDUAL
    : ProfileType.LEGAL_ENTITY;
}

/** Champs autorisés pour un niveau de partage. */
export function fieldsFor(level: SharingLevel): string[] {
  const upTo = LEVEL_ORDER.indexOf(level);
  return LEVEL_ORDER.slice(0, upTo + 1).flatMap((l) => [...FIELDS_BY_LEVEL[l]]);
}

/**
 * Projection du profil du déposant, filtrée côté serveur selon le niveau de
 * partage consenti (RG-REL-05). Les parrains ne sont jamais divulgués tant
 * que leur propre autorisation n'existe pas dans le modèle (RG-REL-08).
 */
export function projectDepositorProfile(
  user: Record<string, unknown>,
  level: SharingLevel,
): Record<string, unknown> {
  const profile: Record<string, unknown> = {
    _id: user._id,
    profileType: profileTypeOf(user.userType as string | undefined),
    sharingLevel: level,
  };
  for (const field of fieldsFor(level)) {
    if (user[field] !== undefined && user[field] !== null) {
      profile[field] = user[field];
    }
  }
  return profile;
}
