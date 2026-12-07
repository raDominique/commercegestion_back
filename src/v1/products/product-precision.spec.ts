import {
  decimalesOf,
  hasValidPrecision,
  MAX_DECIMALES,
  roundToDecimales,
} from './product-precision';

describe('Précision des quantités produit', () => {
  it('garde 6 décimales pour un produit sans champ decimales', () => {
    expect(decimalesOf({})).toBe(MAX_DECIMALES);
    expect(decimalesOf(null)).toBe(MAX_DECIMALES);
    expect(decimalesOf({ decimales: null })).toBe(MAX_DECIMALES);
    expect(decimalesOf({ decimales: 0 })).toBe(0);
    expect(decimalesOf({ decimales: 2 })).toBe(2);
  });

  it('accepte les quantités dans la précision, y compris avec erreurs binaires', () => {
    expect(hasValidPrecision(10, 0)).toBe(true);
    expect(hasValidPrecision(12.5, 1)).toBe(true);
    expect(hasValidPrecision(0.1 + 0.2, 1)).toBe(true);
    expect(hasValidPrecision(1.005, 3)).toBe(true);
    expect(hasValidPrecision(123456789.12, 2)).toBe(true);
  });

  it('refuse les quantités trop précises ou non finies', () => {
    expect(hasValidPrecision(10.5, 0)).toBe(false);
    expect(hasValidPrecision(1.234, 2)).toBe(false);
    expect(hasValidPrecision(0.0000001, 6)).toBe(false);
    expect(hasValidPrecision(Number.NaN, 2)).toBe(false);
    expect(hasValidPrecision(Number.POSITIVE_INFINITY, 2)).toBe(false);
  });

  it('arrondit au plus proche selon la précision', () => {
    expect(roundToDecimales(7.5, 0)).toBe(8);
    expect(roundToDecimales(7.4999, 0)).toBe(7);
    expect(roundToDecimales(1.23456, 2)).toBe(1.23);
    expect(roundToDecimales(2 / 3, 6)).toBe(0.666667);
  });
});
