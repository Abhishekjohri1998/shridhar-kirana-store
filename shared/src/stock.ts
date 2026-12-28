import type { StockItem, StockUnit } from './types';

/**
 * The unit a picked stock item fills the line with: the one stock marks as its selling unit,
 * else its first unit. Stock decides which unit that is; billing only follows it.
 */
export function sellUnitOf(item: Pick<StockItem, 'units' | 'sellUnit'>): StockUnit | undefined {
  const units = Array.isArray(item.units) ? item.units : [];
  return (item.sellUnit && units.find((u) => u.code === item.sellUnit)) || units[0];
}

/**
 * The unit a pick from a search fills the line with: the unit of the alias the search matched
 * through ("HG box" -> box), else the selling unit.
 */
export function pickUnitOf(item: Pick<StockItem, 'units' | 'sellUnit' | 'matchedUnit'>): StockUnit | undefined {
  const units = Array.isArray(item.units) ? item.units : [];
  return (item.matchedUnit && units.find((u) => u.code === item.matchedUnit)) || sellUnitOf(item);
}

/**
 * The unit a typed line carries when stock does not know the item: "numbers", the shop's own
 * word for a count of anything. Shown on every typed row that has not been matched to stock.
 */
export const FALLBACK_UNIT = 'NOS';

/**
 * The unit a line prints its quantity with: its own (stock's, or one picked from the menu), else
 * NOS when it counts more than one. A typed line with Qty 20 and a rate used to print just its name
 * and the total -- "Rice Flakes 2kg 2200" -- with nothing saying it was twenty. One of one, with no
 * unit, prints as it always did: the name and its price.
 */
export function printedUnit(line: { unit?: string; qty: number }): string {
  return unitText(line.unit) || (line.qty !== 1 ? FALLBACK_UNIT : '');
}

/** Weights and volumes in small letters: kg, g, gm, ml, 500g (build 117). */
const METRIC_UNIT = /^\d*(?:\.\d+)?\s*(?:kg|kgs|g|gm|gms|grm|gram|grams|mg|ml)$/;
const LITRE_UNIT = /^(\d*(?:\.\d+)?\s*)(l|ltr|ltrs|litre|liter)$/;

/**
 * One spelling for a unit whichever item it came from (build 117, the shop's asking: "1 Kg" on
 * one line of the bill and "1 kg" on the next, because two items spelt it differently in stock).
 * Weights in small letters (kg, gm, 500g), litres with a capital L, NOS as it is, the rest with a
 * capital first letter (Pkt, Box, Bag). Only how it shows and prints: the line keeps stock's code.
 */
export function unitText(code: string | undefined): string {
  const c = (code ?? '').trim();
  if (!c) return '';
  const k = c.toLowerCase();
  if (k === FALLBACK_UNIT.toLowerCase()) return FALLBACK_UNIT;
  if (METRIC_UNIT.test(k)) return k;
  const litre = LITRE_UNIT.exec(k);
  if (litre) return litre[1] + 'L' + litre[2]!.slice(1);
  return c.charAt(0).toUpperCase() + c.slice(1).toLowerCase();
}

/**
 * Which of stock's suggestions Enter takes: an exact name (in either language), else the first
 * name that starts with what was typed, else the first suggestion. Stock already ordered the
 * list; this only lifts the obvious one to the top. Undefined when there is nothing to take.
 */
export function bestMatch<T extends Pick<StockItem, 'nameEn' | 'nameKn'>>(items: T[], typed: string): T | undefined {
  const list = Array.isArray(items) ? items : [];
  const q = typed.trim().toLowerCase();
  if (!q) return list[0];
  const names = (x: T) => [x.nameEn, x.nameKn].map((n) => (n ?? '').trim().toLowerCase());
  return list.find((x) => names(x).includes(q))
    ?? list.find((x) => names(x).some((n) => n.startsWith(q)))
    ?? list[0];
}

/**
 * The rate a picked line starts at for `qty` of `unit`, before stock's quote comes back: the
 * slab with the highest start the quantity has reached, else the unit's own price. The same
 * rule as stock's priceFor; stock's quote (asked for straight after every pick) still has the
 * last word. Without slabs from stock this is simply `unit.price`.
 */
export function pickRate(unit: Pick<StockUnit, 'price' | 'basePrice' | 'slabs'>, qty = 1): number {
  const q = qty > 0 ? qty : 1;
  let best: { minQty: number; rate: number } | undefined;
  for (const s of Array.isArray(unit.slabs) ? unit.slabs : []) {
    if (!s || !(typeof s.rate === 'number') || !(s.rate >= 0)) continue;
    if (q >= s.minQty && (!best || s.minQty > best.minQty)) best = s;
  }
  if (best) return best.rate;
  return typeof unit.basePrice === 'number' && unit.slabs?.length ? unit.basePrice : unit.price;
}

/**
 * Whether the price an item last went at may fill a line, once the billing server answers
 * (build 67). Only for a line stock does not know (NOS or an unmatched name): a stock-matched
 * line is priced by stock's quote for its quantity and unit -- the range price wins, so 1 pc of
 * an item once sold 12 at a time at 9.17 is 10 again. Never over the shopkeeper's own price, and
 * never when anything has priced the line since it was asked (`askedSeq` against `nowSeq`), so a
 * late answer cannot replace a quote.
 */
export function lastPriceApplies(
  line: { stockItemId?: string | null; unit?: string } | undefined,
  asked: { unit: string; seq: number },
  nowSeq: number,
  handTyped: boolean,
): boolean {
  if (!line || handTyped) return false;
  if (line.stockItemId) return false;
  if (line.unit !== asked.unit) return false;
  return asked.seq === nowSeq;
}

/** The label of the unit the search matched through ("HG box" -> "Box"), for the suggestion row. */
export function matchedLabel(item: Pick<StockItem, 'units' | 'matchedUnit'>, lang: string): string {
  if (!item.matchedUnit) return '';
  const u = (Array.isArray(item.units) ? item.units : []).find((x) => x.code === item.matchedUnit);
  if (!u) return '';
  return (lang === 'kn' && u.labelKn) || u.label || u.code;
}

/** Short unit words a shopkeeper types after a quantity: "2 kg sugar", "3 pkt parle". */
const TYPED_UNITS = new Set([
  'kg', 'kgs', 'g', 'gm', 'gms', 'gram', 'grams', 'l', 'lt', 'ltr', 'ltrs', 'litre', 'ml',
  'pc', 'pcs', 'pkt', 'pkts', 'pack', 'nos', 'no', 'dz', 'doz', 'dozen', 'bag', 'bags', 'box',
  'bottle', 'btl', 'tin', 'bundle', 'roll', 'x',
]);

/**
 * What to ask stock for when a line's item box is typed in, and the quantity typed in front of
 * the name. The box says "Quantity and item", and stock's search knows names, not "2 sugar" --
 * which found nothing at all, so no suggestions came up. A leading number (and a unit word after
 * it) is split off: "2 sugar", "2kg sugar", "1.5 kg toor dal" ask for "sugar" / "toor dal" with
 * the quantity kept for the pick. A name that is all number, or nothing after the number, is
 * asked for as typed.
 */
export function stockQueryOf(typed: string): { q: string; qty?: number } {
  const text = typed.replace(/\s+/g, ' ').trim();
  const m = /^(\d+(?:[.,]\d+)?|\d+\/\d+)\s*([a-zA-Z]+)?\.?\s+(.+)$/.exec(text)
    ?? /^(\d+(?:[.,]\d+)?)([a-zA-Z]+)\s+(.+)$/.exec(text);
  if (!m) return { q: text };
  const [, num, unit, rest] = m;
  // "5 star": a number and a word that is not a unit is part of the name, not a quantity.
  if (unit && !TYPED_UNITS.has(unit.toLowerCase())) {
    return /^\d+(?:[.,]\d+)?\s+\S/.test(text) && !/^\d/.test(rest!)
      ? { q: unit + ' ' + rest, qty: qtyOf(num!) }
      : { q: text };
  }
  const qty = qtyOf(num!);
  return rest!.trim() ? { q: rest!.trim(), ...(qty ? { qty } : {}) } : { q: text };
}

function qtyOf(num: string): number | undefined {
  if (num.includes('/')) {
    const [a, b] = num.split('/').map(Number);
    return a! > 0 && b! > 0 ? a! / b! : undefined;
  }
  const n = Number(num.replace(',', '.'));
  return n > 0 && n < 100000 ? n : undefined;
}

/** A suggestion's category as stock named it, tidied; '' when it has none. */
export function categoryOf(item: { category?: unknown }): string {
  return typeof item.category === 'string' ? item.category.replace(/\s+/g, ' ').trim() : '';
}

/**
 * The suggestions grouped by category (build 110). Stock sends them best name match first, then what
 * sells most, then the items of a matching group; each category goes where its best-ranked item
 * was, its items keep stock's order, and items with no category come last. A new array, unless no
 * item has a category: then the list as it came. Categories are told apart ignoring case.
 */
export function groupByCategory<T extends { category?: unknown }>(items: readonly T[]): T[] {
  if (!items.some((x) => categoryOf(x))) return items as T[];
  const groups = new Map<string, T[]>();
  const none: T[] = [];
  for (const item of items) {
    const key = categoryOf(item).toLocaleLowerCase();
    if (!key) { none.push(item); continue; }
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return [...[...groups.values()].flat(), ...none];
}

/**
 * The header shown above each suggestion, for a list already grouped: the category's name above
 * the first item of each category, '' above the first item with none (the "Other" group, named by
 * the caller in its language), null elsewhere. All null when no item has a category, so a list
 * without them shows no headers at all.
 */
export function categoryHeads(items: readonly { category?: unknown }[]): (string | null)[] {
  if (!items.some((x) => categoryOf(x))) return items.map(() => null);
  return items.map((item, i) => {
    const name = categoryOf(item);
    if (i > 0 && categoryOf(items[i - 1]!).toLocaleLowerCase() === name.toLocaleLowerCase()) return null;
    return name;
  });
}

/** A unit code as compared: trimmed, case ignored. */
const unitCodeKey = (code: string | undefined): string => (code ?? '').trim().toLowerCase();

/**
 * The item's units with its selling unit (stock's `sellUnit`) first, the rest in stock's order
 * (build 117). Kept per line, so a line's first unit is always the one it is sold in by default.
 */
export function unitsSellFirst<U extends { code: string }>(item: { units?: readonly U[] | null; sellUnit?: string }): U[] {
  const units = Array.isArray(item.units) ? (item.units as U[]) : [];
  const k = unitCodeKey(item.sellUnit);
  const sell = k ? units.find((u) => unitCodeKey(u.code) === k) : undefined;
  return sell && sell !== units[0] ? [sell, ...units.filter((u) => u !== sell)] : units;
}

/**
 * Where a unit stands against the item's default selling unit (build 117, the shop's rule): 0 is
 * the default itself; -1 the next smaller, -2 smaller still; 1 the next bigger, 2 bigger still.
 * Judged by the price of one (a 500g costs less than a kg, a bag more). The default is `sell`
 * when given, else the first unit (lines keep theirs first: unitsSellFirst). Null when the unit
 * is not among them (NOS, units not loaded) or has no price to judge by.
 */
export function unitStep(
  units: readonly { code: string; price: number }[], code: string | undefined, sell?: string,
): -2 | -1 | 0 | 1 | 2 | null {
  const me = units.find((u) => unitCodeKey(u.code) === unitCodeKey(code));
  if (!me) return null;
  const k = unitCodeKey(sell);
  const d = (k ? units.find((u) => unitCodeKey(u.code) === k) : undefined) ?? units[0]!;
  if (me === d || me.price === d.price) return 0;
  if (!(me.price > 0) || !(d.price > 0)) return null;
  if (me.price < d.price) {
    const nearest = Math.max(...units.filter((u) => u.price > 0 && u.price < d.price).map((u) => u.price));
    return me.price === nearest ? -1 : -2;
  }
  const nearest = Math.min(...units.filter((u) => u.price > d.price).map((u) => u.price));
  return me.price === nearest ? 1 : 2;
}

/**
 * The unit colours (build 117): every item's default unit the same golden yellow; smaller units
 * lighter, bigger ones brighter -- so a bag is never taken for a kg, nor 500g for a kg.
 * Keyed by unitStep; `unknown` for NOS and units not loaded yet.
 */
export const UNIT_TONES = {
  '-2': { bg: '#fffaeb', border: '#efdcaa', ink: '#6b5a2a' },
  '-1': { bg: '#fff0c2', border: '#ecc96a', ink: '#5c4500' },
  '0': { bg: '#ffd24d', border: '#e0a800', ink: '#3d2b00' },
  '1': { bg: '#ff8f2e', border: '#e06f0a', ink: '#2e1400' },
  '2': { bg: '#ef4318', border: '#c4300a', ink: '#ffffff' },
  unknown: { bg: '#f1ece2', border: '#d3cabb', ink: '#3d3830' },
} as const;
export function unitTone(
  units: readonly { code: string; price: number }[], code: string | undefined, sell?: string,
): { bg: string; border: string; ink: string } {
  const step = unitStep(units, code, sell);
  return step === null ? UNIT_TONES.unknown : UNIT_TONES[String(step) as '-2' | '-1' | '0' | '1' | '2'];
}

/**
 * The whole bill grouped by category (build 117): each line goes just after the last line before
 * it of the same category, so groups keep the order they first appeared in and lines keep theirs
 * within a group. Lines with no category stay in order among the rest (the blank foot line stays
 * last). The same array when nothing moves. Group by switched on runs this at once, and every pick
 * after it, so a bill made before the switch -- or brought from a quotation or another device --
 * is grouped too, not only the lines picked after.
 *
 * `held` are lines still being filled in (GroupWait, build 122), by id: they stay exactly where they
 * are and the others group around them.
 */
export function groupLinesByCategory<L extends { category?: string; itemId?: string }>(lines: readonly L[], held?: ReadonlySet<string>): L[] {
  const stays = (l: L) => held != null && l.itemId != null && held.has(l.itemId);
  if (lines.some(stays)) {
    const around = [...groupLinesByCategory(lines.filter((l) => !stays(l)))];
    // Lowest place first, so each goes back to the place it had.
    lines.forEach((l, i) => { if (stays(l)) around.splice(i, 0, l); });
    return around.every((l, i) => l === lines[i]) ? (lines as L[]) : around;
  }
  const out: L[] = [];
  const lastAt = new Map<string, number>();
  for (const line of lines) {
    const key = categoryKey(line.category);
    const at = key ? lastAt.get(key) : undefined;
    if (at === undefined) {
      out.push(line);
      if (key) lastAt.set(key, out.length - 1);
      continue;
    }
    out.splice(at + 1, 0, line);
    for (const [k, v] of lastAt) if (v > at) lastAt.set(k, v + 1);
    lastAt.set(key, at + 1);
  }
  return out.every((l, i) => l === lines[i]) ? (lines as L[]) : out;
}

/** A line's category as compared: trimmed, spaces tidied, case ignored; '' when it has none. */
export function categoryKey(category: string | null | undefined): string {
  return typeof category === 'string' ? category.replace(/\s+/g, ' ').trim().toLocaleLowerCase() : '';
}

/**
 * The bill kept grouped by stock category (the shop's asking): Star, Bingo, Bingo md, then Siddu
 * picked from Star's category reads Star, Siddu, Bingo, Bingo md.
 *
 * The line at `index` has just been given its category (`before` is the one it had, if any). When
 * that category is new to the line and some OTHER line already has it, the line moves to just
 * after the last of those; when no other line has it, or the category did not change (a unit
 * changed, the same item picked again), or the line has none, nothing moves. Lines without a
 * category never move and keep their places. A new array only when something moved, else
 * `lines` itself. Categories are told apart ignoring case and spaces at the ends.
 */
export function groupLineByCategory<L extends { category?: string }>(
  lines: readonly L[], index: number, before?: string,
): L[] {
  const line = lines[index];
  const key = line ? categoryKey(line.category) : '';
  if (!line || !key || key === categoryKey(before)) return lines as L[];
  let last = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (i !== index && categoryKey(lines[i]!.category) === key) last = i;
  }
  if (last < 0) return lines as L[];
  // Where it goes, counted once the line itself is out of the list.
  const to = last < index ? last + 1 : last;
  if (to === index) return lines as L[];
  const rest = lines.filter((_, i) => i !== index);
  rest.splice(to, 0, line);
  return rest;
}
