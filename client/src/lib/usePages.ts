import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PAGE_SIZE, ROWS_STEP, customerTimeline, joinPages, loadedFrom, type Bill, type Customer, type Payment } from '@shridhar/shared';
import { api } from './api';

/**
 * A long list read a page at a time (build 118): the newest PAGE_SIZE at once, then older ones as
 * the list is scrolled to its end, back to the first row there is.
 *
 * The tablet app keeps an identical copy in mobile/src/lib; change both.
 */
export function usePages<T>(opts: {
  ask: (limit: number, skip: number) => Promise<T[]>;
  keyOf: (row: T) => string | number;
  /** The first page when the app keeps it already (History's bills): then only older ones are asked for. */
  first?: readonly T[];
  /** Read again, as far back as it had been read, whenever one of these changes. */
  again: readonly [unknown, unknown?, unknown?];
  /** False: nothing is read yet. */
  on?: boolean;
}) {
  const { on = true, first, again } = opts;
  const now = useRef(opts);
  now.current = opts;
  const [top, setTop] = useState<T[] | null>(null);
  const [older, setOlder] = useState<T[]>([]);
  const [end, setEnd] = useState(false);
  const [busy, setBusy] = useState(false);
  const newest = first ?? top;
  /** Every row read so far, newest first; null until the first page is in. */
  const rows = useMemo(() => (newest ? joinPages(now.current.keyOf, newest, older) : null), [newest, older]);
  // A short first page is the whole list.
  const more = !end && (newest?.length ?? 0) >= PAGE_SIZE;
  const state = useRef({ rows, older, more, busy: false });
  state.current.rows = rows;
  state.current.older = older;
  state.current.more = more;

  const [a, b, c] = again;
  useEffect(() => {
    if (!on) return undefined;
    let alive = true;
    const { ask, keyOf, first: kept } = now.current;
    if (!kept) {
      ask(PAGE_SIZE, 0)
        .then((page) => { if (alive) setTop(page); })
        .catch(() => { if (alive) setTop((x) => x ?? []); });
    }
    // The older pages too: a new row on top pushes one down, and an old one may have been changed.
    const had = state.current.older.length;
    if (had) {
      const limit = Math.min(500, had + 10);
      ask(limit, PAGE_SIZE)
        .then((page) => {
          if (!alive) return;
          setEnd(page.length < limit);
          setOlder((o) => (page.length < limit ? page : joinPages(keyOf, page, o)));
        })
        .catch(() => undefined);
    }
    return () => { alive = false; };
  }, [on, a, b, c]);

  const loadMore = useCallback(() => {
    const s = state.current;
    if (s.busy || !s.more || !s.rows) return;
    const had = s.rows;
    const { ask, keyOf } = now.current;
    s.busy = true;
    setBusy(true);
    ask(PAGE_SIZE, had.length)
      .then((page) => {
        // Nothing new: the end, or a server from before pages, which sends the first one again.
        if (page.length < PAGE_SIZE || joinPages(keyOf, had, page).length === had.length) setEnd(true);
        setOlder((o) => joinPages(keyOf, o, page));
      })
      .catch(() => undefined)
      .finally(() => { state.current.busy = false; setBusy(false); });
  }, []);

  return { rows, more, busy, loadMore };
}

/** A customer being looked at: their newest hundred bills and payments, and any older ones asked for. */
export type OpenCustomer = {
  customer: Customer;
  bills: Bill[];
  payments?: Payment[];
  /** Read to the very first one. */
  ended?: { bills: boolean; payments: boolean };
};
const CUSTOMER_PAGE = 100;

/**
 * A customer's bills and payments as one list, a few rows at a time (build 118): `next` shows more,
 * and reads further back once the hundred that came with the customer are used up.
 */
export function useTimeline(open: OpenCustomer | null, setOpen: (fn: (prev: OpenCustomer | null) => OpenCustomer | null) => void) {
  const id = open?.customer.id;
  const [shown, setShown] = useState(ROWS_STEP);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setShown(ROWS_STEP); setBusy(false); }, [id]);
  const bills = open?.bills;
  const payments = open?.payments;
  const moreBills = !open?.ended?.bills && (bills?.length ?? 0) >= CUSTOMER_PAGE;
  const morePays = !open?.ended?.payments && (payments?.length ?? 0) >= CUSTOMER_PAGE;
  const all = useMemo(() => {
    const from = loadedFrom([{ rows: bills ?? [], more: moreBills }, { rows: payments ?? [], more: morePays }]);
    return customerTimeline(bills ?? [], payments ?? []).filter((e) => e.at >= from);
  }, [bills, payments, moreBills, morePays]);

  const next = () => {
    if (shown < all.length || moreBills || morePays) setShown((n) => Math.min(n, all.length) + ROWS_STEP);
    if (busy || !id || shown + ROWS_STEP <= all.length || !(moreBills || morePays)) return;
    setBusy(true);
    Promise.all([
      moreBills ? api.listBills(CUSTOMER_PAGE, bills!.length, id) : Promise.resolve([] as Bill[]),
      morePays ? api.listPayments(CUSTOMER_PAGE, payments!.length, id) : Promise.resolve([] as Payment[]),
    ])
      .then(([b, p]) => setOpen((prev) => {
        if (!prev || prev.customer.id !== id) return prev;
        const allBills = joinPages((x: Bill) => x.no, prev.bills, b);
        const allPays = joinPages((x: Payment) => x.id, prev.payments ?? [], p);
        return {
          ...prev, bills: allBills, payments: allPays,
          ended: {
            bills: b.length < CUSTOMER_PAGE || allBills.length === prev.bills.length,
            payments: p.length < CUSTOMER_PAGE || allPays.length === (prev.payments ?? []).length,
          },
        };
      }))
      .catch(() => undefined)
      .finally(() => setBusy(false));
  };
  return { entries: all.slice(0, shown), left: shown < all.length || moreBills || morePays, busy, next };
}
