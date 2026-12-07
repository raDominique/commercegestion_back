/**
 * Précision des quantités d'un produit.
 *
 * Chaque produit fixe le nombre de décimales autorisées pour ses quantités
 * (0 pour des unités entières, 2 pour une monnaie, etc.). Les produits créés
 * avant l'existence du champ n'en ont pas : ils gardent la précision maximale
 * de la plateforme, 6 décimales, comme avant.
 */

/** Précision maximale de la plateforme (et valeur par défaut). */
export const MAX_DECIMALES = 6;

/** Nombre de décimales d'un produit, avec repli pour les anciens produits. */
export function decimalesOf(
  product?: { decimales?: number | null } | null,
): number {
  const value = product?.decimales;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    return MAX_DECIMALES;
  }
  return Math.min(Math.max(value, 0), MAX_DECIMALES);
}

/**
 * Indique si `quantite` s'écrit avec au plus `decimales` décimales.
 * Une petite tolérance absorbe les erreurs d'arrondi binaires
 * (0.1 + 0.2, 1.005 * 100, ...).
 */
export function hasValidPrecision(
  quantite: number,
  decimales: number,
): boolean {
  if (!Number.isFinite(quantite)) return false;
  const scaled = quantite * 10 ** decimales;
  const tolerance = 1e-9 * Math.max(1, Math.abs(scaled));
  return Math.abs(scaled - Math.round(scaled)) <= tolerance;
}

/** Arrondit une quantité calculée à la précision du produit (au plus proche). */
export function roundToDecimales(value: number, decimales: number): number {
  const factor = 10 ** decimales;
  return Math.round(value * factor) / factor;
}
