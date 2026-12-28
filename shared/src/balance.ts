/*
 * "Update balance" (build 105): the shop types what a customer owes in all, on a day it picks, and
 * the book records the difference on that day -- added to their balance (an old-balance entry) when
 * it went up, a payment when it went down.
 *
 *   owes 290, set 500 on 1 Dec  ->  "Balance added 210" on 1 Dec
 *   owes 290, set 90 on 1 Dec   ->  "Payment received 200" on 1 Dec
 *
 * The balance on that day is worked back from the balance now, taking off whatever came after it,
 * rather than added up from the first bill: a customer's running figures are the truth, and only
 * the newest entries are needed.
 */

const round2 = (n: number) => Math.round(n * 100) / 100;

interface BillLike { at: string; total: number; paid: number; cancelled?: boolean }
interface PaymentLike { at: string; amount: number; cancelled?: boolean }

/**
 * When the entry for a picked minute is recorded: the end of that minute, so everything else in it
 * counts as before; or now, if the minute is still going on.
 */
export function setBalanceAt(picked: string, now: Date = new Date()): string {
  const start = new Date(picked);
  start.setSeconds(0, 0);
  const end = start.getTime() + 59_999;
  const nowMs = now.getTime();
  return new Date(start.getTime() <= nowMs && end > nowMs ? nowMs : end).toISOString();
}

/**
 * What they owed at `at`: the balance now, less the bills (what they did not pay of each) and plus
 * the payments dated after it. Cancelled ones are left out, as they are from the balance now.
 */
export function balanceAsOf(current: number, bills: BillLike[], payments: PaymentLike[], at: string): number {
  const cut = Date.parse(at);
  let after = 0;
  for (const b of bills) {
    if (!b.cancelled && Date.parse(b.at) > cut) after += b.total - b.paid;
  }
  for (const p of payments) {
    if (!p.cancelled && Date.parse(p.at) > cut) after -= p.amount;
  }
  return round2(current - after);
}

/**
 * Whether a bill leaves the date of what its customer owes as it was (build 122, the shop's rule: "if
 * balance added take balance date on that day, if it is not added keep previous balance date"). Only
 * a bill that left the old balance out and was paid itself, no less and no more: what is unpaid on it
 * is added that day, and what is paid over comes off that day.
 */
export function keepsBalanceDate(b: { balanceOut?: boolean; total: number; paid: number }): boolean {
  return b.balanceOut === true && b.paid === b.total;
}

export interface BalanceStep {
  /** What they owed on that day before this entry. */
  before: number;
  /** Added to their balance (above 0) or paid (below 0); 0 is no change. */
  change: number;
}

/**
 * What setting their balance to `target` comes to (build 108): the difference from what they owe
 * NOW, whatever day it is dated. The shop types the total it wants to see: owes 290, types 500,
 * 210 is added on the day picked and the total is 500. Builds 105-107 took the difference from the
 * balance on the day picked, so entries dated after it were left out and came on top: the same
 * 500 gave 790 when the 290 had been entered after that day.
 */
export function balanceStep(current: number, target: number): BalanceStep {
  const before = round2(current);
  return { before, change: round2(target - before) };
}

/** The total balance as the shop types it: digits, a decimal point, maybe a minus for an advance. */
export function parseBalance(raw: string): number | null {
  const s = raw.replace(/[₹,\s]/g, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(s) && !/^-?\.\d{1,2}$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && Math.abs(n) <= 10_000_000 ? round2(n) : null;
}
