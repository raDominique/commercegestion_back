/**
 * Valeurs initiales du référentiel Fxxx, reprises du prototype (page « Mes
 * agents », 20/12/2026). Elles ne sont insérées que si le code n'existe pas
 * encore : un Admin peut ensuite les modifier en base sans qu'un redémarrage
 * ne les écrase.
 *
 * La table complète code → écran → action reste à obtenir du client
 * (question 13 de la spécification) : les libellés inconnus valent le code.
 */
export interface FormSeed {
  code: string;
  label: string;
  module: string;
  connected: boolean;
  delegable: boolean;
}

/** Parcours affichés comme « raccordés » par le prototype. */
const CONNECTED_CODES = [
  'F062',
  'F008',
  'F009',
  'F010',
  'F011',
  'F012',
  'F013',
  'F014',
  'F015',
  'F024',
  'F025',
  'F016',
  'F017',
  'F018',
  'F020',
  'F031',
  'F032',
  'F033',
  'F034',
  'F035',
  'F036',
  'F037',
  'F038',
  'F039',
  'F041',
  'F042',
  'F047',
  'F063',
  'F064',
  'F068',
  'F069',
  'F070',
  'F046',
  'F061',
  'F072',
  'F074',
  'F054',
  'F055',
  'F056',
  'F057',
  'F065',
  'F066',
  'F071',
  'F026',
  'F027',
  'F028',
  'F029',
  'F030',
  'F019',
  'F021',
  'F022',
  'F023',
  'F040',
  'F043',
  'F044',
  'F045',
  'F067',
  'F073',
];

/** Libellés connus (spécification §2.1). */
const KNOWN: Record<string, { label: string; module: string }> = {
  F008: { label: 'Mon profil (formulaire)', module: 'profil' },
  F062: { label: 'Mon profil (type de profil)', module: 'profil' },
  F016: { label: 'Opération hors plateforme', module: 'operations' },
  F026: { label: 'Demander à devenir déposant', module: 'garde' },
  F027: { label: 'Mes dépositaires', module: 'garde' },
  F028: { label: 'Demandes de relation entrantes', module: 'garde' },
  F029: { label: 'Accepter ou refuser une relation', module: 'garde' },
  F030: { label: 'Mes déposants', module: 'garde' },
  F038: { label: 'Ajouter ou modifier un prix', module: 'prix' },
  F039: { label: 'Mes prix enregistrés', module: 'prix' },
  F047: { label: 'Historique des conventions', module: 'conventions' },
  F075: { label: 'Créer un agent / mandat', module: 'mandats' },
  F076: { label: 'Mes agents', module: 'mandats' },
  F077: { label: 'Mes mandats', module: 'mandats' },
  F078: { label: 'Notifications de mandat', module: 'mandats' },
};

/**
 * Actions sensibles non délégables (RG-MAN-07, à valider par le client) :
 * gestion du profil, consentement de partage, gestion des mandats.
 */
export const NON_DELEGABLE_CODES = new Set([
  'F008',
  'F062',
  'F026',
  'F075',
  'F076',
  'F077',
  'F078',
]);

export const FORM_SEEDS: FormSeed[] = [
  ...new Set([...CONNECTED_CODES, 'F075', 'F076', 'F077', 'F078']),
].map((code) => ({
  code,
  label: KNOWN[code]?.label ?? code,
  module: KNOWN[code]?.module ?? 'non classé',
  connected: true,
  delegable: !NON_DELEGABLE_CODES.has(code),
}));
