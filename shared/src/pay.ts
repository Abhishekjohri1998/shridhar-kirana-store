import { evaluateAmount } from './calc';
import { MAX_PAID, parseDecimal } from './fields';
import { round2 } from './money';

/**
 * Cash and digital (build 121). `paid` on a bill and `amount` on a payment stay what they always
 * were, the money taken in all, so every balance is worked out as before. `digital` beside it is
 * the part that came by UPI or card, and the rest is cash. A record made before build 121 has no
 * `digital` at all: nobody was asked, so nothing is said about it on screen or paper.
 */
export function paySplit(taken: number, digital: number | null | undefined): { cash: number; digital: number } | null {
  if (digital == null || !Number.isFinite(digital)) return null;
  const d = digitalPart(taken, digital);
  return { cash: round2(taken - d), digital: d };
}

/** The digital part as it is saved: never below zero, never more than was taken. */
export function digitalPart(taken: number, digital: number): number {
  return round2(Math.min(Math.max(digital, 0), Math.max(taken, 0)));
}

/** "Everything digital" for a walk-in bill: it stays everything when more is added to the bill. */
export const ALL_DIGITAL = 'all';

/** What the payment boxes of a bill come to. */
export interface PayState {
  /** False when what was typed is not an amount; the figures are then those of a blank box. */
  ok: boolean;
  paid: number;
  cash: number;
  digital: number;
  /** Still owed after this: below zero is money ahead. Always 0 on a walk-in bill. */
  left: number;
}

/**
 * The bill's payment as it stands. `due` is all that is asked: for a customer the old balance and
 * today's lines, for a walk-in the lines alone. A customer's blank box is nothing paid; a walk-in
 * pays in full, and only how is asked.
 */
export function readPay(boxes: { paidInput: string; digitalInput?: string }, due: number, customer: boolean): PayState {
  const typedDigital = boxes.digitalInput ?? '';
  if (!customer) {
    const paid = Math.max(0, round2(due));
    const d = typedDigital === ALL_DIGITAL ? paid : amountOf(typedDigital);
    const digital = digitalPart(paid, d ?? 0);
    return { ok: d != null, paid, cash: round2(paid - digital), digital, left: 0 };
  }
  const p = amountOf(boxes.paidInput);
  const paid = p ?? 0;
  const d = typedDigital === ALL_DIGITAL ? paid : amountOf(typedDigital);
  const digital = digitalPart(paid, d ?? 0);
  return { ok: p != null && d != null, paid, cash: round2(paid - digital), digital, left: round2(due - paid) };
}

/** An amount box: blank is 0, "100+50" is 150, anything else that is not an amount is null. */
export function amountOf(raw: string): number | null {
  if (raw.trim() === '') return 0;
  // Cash is counted out in notes, so it is natural to type it as one: 100+50+20.
  const n = parseDecimal(raw) ?? evaluateAmount(raw);
  return n == null || !Number.isFinite(n) || n < 0 || n > MAX_PAID ? null : round2(n);
}

export type PayBox = 'cash' | 'digital' | 'left';

/**
 * One of the three boxes typed in: the other two follow. Cash and Digital add up to what was paid
 * and Remaining is what is left. Typing Remaining says how much was paid, and that money is cash
 * (the shop's asking): what was already put down as digital stays, up to what was paid. Null when
 * it cannot be: not an amount, or more left than was asked for.
 *
 * `boxes` is what they held when this box was first typed in, not after each key: "500" passes
 * through "5" and "50", and each of those would otherwise leave its mark on the other box.
 */
export function typePay(
  box: PayBox, raw: string, boxes: { paidInput: string; digitalInput?: string }, due: number, customer: boolean,
): { paidInput: string; digitalInput: string } | null {
  const now = readPay(boxes, due, customer);
  if (!customer) {
    const n = amountOf(raw);
    if (n == null || n > now.paid || box === 'left') return null;
    return { paidInput: '', digitalInput: str(box === 'digital' ? n : round2(now.paid - n)) };
  }
  if (box === 'left') {
    // A customer may be left ahead: "-50" is 50 more than was asked.
    const m = /^\s*-\s*(.+)$/.exec(raw);
    const n = amountOf(m ? m[1]! : raw);
    if (raw.trim() === '' || n == null) return null;
    const paid = round2(due - (m ? -n : n));
    if (paid < 0 || paid > MAX_PAID) return null;
    return { paidInput: String(paid), digitalInput: str(digitalPart(paid, now.digital)) };
  }
  const n = amountOf(raw);
  if (n == null) return null;
  const digital = box === 'digital' ? n : now.digital;
  // Digital typed over a bill already put down as paid in cash takes the cash's place: 1209 in cash
  // and then 500 digital is 709 and 500, not 500 too much. Cash typed never touches the digital.
  const cash = box === 'cash' ? n
    : now.cash + n > due && now.cash + now.digital <= Math.max(due, 0) ? Math.max(0, round2(due - n)) : now.cash;
  return { paidInput: str(round2(cash + digital)), digitalInput: str(digital) };
}

/** "Full" beside a box: all that is asked, paid this one way. */
export function payInFull(box: 'cash' | 'digital', due: number, customer: boolean): { paidInput: string; digitalInput: string } {
  const all = Math.max(0, round2(due));
  if (!customer) return { paidInput: '', digitalInput: box === 'digital' ? ALL_DIGITAL : '' };
  return { paidInput: str(all), digitalInput: box === 'digital' ? str(all) : '' };
}

/**
 * The boxes once the old balance is taken off the bill (build 122): what was paid in full is paid in
 * full still, for the smaller amount. An amount counted out and typed is left as it was typed.
 */
export function payWithoutOld(
  boxes: { paidInput: string; digitalInput?: string }, before: number, after: number,
): { paidInput: string; digitalInput: string } {
  const now = readPay(boxes, before, true);
  if (!now.ok || now.paid === 0 || now.left !== 0) return { paidInput: boxes.paidInput, digitalInput: boxes.digitalInput ?? '' };
  const paid = Math.max(0, round2(after));
  return { paidInput: str(paid), digitalInput: str(digitalPart(paid, now.digital)) };
}

/** How money came, in words: "Cash", "Digital", "Cash 200 + Digital 300"; '' when nobody said. */
export function howSaid(
  taken: number, digital: number | null | undefined, words: { cash: string; digital: string }, say: (n: number) => string,
): string {
  const s = paySplit(taken, digital);
  if (!s || !(taken > 0)) return '';
  if (s.digital === 0) return words.cash;
  if (s.cash === 0) return words.digital;
  return words.cash + ' ' + say(s.cash) + ' + ' + words.digital + ' ' + say(s.digital);
}

const str = (n: number): string => (n === 0 ? '' : String(n));

/**
 * The money that came in over these bills and payments, cash apart from digital, for the day's
 * figures. What nobody was asked about counts as cash; a balance written in by hand is no money.
 */
export function moneyIn(
  bills: { paid: number; digital?: number | null }[],
  payments: { amount: number; digital?: number | null; kind?: string }[],
): { cash: number; digital: number } {
  let cash = 0;
  let digital = 0;
  const add = (taken: number, part: number | null | undefined) => {
    const s = paySplit(taken, part) ?? { cash: taken, digital: 0 };
    cash += s.cash;
    digital += s.digital;
  };
  for (const b of bills) add(b.paid, b.digital);
  for (const p of payments) if (p.kind !== 'oldBalance') add(p.amount, p.digital);
  return { cash: round2(cash), digital: round2(digital) };
}
