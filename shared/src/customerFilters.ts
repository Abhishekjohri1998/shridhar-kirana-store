import { customerName } from './fields';
import type { Customer, Lang } from './types';

/**
 * The Customers screen's filters and sorts, worked out on the device from the full list it
 * already has (web and tablet alike), so the server does not change and both apps agree.
 */

/** Which customers show. */
export const CUSTOMER_SHOWS = ['all', 'owes', 'advance', 'notCome', 'never', 'new', 'gifted', 'noGift'] as const;
export type CustomerShow = (typeof CUSTOMER_SHOWS)[number];

/** How they are ordered. */
export const CUSTOMER_SORTS = ['name', 'town', 'balance', 'lastVisit', 'billed', 'bills'] as const;
export type CustomerSort = (typeof CUSTOMER_SORTS)[number];
export type SortDir = 'asc' | 'desc';

export type CustomerView = {
  show: CustomerShow;
  /** For `notCome`: billed before, but not in this many days. */
  days: number;
  sort: CustomerSort;
  dir: SortDir;
};

/** "New" is a customer first seen within this many days. */
export const NEW_CUSTOMER_DAYS = 30;

/** The way each sort starts: names A to Z, every figure biggest (or most recent) first. */
export function defaultDir(sort: CustomerSort): SortDir {
  return sort === 'name' || sort === 'town' ? 'asc' : 'desc';
}

/** A customer's town as typed, tidied, or '' when none. */
export function townOf(c: { town?: string }): string {
  return String(c.town ?? '').replace(/\s+/g, ' ').trim();
}

/** Every town the shop's customers live in, A to Z, each once (by lower case), for suggestions. */
export function knownTowns(list: readonly { town?: string }[]): string[] {
  const seen = new Map<string, string>();
  for (const c of list) {
    const t = townOf(c);
    if (t && !seen.has(t.toLowerCase())) seen.set(t.toLowerCase(), t);
  }
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export const DEFAULT_CUSTOMER_VIEW: CustomerView = { show: 'all', days: 30, sort: 'name', dir: 'asc' };

/** A view read back from the device's storage, or the default for anything it does not know. */
export function readCustomerView(raw: unknown): CustomerView {
  const v = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof CustomerView, unknown>>;
  const show = (CUSTOMER_SHOWS as readonly unknown[]).includes(v.show) ? (v.show as CustomerShow) : DEFAULT_CUSTOMER_VIEW.show;
  const sort = (CUSTOMER_SORTS as readonly unknown[]).includes(v.sort) ? (v.sort as CustomerSort) : DEFAULT_CUSTOMER_VIEW.sort;
  const days = Number(v.days);
  return {
    show,
    days: Number.isInteger(days) && days >= 1 && days <= 9999 ? days : DEFAULT_CUSTOMER_VIEW.days,
    sort,
    dir: v.dir === 'asc' || v.dir === 'desc' ? v.dir : defaultDir(sort),
  };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const time = (iso: string | null | undefined) => {
  const t = iso ? new Date(iso).getTime() : NaN;
  return Number.isFinite(t) ? t : -Infinity;
};

/**
 * The year a Diwali gift is for (build 106): this calendar year. Diwali falls in October or
 * November, so a gift marked in the first weeks of the year is still for last year's.
 */
export function giftYear(now = new Date()): number {
  return now.getMonth() === 0 ? now.getFullYear() - 1 : now.getFullYear();
}

/** Their gift for `year`, if they were given one. */
export function giftOf(c: { gifts?: { year: number; at: string; note?: string }[] }, year: number) {
  return (c.gifts ?? []).find((g) => g.year === year) ?? null;
}

/** One line of a customer's history: a bill or a payment (build 109). */
export type TimelineEntry<B, P> =
  | { kind: 'bill'; at: string; bill: B }
  | { kind: 'payment'; at: string; payment: P };

/**
 * A customer's bills and payments as one list, newest first by date (build 109). They used to be
 * two lists, payments above bills, so a payment from the 13th sat above a bill from the 15th.
 */
export function customerTimeline<B extends { at: string }, P extends { at: string }>(
  bills: readonly B[], payments: readonly P[],
): TimelineEntry<B, P>[] {
  const out: TimelineEntry<B, P>[] = [
    ...bills.map((bill) => ({ kind: 'bill' as const, at: bill.at, bill })),
    ...payments.map((payment) => ({ kind: 'payment' as const, at: payment.at, payment })),
  ];
  const t = (iso: string) => {
    const n = Date.parse(iso);
    return Number.isFinite(n) ? n : 0;
  };
  return out.sort((a, b) => t(b.at) - t(a.at));
}

/** Whether one customer belongs under `show`. */
export function customerShows(
  c: Pick<Customer, 'balance' | 'billCount' | 'lastVisit' | 'since' | 'gifts'>,
  view: Pick<CustomerView, 'show' | 'days'>,
  now = new Date(),
): boolean {
  switch (view.show) {
    case 'owes':
      return c.balance > 0;
    case 'advance':
      return c.balance < 0;
    case 'notCome':
      // Customers who have been billed, just not lately. Never-billed ones have their own chip.
      return c.billCount > 0 && time(c.lastVisit) < now.getTime() - view.days * DAY_MS;
    case 'never':
      return c.billCount === 0;
    case 'new':
      return time(c.since) >= now.getTime() - NEW_CUSTOMER_DAYS * DAY_MS;
    // This year's Diwali gift (build 106): given, or not yet.
    case 'gifted':
      return giftOf(c, giftYear(now)) != null;
    case 'noGift':
      return giftOf(c, giftYear(now)) == null;
    default:
      return true;
  }
}

/** The list under `view`, in its order. A new array; `list` is left as it was. */
export function filterCustomers<T extends Customer>(list: readonly T[], view: CustomerView, lang: Lang, now = new Date()): T[] {
  const name = (c: T) => (customerName(c, lang) || c.phone || '').toLocaleLowerCase();
  const key = (c: T): number => {
    switch (view.sort) {
      case 'balance': return c.balance;
      case 'lastVisit': return time(c.lastVisit);
      // The total the list shows (build 110): bills plus any old balance.
      case 'billed': return customerTotal(c);
      case 'bills': return c.billCount;
      default: return 0;
    }
  };
  const sign = view.dir === 'asc' ? 1 : -1;
  if (view.sort === 'town') {
    // By town, A to Z (or back), each town's people by name; those with no town come last.
    return list
      .filter((c) => customerShows(c, view, now))
      .sort((a, b) => {
        const ta = townOf(a).toLocaleLowerCase();
        const tb = townOf(b).toLocaleLowerCase();
        if (ta !== tb) {
          if (!ta) return 1;
          if (!tb) return -1;
          return sign * ta.localeCompare(tb);
        }
        return name(a).localeCompare(name(b));
      });
  }
  return list
    .filter((c) => customerShows(c, view, now))
    .sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      if (view.sort !== 'name' && ka !== kb) return sign * (ka < kb ? -1 : 1);
      // Equal figures (and the name sort itself) fall back to the name, A to Z.
      const byName = name(a).localeCompare(name(b));
      return view.sort === 'name' ? sign * byName : byName;
    });
}

/** How many of each `show` there are in `list`, for the counts on the chips. */
export function customerShowCounts(list: readonly Customer[], days: number, now = new Date()): Record<CustomerShow, number> {
  const out = { all: 0, owes: 0, advance: 0, notCome: 0, never: 0, new: 0, gifted: 0, noGift: 0 } as Record<CustomerShow, number>;
  for (const c of list) for (const show of CUSTOMER_SHOWS) if (customerShows(c, { show, days }, now)) out[show] += 1;
  return out;
}

/**
 * The old balances entered for a customer (Payment.kind 'oldBalance', build 101), added up, from
 * their list of payments: what they owed before this book. Cancelled ones do not count.
 */
export function oldBalanceOf(payments: { amount: number; kind?: string; cancelled?: boolean }[] | undefined): number {
  let sum = 0;
  for (const p of payments ?? []) if (p.kind === 'oldBalance' && !p.cancelled) sum += -p.amount;
  return Math.round(sum * 100) / 100;
}

/** A customer's figures as the profile and the list show them (build 110). */
export type CustomerTotals = {
  /** Total transaction: everything billed plus the old balances they came in with. */
  total: number;
  /** Money actually received (an old balance is kept as a payment of minus that much). */
  paid: number;
  /** What they owe now: total - paid. */
  balance: number;
  /** The old balances, net of any cancelled. */
  old: number;
};

const cents = (n: number) => Math.round(n * 100) / 100;

/**
 * Total transaction, paid and balance, so that Total - Paid is always the Balance (build 110).
 * The total used to be the bills alone while Paid had the old balance added back, so a customer
 * with bills of 3,712 and an old balance of 10,647 read "Total 3,712, Paid 7,871, Balance 6,488".
 *
 * The old balance is the server's (`customer.oldBalance`, from every payment of theirs) when the
 * customer came with it, else worked out from `payments`.
 */
export function customerTotals(
  c: Pick<Customer, 'totalBilled' | 'totalPaid' | 'balance' | 'oldBalance'>,
  payments?: { amount: number; kind?: string; cancelled?: boolean }[],
): CustomerTotals {
  const old = typeof c.oldBalance === 'number' && Number.isFinite(c.oldBalance) ? cents(c.oldBalance) : oldBalanceOf(payments);
  return {
    total: cents(c.totalBilled + old),
    paid: cents(c.totalPaid + old),
    balance: c.balance,
    old,
  };
}

/** The total transaction alone, for the list and the bill's customer chip. */
export function customerTotal(c: Pick<Customer, 'totalBilled' | 'oldBalance'>): number {
  return cents(c.totalBilled + (typeof c.oldBalance === 'number' && Number.isFinite(c.oldBalance) ? c.oldBalance : 0));
}
