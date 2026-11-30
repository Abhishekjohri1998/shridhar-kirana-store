import { lineAmount, rateForTotal, roundedLineAmount } from './money';

/*
 * A price that tells the quantity (build 97).
 *
 * The customer asks for "Wheel soap, 110 rupees' worth" as often as for eleven of them. With the rate
 * known and the quantity left alone, the price typed says how many that is: 110 at 10 is 11 pc. If
 * the shopkeeper then gives another quantity for the same money, the money stays and the rate moves:
 * 12 pc for 110 is 9.17 each.
 */

/** What is known of a line's rate: one rate, or the unit's own price with its quantity ranges. */
export type KnownRate = {
  /** The rate for one of the unit. */
  rate: number;
  /** The unit's price before ranges, when it has any. */
  basePrice?: number;
  slabs?: { minQty: number; rate: number }[];
};

export type PriceQty = {
  qty: number;
  /** What to store so quantity x rate comes to the price typed. */
  rate: number;
  /** The shop's own rate the quantity was worked out at, for the line under the box. */
  at: number;
  /** Money left over when only whole ones can be given: 115 at 10 is 11 pc and 5 over. */
  over: number;
};

/** Units sold by weight, measure or length: part of one can be given. Anything else goes whole. */
const PART_UNITS = new Set([
  'kg', 'kgs', 'kilo', 'l', 'lt', 'ltr', 'ltrs', 'litre', 'liter', 'm', 'mtr', 'meter', 'metre', 'feet', 'ft',
  'quintal', 'qtl', 'ton',
]);
/** The small ones of those: no part of a gram is weighed at the counter. */
const SMALL_UNITS = new Set(['g', 'gm', 'gms', 'gram', 'grams', 'ml']);

const unitWord = (unit: string | undefined) => (unit ?? '').trim().toLowerCase().replace(/\.$/, '');

function roundQty(raw: number, unit: string | undefined): number {
  const u = unitWord(unit);
  if (PART_UNITS.has(u)) return Math.round(raw * 1000) / 1000;
  if (SMALL_UNITS.has(u)) return Math.round(raw);
  return Math.floor(raw + 1e-9);
}

/**
 * How much of `unit` comes for `total`, at the rate known. Ranges count: with 12 and over at 9, a
 * price of 108 is 12 pc, not 10. Null when not even one comes (5 rupees of a 10-rupee soap), or no
 * rate is known: the price is then simply the price of what is already on the line.
 * `step` is the shop's rounding, so a rate that already comes to the price is left untouched.
 */
export function qtyForPrice(total: number, known: KnownRate, unit: string | undefined, step = 0): PriceQty | null {
  if (!(total > 0)) return null;
  const slabs = (Array.isArray(known.slabs) ? known.slabs : []).filter((s) => s && s.rate > 0 && s.minQty > 0);
  const first = slabs.length && typeof known.basePrice === 'number' ? known.basePrice : known.rate;
  const tiers = [{ minQty: 0, rate: first }, ...slabs].filter((t) => t.rate > 0);
  let best: { qty: number; at: number; minQty: number } | null = null;
  for (const t of tiers) {
    const qty = roundQty(total / t.rate, unit);
    if (!(qty > 0) || qty < t.minQty) continue;
    // The most that can be given; for the same quantity, the range that quantity is really in.
    if (!best || qty > best.qty || (qty === best.qty && t.minQty > best.minQty)) best = { qty, at: t.rate, minQty: t.minQty };
  }
  if (!best) return null;
  const { qty, at } = best;
  const exact = roundedLineAmount(qty, at, step) === roundedLineAmount(1, total, step);
  const u = unitWord(unit);
  const whole = !PART_UNITS.has(u) && !SMALL_UNITS.has(u);
  return {
    qty,
    at,
    rate: exact ? at : rateForTotal(total, qty),
    over: whole && !exact ? Math.max(0, Math.round((total - lineAmount(qty, at)) * 100) / 100) : 0,
  };
}

/** A line's price memory: what the shopkeeper has typed on it since it was filled. */
export type PriceMemory = {
  /** The rate typed in the rate box (or the one this item last went at): beats the unit's own. */
  rate?: number;
  /** The rate the line had before a price was typed, when its unit is not known. */
  before?: number;
  /** The price last typed. */
  total?: number;
  /** The quantity on the line was worked out from a price. */
  auto?: boolean;
  /** The shopkeeper has set the quantity. */
  qtyByHand?: boolean;
};

/** Whether a price may set this line's quantity: nobody has touched it, and it still reads 1. */
export function qtyUntouched(mem: PriceMemory | undefined, qty: number): boolean {
  return !mem?.qtyByHand && (qty === 1 || !(qty > 0) || mem?.auto === true);
}
