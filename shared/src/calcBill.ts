import { evaluateCalc } from './calc';

/*
 * Calculator billing (build 102), the way the shop's old "Sales" app worked: prices typed on a
 * keypad, each + puts one item on the bill, and the total runs as they go. `56+23+2x3+` is three
 * lines: 56, 23, and 2 each for 3 of them.
 */

/** Where this device remembers whether the bill screen shows the keypad. */
export const CALC_BILL_KEY = 'shridhar.calcBill';

/** One item of a calculator bill: its rate and how many. */
export type CalcLine = { rate: number; qty: number };

/**
 * One term between two +: "56" is 56 x 1; "2x3" (or 2*3, 2×3) is 2 each, 3 of them; anything else
 * worked out as a sum ("100-10" is 90, "45÷3" is 15, "200-10%" is 180) is that much, one of it.
 * Null when it is not a price above 0 yet.
 */
/**
 * The item as it stands while the keys are still being pressed (build 104), for its bill line:
 * "56" is 56 one of it, "56×" or "56." still 56 (they wait for the next digit), "56×3" 56 three of them.
 * Null when there is nothing that is a price yet.
 */
export function calcTyping(raw: string): CalcLine | null {
  return calcTerm(String(raw ?? '').replace(/[\s×*xX÷\/%\-−–—.]+$/, ''));
}

export function calcTerm(raw: string): CalcLine | null {
  const t = String(raw ?? '').replace(/\s+/g, '').replace(/[×*X]/g, 'x').replace(/[−–—]/g, '-');
  if (!t) return null;
  const m = /^(\d+(?:\.\d+)?|\.\d+)x(\d+(?:\.\d+)?|\.\d+)$/.exec(t);
  if (m) {
    const rate = Number(m[1]);
    const qty = Number(m[2]);
    return rate > 0 && qty > 0 ? { rate, qty } : null;
  }
  const v = evaluateCalc(t);
  return v != null && v > 0 ? { rate: v, qty: 1 } : null;
}

/** A line back as the term that made it, for C to bring it back to the keypad: "56", "2x3". */
export function calcTermText(line: CalcLine): string {
  // As typed, without padding: 60x0.5, not 60x0.50.
  const n = (v: number) => String(Math.round(v * 10000) / 10000);
  return line.qty === 1 ? n(line.rate) : n(line.rate) + 'x' + n(line.qty);
}

/** What the keypad's top line shows: the items so far and the one being typed, with × and ÷. */
export function calcShown(terms: string[], entry: string): string {
  const all = terms.length ? terms.join('+') + '+' + entry : entry;
  return all.replace(/x/g, '×');
}
