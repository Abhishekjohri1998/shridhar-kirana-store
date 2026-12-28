import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  tokenState,
  lineHasSomething, groupDraft, groupLinesByCategory, categoryKey, GroupWait, ungroupDraft, PAGE_SIZE,
  DEFAULT_SETTINGS, MAX_PARKED, afterClosing, billTotal, closeDraft, closeSaved, dateBalances, owedSince, undatedCustomers, moneyIn, ALL_DIGITAL, emptyDraft, isDraftEmpty, makeT,
  nextLineId, receiptLabelsFor, receiptLangOf, editedBillDate, type EditTarget, reviveDraft, round2, rateForTotal, draftForStock, parkedToTell, mergeStockTicks,
  LINK_RETRY_MS, createLinkWatch, retryDelay, msUntilMidnight, SCREEN_REFRESH_MS, type LoadState, roundLines, shouldAutoHide, visibleInactive, dismissInactive,
  type Bill, type BillLine, type Customer, type Draft, type Ink, type Item, type Lang,
  type ReceiptLabels, type Settings, type T, type TodaySummary, type Quotation, quotationAsBill, type LiveDraft,
} from '@shridhar/shared';

/** What a stock suggestion fills a line with. */
/** A line filled from stock, or -- with no stockItemId -- a typed name stock does not know, in NOS. */
/** This device's switches (build 115). */
const GROUP_KEY = 'shridhar.groupByCategory';
const QUOTE_ONLY_KEY = 'shridhar.quoteOnly';

export type StockPick = { nameEn: string; nameKn: string; unit: string; stockItemId?: string; rate: number; category?: string };
import { ApiError, api, getToken, onLink, setToken } from './api';

const CACHE_KEY = 'shridhar.cache';
/* One key per parked bill, and a small index saying which exist and which is showing.
 *
 * Per bill rather than one blob because handwriting is the bulk of it -- a written line is a few
 * kilobytes of stroke coordinates, and a long bill runs to a hundred and more. Small keys keep
 * each write cheap and stop one enormous bill taking the others down with it if storage is full. */
const DRAFTS_KEY = 'shridhar.drafts';
const DRAFT_KEY = 'shridhar.draft.';

type Parked = { list: Draft[]; activeId: string };

function readParked(): Parked | null {
  try {
    const raw = localStorage.getItem(DRAFTS_KEY);
    if (!raw) return null;
    const index = JSON.parse(raw) as { ids: string[]; activeId: string };
    const list: Draft[] = [];
    for (const id of index.ids) {
      const one = localStorage.getItem(DRAFT_KEY + id);
      if (one) list.push(reviveDraft(JSON.parse(one) as Draft));
    }
    if (list.length === 0) return null;
    return { list, activeId: list.some((d) => d.id === index.activeId) ? index.activeId : list[0]!.id };
  } catch {
    return null;
  }
}

function writeParked(parked: Parked): void {
  try {
    const ids = parked.list.map((d) => d.id);
    localStorage.setItem(DRAFTS_KEY, JSON.stringify({ ids, activeId: parked.activeId }));
    for (const d of parked.list) localStorage.setItem(DRAFT_KEY + d.id, JSON.stringify(d));
    // Bills that have been printed or closed since the last write.
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith(DRAFT_KEY) && !ids.includes(key.slice(DRAFT_KEY.length))) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Storage blocked or full. A parked bill will not survive a reload; the one on screen is
    // untouched, which is the part that matters.
  }
}


/** Settings, plus the last bills and today that loaded, so a failed reload never shows an empty book. */
type Cache = { settings: Settings; bills?: Bill[]; today?: TodaySummary };

/** The item list and shop name are cached so the billing screen still draws when the counter's
 *  wifi drops. Writing a bill still needs the server -- that is said plainly in the UI. */
function readCache(): Cache | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    return raw ? (JSON.parse(raw) as Cache) : null;
  } catch {
    return null;
  }
}

function writeCache(cache: Cache): void {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
  } catch {
    // Storage blocked or full; the cache is an optimisation, not a requirement.
  }
}

/**
 * `customer` overrides whoever is attached in state.
 *
 * A customer saved moments earlier is not visible here yet: this callback closed over the old
 * value, and React has not re-rendered. Passing the fresh one is the only reliable way to bill
 * someone who was attached in the same click.
 */
export type CommitOptions = { paid?: number; digital?: number; showBalance?: boolean; balanceOut?: boolean; customer?: Customer | null };

type Shop = {
  ready: boolean;
  signedIn: boolean;
  /**
   * The server has missed two answers in a row. Cleared by the next answer of any kind; while it
   * is set the app knocks again every 15 s (and when it comes back to the front).
   */
  offline: boolean;
  /** Where the last load of bills / today / settings stands. `failed` keeps the last good list. */
  loadState: LoadState;
  settings: Settings;
  bills: Bill[];
  today: TodaySummary;
  cart: BillLine[];
  /** The bill's total as it will be saved: each line rounded to settings.roundTo, added up. */
  cartTotal: number;
  /** What rounding moved the lines' sum by, signed; 0 when nothing was rounded. */
  cartRoundOff: number;
  /** Leave a line off the printout (still counted). */
  setLineHidden: (index: number, hidden: boolean) => void;
  /** The customer this bill is for, if any. Their details print at the top of the slip. */
  customer: Customer | null;
  /** Cash taken, as typed. Blank means the whole total. */
  paidInput: string;
  /** How much of what was paid came digitally, as typed (build 121); the rest is cash. */
  digitalInput: string;
  /** Whether the paid and balance lines print on this bill. */
  printBalance: boolean;
  /** Extra information about this sale, which prints under the totals. */
  note: string;
  /** Customers who have not been in for `settings.inactiveAfterDays`. */
  inactive: Customer[];
  /** Hide the "haven't come back" notice for these customers, on every device (build 71). */
  dismissInactive: (ids: string[]) => Promise<void>;
  /** Interface language, and the translator for it. */
  lang: Lang;
  t: T;
  /** The receipt's own words, in the shop's language. */
  receiptLabels: ReceiptLabels;

  signIn: (pin: string) => Promise<void>;
  signOut: () => void;
  reload: () => Promise<void>;
  /**
   * Everything the server just erased, forgotten here too.
   *
   * `reload` refetches; this throws away. A parked bill holds a whole Customer object of its
   * own, and after an erase that object refers to somebody the server has forgotten -- which is
   * how a deleted customer got written back the next time that bill was saved.
   */
  forgetEverything: () => Promise<void>;
  /** Bumped when the books are emptied, so a page holding its own list knows to fetch again. */
  dataVersion: number;
  refreshInactive: () => Promise<void>;
  /** Load bills, today and settings again now (Retry, the refresh button). */
  refresh: () => Promise<void>;

  addItemToCart: (item: Item, qty?: number) => void;
  /** A line typed by hand, written by hand, or with no description at all -- all are allowed. */
  addLooseLine: (input: { name?: string; ink?: Ink | null; rate: number; qty: number }) => void;
  /**
   * A line from the calculator keypad (build 102), just above the blank one at the foot. Already on
   * the bill (build 103, the item being typed): its rate and quantity follow the keys instead.
   */
  addCalcLine: (input: { id: string; rate: number; qty: number }) => void;
  /** The keypad's line taken off the bill again, by id: AC, or the keys rubbed out to nothing. */
  dropCalcLine: (id: string) => void;
  setLineQty: (index: number, qty: number) => void;
  setLineInk: (index: number, ink: Ink | null) => void;
  addBlankLine: () => void;
  setLineRate: (index: number, rate: number) => void;
  /** The line total typed in the price box: the rate becomes total / qty, and qty stays (1 if none). */
  setLineTotal: (index: number, total: number) => void;
  /** Quantity and rate together: a price typed on a line whose rate is known (build 97). */
  setLineSale: (index: number, qty: number, rate: number) => void;
  setLineName: (index: number, name: string) => void;
  setLineGiven: (index: number, given: boolean) => void;
  /** Another line of writing for the same item, under its first. At most two more. */
  addLineStrip: (index: number) => void;
  /** Take away one of the added lines of writing. */
  removeLineStrip: (index: number, strip: number) => void;
  /** Writing on one of the added lines. */
  setLineMoreInk: (index: number, strip: number, ink: Ink | null) => void;
  /** Ticks or unticks every line at once. */
  setAllGiven: (given: boolean) => void;
  /** Whether the server's link to the stock app is on. Everything stock-shaped hides when not. */
  stockOn: boolean;
  /** Fill a line from a stock suggestion: names, unit, stock's id and price. */
  pickStockItem: (index: number, pick: StockPick) => void;
  removeLine: (index: number) => void;
  clearCart: () => void;
  /** Records the bill on the server, which assigns its number, total and balance. */
  commitBill: (options?: CommitOptions) => Promise<Bill>;

  setCustomer: (customer: Customer | null) => void;
  /** ISO date the attached customer's balance was last added to, or null. */
  customerBalanceAt: string | null;

  /** Every bill in progress, the one showing first among equals. */
  drafts: Draft[];
  activeDraftId: string;
  /** Put this bill aside and start a fresh one. Does nothing once MAX_PARKED are waiting. */
  newBill: () => void;
  switchBill: (id: string) => void;
  closeBill: (id: string) => void;
  saveCustomer: (input: {
    id?: string; name: string; nameKn?: string; phone: string; address?: string; notes?: string;
  }) => Promise<Customer>;
  /** What was paid and how, together (typePay, payInFull). */
  setPay: (boxes: { paidInput: string; digitalInput: string }) => void;
  /** The old balance is left out of this bill (build 122), and the button that puts it in or takes it off. */
  balanceOut: boolean;
  setBalanceOut: (out: boolean) => void;
  /** The cursor is in a quantity, rate or price box, or has left it: nothing on the bill moves meanwhile. */
  lineBox: (inside: boolean) => void;
  /** The lines as they will be saved and printed: in their groups, also one that is still waiting to join its own. */
  linesForPaper: (lines: BillLine[]) => BillLine[];
  setPrintBalance: (value: boolean) => void;
  setNote: (value: string) => void;
  /** Item descriptions left off this bill's printout, preview and shares. */
  hideNames: boolean;
  setHideNames: (value: boolean) => void;
  /** This bill shows the calculator keypad (build 105): per bill, not per device. */
  calcOn: boolean;
  /** Lines kept grouped by stock category as items are picked (build 114; switch, build 115). Kept on this device. */
  groupOn: boolean;
  /** On: the open bills are grouped at once. Off: every line goes back where it was (build 118). */
  setGroupOn: (on: boolean) => void;
  /** Every bill from this device is a quotation (build 115, Settings -> This device). */
  quoteOnly: boolean;
  setQuoteOnly: (on: boolean) => void;
  setCalcOn: (on: boolean) => void;
  /**
   * This tab is a quotation (an estimate, not a sale): Save and Print then record a quotation,
   * and commitBill hands back its bill-shaped copy (kind 'quotation') for the printer.
   */
  quotationMode: boolean;
  setQuotationMode: (on: boolean) => void;
  /** The quotation this tab was opened from by "Make bill", if any. */
  fromQuotation: number | null;
  /** The saved bill this tab is editing (History -> Edit), if any. */
  editing: EditTarget | null;
  /**
   * History -> Edit: the saved bill in a tab of its own (or the tab already editing it), which
   * Save then updates in place. False when MAX_PARKED tabs are already open.
   */
  editBill: (bill: Bill) => Promise<boolean>;
  /** The date box of a bill being edited, as typed. */
  setEditDate: (text: string) => void;
  /**
   * "Make bill": a new tab holding a quotation's lines, customer and note, which saves as a real
   * bill and marks the quotation billed. False when MAX_PARKED tabs are already open.
   */
  billFromQuotation: (q: Quotation) => Promise<boolean>;
  /** Another device's open bill, as a new tab here (build 111). False when no tab is free. */
  openLiveDraft: (live: LiveDraft) => Promise<boolean>;
  /**
   * History -> Quotations -> Edit: the quotation in a tab of its own, as a quotation; Save then
   * changes it in place, keeping its number. Its tab when it is already open. False when MAX_PARKED
   * tabs are already full.
   */
  editQuotation: (q: Quotation) => Promise<boolean>;
  /** The quotation number the open tab is changing, or null. */
  editingQuotation: number | null;
  /**
   * "Make bill" from a customer's profile: the open tab when it is empty, else a new tab, with
   * them attached (and what they owe dated). False when MAX_PARKED tabs are already full.
   */
  billForCustomer: (c: Customer) => Promise<boolean>;
  /** A saved bill's item descriptions left off, or put back on, its reprints and shares. */
  setBillHideNames: (no: number, hideNames: boolean) => Promise<Bill>;
  customerDraft: { name: string; nameKn: string; phone: string };
  setCustomerDraft: (draft: { name: string; nameKn: string; phone: string }) => void;

  saveSettings: (patch: Partial<Settings>) => Promise<void>;
};

const Ctx = createContext<Shop | null>(null);

export function ShopProvider({ children }: { children: ReactNode }) {
  const cached = readCache();
  const [ready, setReady] = useState(false);
  const [signedIn, setSignedIn] = useState(() => getToken() != null);
  const [offline, setOffline] = useState(false);
  /*
   * Fed by every request the app makes (api.ts's onLink), not by the start-up load alone. It used
   * to be set by one slow load and cleared only by a full reload that worked, so a shop on a
   * working connection read "cannot reach the server" all day. See createLinkWatch.
   */
  useEffect(() => {
    const watch = createLinkWatch(setOffline);
    return onLink((ok) => (ok ? watch.ok() : watch.fail()));
  }, []);
  const [settings, setSettings] = useState<Settings>(cached?.settings ?? DEFAULT_SETTINGS);
  // The last good book from the cache, shown until (or instead of, if it fails) the first load.
  const [bills, setBills] = useState<Bill[]>(() => (Array.isArray(cached?.bills) ? cached!.bills! : []));
  const [today, setToday] = useState<TodaySummary>(() => cached?.today ?? { count: 0, total: 0 });
  const [loadState, setLoadState] = useState<LoadState>('loading');
  /** Failed loads in a row, for the 5 / 15 / 30 / 60 s backoff; and a tick so each failure re-arms it. */
  const failuresRef = useRef(0);
  const [failTick, setFailTick] = useState(0);
  const [inactiveAll, setInactive] = useState<Customer[]>([]);

  /*
   * Several bills at once, one of them showing.
   *
   * A second customer arriving while the first bill is half-written used to mean making them wait
   * or throwing the slip away. So the draft that used to be seven separate pieces of state is now
   * a list of them, and everything the screens already read -- cart, customer, paidInput and the
   * rest -- is a view onto whichever is active. That is what keeps this out of the dozens of call
   * sites that use them.
   */
  const [parked, setParked] = useState<Parked>(() => {
    const saved = readParked();
    if (saved) return saved;
    const first = emptyDraft(nextLineId('bill'));
    return { list: [first], activeId: first.id };
  });

  /*
   * Written a beat after the last change rather than on every pen stroke, which would be a write
   * every few milliseconds while somebody is writing. A crash between beats loses a second of the
   * bill on screen; today a crash loses the whole thing, so this is strictly better.
   */
  useEffect(() => {
    const timer = window.setTimeout(() => writeParked(parked), 1200);
    return () => window.clearTimeout(timer);
  }, [parked]);
  const active = parked.list.find((d) => d.id === parked.activeId) ?? parked.list[0]!;

  /**
   * Change the bill being written, leaving the parked ones alone.
   *
   * Returns the previous state untouched when nothing actually changed, which is not an
   * optimisation but a correctness fix. Setting a piece of `useState` to the value it already
   * holds is a no-op and React bails out; a setter that always builds a fresh object never does,
   * so the two effects that re-suggest the print-balance switch and top up the blank line saw a
   * new context on every render and re-ran forever. Four thousand state changes in three seconds,
   * measured, before this line existed.
   */
  const patchActive = useCallback((fn: (d: Draft) => Draft) => {
    setParked((prev) => {
      const list = prev.list.map((d) => (d.id === prev.activeId ? fn(d) : d));
      return list.every((d, i) => d === prev.list[i]) ? prev : { ...prev, list };
    });
  }, []);

  const cart = active.lines;
  const customer = active.customer;
  const customerBalanceAt = active.customerBalanceAt;
  const customerDraft = active.typed;
  const paidInput = active.paidInput;
  const digitalInput = active.digitalInput ?? '';
  const balanceOut = active.balanceOut === true;
  const printBalance = active.printBalance;
  const note = active.note;
  const hideNames = active.hideNames === true;
  const calcOn = active.calc === true;
  const [groupOn, setGroupOnState] = useState(() => {
    try { return localStorage.getItem(GROUP_KEY) !== '0'; } catch { return true; }
  });
  const [quoteOnly, setQuoteOnlyState] = useState(() => {
    try { return localStorage.getItem(QUOTE_ONLY_KEY) === '1'; } catch { return false; }
  });
  const groupRef = useRef(groupOn);
  groupRef.current = groupOn;
  /*
   * An item joins its group a few seconds after it was last touched, not as it is picked (build 122,
   * GroupWait): there has to be time to type its quantity. Looked at again whenever a bill changes,
   * and when the next line's time is up.
   */
  const groupWait = useRef(new GroupWait()).current;
  const groupTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const groupWhenDue = useCallback(() => {
    clearTimeout(groupTimer.current);
    if (!groupWait.any) return;
    const { free, held, again } = groupWait.turn(Date.now());
    if (again != null) groupTimer.current = setTimeout(groupWhenDue, again + 20);
    if (free.size === 0 || !groupRef.current) return;
    setParked((prev) => {
      const list = prev.list.map((d) => (d.lines.some((l) => free.has(l.itemId)) ? groupDraft(d, held) : d));
      return list.every((d, i) => d === prev.list[i]) ? prev : { ...prev, list };
    });
  }, [groupWait]);
  useEffect(() => { groupWhenDue(); }, [parked, groupWhenDue]);
  useEffect(() => () => clearTimeout(groupTimer.current), []);
  const lineBox = useCallback((inside: boolean) => {
    groupWait.box(inside, Date.now());
    groupWhenDue();
  }, [groupWait, groupWhenDue]);
  const linesForPaper = useCallback(
    (lines: BillLine[]) => (groupRef.current && lines.some((l) => groupWait.has(l.itemId)) ? groupLinesByCategory(lines) : lines),
    [groupWait],
  );
  /*
   * Every open bill follows the switch at once (build 118): on, its lines go into their groups;
   * off, they return to the order they were written in. A saved bill being edited in another tab
   * is left as it was saved unless it is the one on screen.
   */
  const setGroupOn = useCallback((on: boolean) => {
    setGroupOnState(on);
    // Asked for by hand: every line at once, none waits.
    groupWait.clear();
    try { localStorage.setItem(GROUP_KEY, on ? '1' : '0'); } catch { /* this visit only */ }
    setParked((prev) => {
      const list = prev.list.map((d) => (!on ? ungroupDraft(d) : d.editsBill && d.id !== prev.activeId ? d : groupDraft(d)));
      return list.every((d, i) => d === prev.list[i]) ? prev : { ...prev, list };
    });
  }, []);
  const setQuoteOnly = useCallback((on: boolean) => {
    setQuoteOnlyState(on);
    try { localStorage.setItem(QUOTE_ONLY_KEY, on ? '1' : '0'); } catch { /* this visit only */ }
  }, []);
  /*
   * A quotation-only device (Dad's, build 115): whatever tab is showing becomes a quotation, unless it
   * is a saved bill being edited -- that stays the bill it is.
   */
  useEffect(() => {
    if (quoteOnly && active.kind !== 'quotation' && !active.editsBill) {
      patchActive((d) => (d.kind === 'quotation' || d.editsBill ? d : { ...d, kind: 'quotation', paidInput: '', digitalInput: '', printBalance: false, balanceOut: undefined, fromQuotation: undefined }));
    }
  }, [quoteOnly, active.id, active.kind, active.editsBill, patchActive]);
  const quotationMode = active.kind === 'quotation';
  const fromQuotation = active.fromQuotation ?? null;
  const editing = active.editsBill ?? null;
  const editingQuotation = active.kind === 'quotation' ? active.editsQuotation ?? null : null;

  const setCart = useCallback(
    (next: BillLine[] | ((prev: BillLine[]) => BillLine[])) => {
      patchActive((d) => {
        const lines = typeof next === 'function'
          ? (next as (p: BillLine[]) => BillLine[])(d.lines)
          : next;
        // The mutators return the array they were given when they change nothing, and that has
        // to travel all the way up or React cannot bail out.
        return lines === d.lines ? d : { ...d, lines };
      });
    },
    [patchActive],
  );
  /** The day a customer's old balance is from, asked of the server and put on every open bill of theirs. */
  const askBalanceDate = useCallback(async (id: string): Promise<boolean> => {
    try {
      const { balanceAt } = await api.getCustomer(id);
      setParked((prev) => {
        const list = dateBalances(prev.list, id, balanceAt);
        return list === prev.list ? prev : { ...prev, list };
      });
      return true;
    } catch (e) {
      // Not a customer any more: nothing to ask again for.
      return e instanceof ApiError && e.status === 404;
    }
  }, []);
  const setCustomerDraft = useCallback(
    (typed: { name: string; nameKn: string; phone: string }) =>
      patchActive((d) =>
        d.typed.name === typed.name && d.typed.nameKn === typed.nameKn && d.typed.phone === typed.phone
          ? d
          : { ...d, typed }),
    [patchActive],
  );
  const setPay = useCallback(
    (boxes: { paidInput: string; digitalInput: string }) =>
      patchActive((d) => (d.paidInput === boxes.paidInput && (d.digitalInput ?? '') === boxes.digitalInput ? d : { ...d, ...boxes })),
    [patchActive],
  );
  const setBalanceOut = useCallback(
    (out: boolean) => patchActive((d) => ((d.balanceOut === true) === out ? d : { ...d, balanceOut: out ? true : undefined })),
    [patchActive],
  );
  const setNote = useCallback(
    (value: string) => patchActive((d) => (d.note === value ? d : { ...d, note: value })),
    [patchActive],
  );
  const setHideNames = useCallback(
    (value: boolean) => patchActive((d) => ((d.hideNames === true) === value ? d : { ...d, hideNames: value })),
    [patchActive],
  );
  const setCalcOn = useCallback(
    (on: boolean) => patchActive((d) => ((d.calc === true) === on ? d : { ...d, calc: on ? true : undefined })),
    [patchActive],
  );
  /*
   * Receipt style Compact and a price-only bill: "hide descriptions" turns on by itself, and the
   * switch shows it. Only when that becomes true (not on every render), so once a description is
   * added the shop can still turn it off.
   */
  const autoHide = shouldAutoHide(cart, settings);
  useEffect(() => {
    if (autoHide) setHideNames(true);
  }, [autoHide, setHideNames]);
  const setPrintBalanceState = useCallback(
    (value: boolean) => patchActive((d) => (d.printBalance === value ? d : { ...d, printBalance: value })),
    [patchActive],
  );


  const setPrintBalance = setPrintBalanceState;

  /** Changing who the bill is for resets the payment, which belonged to the previous customer. */
  const setCustomer = useCallback((next: Customer | null) => {
    /*
     * The date of their old balance at once, from the day they were last in (build 121). It used to
     * wait for the server alone, and an answer that came after moving to another bill, or never
     * came, left "Old balance" without its date. The server still has the last word, below.
     */
    patchActive((d) => ({
      ...d, customer: next, customerBalanceAt: owedSince(next), paidInput: '', digitalInput: '', printBalance: false, balanceOut: undefined,
    }));
    if (next && next.balance > 0) void askBalanceDate(next.id);
  }, [patchActive, askBalanceDate]);

  /*
   * Any open bill whose customer owes something and which still has no date for it -- parked by an
   * older version, or taken while the line was down -- is asked about again until it has one.
   */
  const undated = undatedCustomers(parked.list);
  useEffect(() => {
    if (!signedIn || !undated) return undefined;
    let alive = true;
    let again: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      const got = await Promise.all(undated.split(',').map(askBalanceDate));
      if (alive && got.includes(false)) again = setTimeout(() => void ask(), 20_000);
    };
    void ask();
    return () => { alive = false; clearTimeout(again); };
  }, [undated, signedIn, askBalanceDate]);

  // Declared before the callbacks below, which need it for the messages they throw.
  /*
   * The link to the stock app, when the server has one.
   *
   * Asked once per sign-in. Off, or a server that predates the link, reads as false and every
   * piece of this -- suggestions, re-quoting, live drafts -- stays out of the way entirely.
   */
  const [stockOn, setStockOn] = useState(false);
  useEffect(() => {
    if (!signedIn) {
      setStockOn(false);
      return;
    }
    let alive = true;
    void api.stockStatus()
      .then((s) => { if (alive) setStockOn(s.on === true); })
      .catch(() => { if (alive) setStockOn(false); });
    return () => { alive = false; };
  }, [signedIn]);

  /*
   * The bill being written, sent to the stock app's worker screen so the racks can start picking
   * before the bill is printed.
   *
   * A beat after each change, and a heartbeat while it is open so stock's ticks come back even
   * when nobody is touching the counter. The bills waiting in the other tabs are mentioned once a
   * minute (build 118): the worker screen lists every bill open here. `stockSent` remembers what stock has been shown, so a bill that is
   * cleared or closed can be taken off the worker screen at once; `stockSaved` remembers what was
   * printed, so a heartbeat already in flight cannot put a saved bill back up as a draft.
   */
  const stockSent = useRef(new Set<string>());
  const stockSaved = useRef(new Set<string>());
  const stockTold = useRef(new Map<string, { d: Draft; at: number }>());
  const activeRef = useRef(active);
  activeRef.current = active;
  const openRef = useRef(parked.list);
  openRef.current = parked.list;

  const pushDraft = useCallback(async (d: Draft) => {
    if (stockSaved.current.has(d.draftId)) return;
    stockTold.current.set(d.draftId, { d, at: Date.now() });
    // A quotation is not picked: the worker screen never sees one, and loses it if it was shown.
    // Nor is a saved bill being edited: stock reads the edit itself, from the bill.
    if (d.kind === 'quotation' || d.editsBill) {
      if (stockSent.current.delete(d.draftId)) {
        void api.stockDraft({ draftId: d.draftId, closed: true, lines: [] }).catch(() => undefined);
      }
      return;
    }
    stockSent.current.add(d.draftId);
    try {
      const { ticks } = await api.stockDraft(draftForStock(d));
      if (!stockSent.current.has(d.draftId) || !ticks) return;
      // Folded into whichever bill this was, by its draft id: the shopkeeper may have switched
      // to another bill while the answer was on its way.
      setParked((prev) => {
        const list = prev.list.map((x) => (x.draftId === d.draftId ? mergeStockTicks(x, ticks) : x));
        return list.every((x, i) => x === prev.list[i]) ? prev : { ...prev, list };
      });
    } catch {
      // Stock is down or the wifi blinked. The next beat tries again; billing carries on.
    }
  }, []);

  useEffect(() => {
    if (!stockOn || !signedIn || !active.lines.some(lineHasSomething)) return;
    const timer = setTimeout(() => void pushDraft(active), 1800);
    return () => clearTimeout(timer);
  }, [stockOn, signedIn, active, pushDraft]);

  useEffect(() => {
    if (!stockOn || !signedIn) return;
    const timer = setInterval(() => {
      const d = activeRef.current;
      if (d.lines.some(lineHasSomething)) void pushDraft(d);
      for (const x of parkedToTell(openRef.current, d.draftId, stockTold.current)) void pushDraft(x);
    }, 4000);
    return () => clearInterval(timer);
  }, [stockOn, signedIn, pushDraft]);

  // A bill that was shown to stock and is no longer anywhere here was cleared or closed.
  useEffect(() => {
    if (!stockOn) return;
    const live = new Set(parked.list.map((d) => d.draftId));
    for (const id of [...stockSent.current]) {
      if (live.has(id)) continue;
      stockSent.current.delete(id);
      void api.stockDraft({ draftId: id, closed: true, lines: [] }).catch(() => undefined);
    }
  }, [stockOn, parked]);

  const lang: Lang = settings.language === 'kn' ? 'kn' : 'en';
  const t = useMemo(() => makeT(lang), [lang]);
  // The paper's own language (Settings -> Print receipt in Kannada), not necessarily the app's.
  const receiptLang = receiptLangOf(settings);
  const receiptLabels = useMemo(() => receiptLabelsFor(receiptLang), [receiptLang]);

  const refreshInactive = useCallback(async () => {
    try {
      const { customers } = await api.inactiveCustomers();
      setInactive(customers);
    } catch {
      // A missing nudge list is not worth interrupting billing over.
    }
  }, []);

  const reload = useCallback(async () => {
    if (getToken() == null) {
      setSignedIn(false);
      setReady(true);
      return;
    }
    setLoadState((s) => (s === 'ok' ? 'ok' : 'loading'));
    try {
      const [loadedSettings, loadedBills, loadedToday] = await Promise.all([
        api.getSettings(),
        api.listBills(PAGE_SIZE),
        api.today(),
      ]);
      setSettings(loadedSettings);
      setBills(loadedBills);
      setToday(loadedToday);
      setSignedIn(true);
      failuresRef.current = 0;
      setLoadState('ok');
      writeCache({ settings: loadedSettings, bills: loadedBills, today: loadedToday });
      void refreshInactive();
    } catch (e) {
      // Never "No bills yet" because of this: the last good list stays, and a retry is scheduled.
      failuresRef.current += 1;
      setLoadState('failed');
      setFailTick((n) => n + 1);
      if (e instanceof ApiError && e.status === 401) {
        setSignedIn(false);
      } else {
        // Keep whatever the cache gave us. Whether to say the server is gone is the link
        // watch's call, from this and every other request.
      }
    } finally {
      setReady(true);
    }
  }, [refreshInactive]);

  /*
   * Keeping the book fresh while the page sits open all day. Reload when the tab comes back into
   * view or the network returns, at local midnight so "Today" turns over, and after a failed load
   * on a 5 / 15 / 30 / 60 s backoff until it works. History and Bill add a 60 s reload while they
   * show (useKeepFresh).
   */
  const busyRef = useRef(false);
  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try { await reload(); } finally { busyRef.current = false; }
  }, [reload]);
  useEffect(() => {
    if (!signedIn) return;
    const go = () => void refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') go(); };
    window.addEventListener('online', go);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('online', go);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [signedIn, refresh]);
  const [midnightTick, setMidnightTick] = useState(0);
  useEffect(() => {
    if (!signedIn) return;
    const timer = setTimeout(() => { void refresh(); setMidnightTick((n) => n + 1); }, msUntilMidnight(new Date()));
    return () => clearTimeout(timer);
  }, [signedIn, refresh, midnightTick]);
  useEffect(() => {
    if (!signedIn || loadState !== 'failed') return;
    const timer = setTimeout(() => void refresh(), retryDelay(failuresRef.current));
    return () => clearTimeout(timer);
  }, [signedIn, loadState, failTick, refresh]);

  /* While the server is missing, knock every 15 s, and load everything again once it answers. */
  useEffect(() => {
    if (!offline) return;
    const knock = () => void api.health().then(() => reload()).catch(() => undefined);
    const timer = setInterval(knock, LINK_RETRY_MS);
    // The browser says when the network or the tab comes back; both are good moments to try.
    const onVisible = () => { if (document.visibilityState === 'visible') knock(); };
    window.addEventListener('online', knock);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      window.removeEventListener('online', knock);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [offline, reload]);

  const [dataVersion, setDataVersion] = useState(0);

  const forgetEverything = useCallback(async () => {
    // One empty bill, holding nobody. Parked drafts keep a Customer object of their own, and
    // after an erase that object refers to somebody the server has forgotten.
    const fresh = emptyDraft(nextLineId('bill'));
    setParked({ list: [fresh], activeId: fresh.id });
    try {
      const stale = Object.keys(localStorage).filter((k) => k.startsWith(DRAFT_KEY));
      for (const k of [CACHE_KEY, DRAFTS_KEY, ...stale]) localStorage.removeItem(k);
    } catch {
      /* the cache is an optimisation; losing the removal is not worth failing the erase over */
    }
    setDataVersion((n) => n + 1);
    await reload();
  }, [reload]);

  /* One sign-in that stays (build 77): a token in its last week is renewed quietly; a lapsed one
     goes back to the sign-in screen once instead of failing request by request. */
  useEffect(() => {
    const state = tokenState(getToken(), Date.now());
    if (state === 'refresh') void api.refresh().then((r) => setToken(r.token)).catch(() => undefined);
    if (state === 'expired') { setToken(null); setSignedIn(false); }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const signIn = useCallback(
    async (pin: string) => {
      const { token } = await api.login(pin);
      setToken(token);
      setSignedIn(true);
      await reload();
    },
    [reload],
  );

  /** Empty the bill being written, keeping any others parked. */
  const resetDraft = useCallback(() => {
    patchActive((d) => ({ ...emptyDraft(d.id) }));
  }, [patchActive]);

  /** Put this bill aside and start a fresh one. Refuses past MAX_PARKED rather than doing nothing. */
  const setQuotationMode = useCallback((on: boolean) => {
    patchActive((d) => {
      if (on === (d.kind === 'quotation')) return d;
      if (!on) {
        // A quotation being changed, turned into a bill: the bill made from it, as Make bill does.
        const { kind: _k, editsQuotation, ...rest } = d;
        return editsQuotation ? { ...rest, fromQuotation: editsQuotation } : rest;
      }
      // Nothing is paid on a quotation and no balance prints: those belong to a sale. A bill made
      // from a quotation, turned back, changes that quotation rather than making another.
      const back = d.editsQuotation ?? d.fromQuotation;
      return { ...d, kind: 'quotation', paidInput: '', digitalInput: '', printBalance: false, balanceOut: undefined, fromQuotation: undefined, ...(back ? { editsQuotation: back } : {}) };
    });
  }, [patchActive]);

  const editQuotation = useCallback(async (q: Quotation): Promise<boolean> => {
    // Already open for changing: that tab.
    const open = parked.list.find((d) => d.kind === 'quotation' && d.editsQuotation === q.no);
    if (open) {
      setParked((prev) => ({ ...prev, activeId: open.id }));
      return true;
    }
    if (parked.list.length >= MAX_PARKED) return false;
    let who: Customer | null = null;
    if (q.customer?.id) {
      try { who = (await api.getCustomer(q.customer.id)).customer; } catch { /* removed since */ }
    }
    // In full, as saved now: a list's copy comes without its handwriting.
    let full = q;
    try { full = await api.getQuotation(q.no); } catch { if (q.lines.some((l) => l.hasInk)) throw new Error('offline'); }
    setParked((prev) => {
      if (prev.list.length >= MAX_PARKED) return prev;
      const fresh: Draft = {
        ...emptyDraft(nextLineId('bill')),
        lines: full.lines.map((l) => {
          const { hasInk: _h, ...rest } = l;
          // A typed line shows as typed: one saved without its mode would open as a writing pad.
          const typed = !rest.lastMode && !(rest.ink && rest.ink.strokes.length) && (rest.nameKn.trim() || rest.nameEn.trim());
          return { ...rest, ...(typed ? { lastMode: 'text' as const } : {}) };
        }),
        customer: who,
        typed: who || !full.customer ? { name: '', nameKn: '', phone: '' }
          : { name: full.customer.name, nameKn: full.customer.nameKn ?? '', phone: full.customer.phone },
        note: full.note ?? '',
        ...(full.hideNames ? { hideNames: true } : {}),
        kind: 'quotation',
        editsQuotation: full.no,
      };
      return { list: [...prev.list, fresh], activeId: fresh.id };
    });
    return true;
  }, [parked.list]);

  /**
   * Another device's open bill, carried on with here as a new tab (build 111): its lines (new ids),
   * who it is for -- the customer read again, with what they owe now -- and what was typed.
   */
  const openLiveDraft = useCallback(async (live: LiveDraft): Promise<boolean> => {
    if (parked.list.length >= MAX_PARKED) return false;
    let who: Customer | null = null;
    let balanceAt: string | null = null;
    if (live.customer?.id) {
      try {
        const got = await api.getCustomer(live.customer.id);
        who = got.customer;
        balanceAt = got.balanceAt;
      } catch { /* removed since: the bill goes on without a customer */ }
    }
    setParked((prev) => {
      if (prev.list.length >= MAX_PARKED) return prev;
      const fresh: Draft = {
        ...emptyDraft(nextLineId('bill')),
        lines: live.lines.map((l) => ({ ...l, itemId: nextLineId() })),
        customer: who,
        customerBalanceAt: balanceAt,
        typed: who ? { name: '', nameKn: '', phone: '' } : live.typed,
        paidInput: live.paidInput ?? '',
        ...(live.digitalInput ? { digitalInput: live.digitalInput } : {}),
        ...(live.balanceOut ? { balanceOut: true } : {}),
        note: live.note ?? '',
        ...(live.hideNames ? { hideNames: true } : {}),
        ...(live.kind === 'quotation' ? { kind: 'quotation' as const } : {}),
      };
      return { list: [...prev.list, groupRef.current ? groupDraft(fresh) : fresh], activeId: fresh.id };
    });
    return true;
  }, [parked.list.length]);

  const billFromQuotation = useCallback(async (q: Quotation): Promise<boolean> => {
    if (parked.list.length >= MAX_PARKED) return false;
    // The tab holds a whole customer, with what they owe now; the quotation only a copy of who.
    let who: Customer | null = null;
    let balanceAt: string | null = null;
    if (q.customer?.id) {
      try {
        const got = await api.getCustomer(q.customer.id);
        who = got.customer;
        balanceAt = got.balanceAt;
      } catch { /* removed since: the bill goes without a customer, as any can */ }
    }
    const full = q.lines.some((l) => l.hasInk) ? await api.getQuotation(q.no) : q;
    setParked((prev) => {
      if (prev.list.length >= MAX_PARKED) return prev;
      const fresh: Draft = {
        ...emptyDraft(nextLineId('bill')),
        // New line ids: the slip keys its lines by them, and stock's ticks are per line.
        lines: full.lines.map((l) => {
          // `given` kept: what was ticked on the quotation is still ticked on the bill.
          const { hasInk: _h, ...rest } = l;
          // A typed line shows as typed: one saved without its mode would open as a writing pad.
          const typed = !rest.lastMode && !(rest.ink && rest.ink.strokes.length) && (rest.nameKn.trim() || rest.nameEn.trim());
          return { ...rest, itemId: nextLineId(), ...(typed ? { lastMode: 'text' as const } : {}) };
        }),
        customer: who,
        customerBalanceAt: balanceAt,
        typed: who ? { name: '', nameKn: '', phone: '' } : { name: q.customer?.name ?? '', nameKn: q.customer?.nameKn ?? '', phone: q.customer?.phone ?? '' },
        note: full.note ?? '',
        ...(full.hideNames ? { hideNames: true } : {}),
        fromQuotation: q.no,
      };
      return { list: [...prev.list, groupRef.current ? groupDraft(fresh) : fresh], activeId: fresh.id };
    });
    return true;
  }, [parked.list.length]);

  const editBill = useCallback(async (b: Bill): Promise<boolean> => {
    // Already open for editing: that tab.
    const open = parked.list.find((d) => d.editsBill?.no === b.no);
    if (open) {
      setParked((prev) => ({ ...prev, activeId: open.id }));
      return true;
    }
    if (parked.list.length >= MAX_PARKED) return false;
    // In full: a list's copy comes without its handwriting.
    let full = b;
    try { full = await api.getBill(b.no); } catch { /* the copy in hand */ }
    let who: Customer | null = null;
    if (full.customer?.id) {
      try { who = (await api.getCustomer(full.customer.id)).customer; } catch { /* removed since */ }
    }
    // Paid in full stays "in full", so editing the lines moves the payment with them -- on a walk-in
    // bill. A customer's blank Paid box means nothing paid (build 105), so theirs keeps its figure.
    const inFull = !who && round2(full.paid) === round2(full.total - (full.advance ?? 0));
    setParked((prev) => {
      if (prev.list.length >= MAX_PARKED) return prev;
      const fresh: Draft = {
        ...emptyDraft(nextLineId('bill')),
        // The saved line ids kept: stock knows the bill's lines by them.
        lines: full.lines.map((l) => {
          const { hasInk: _h, ...rest } = l as BillLine & { hasInk?: boolean };
          const typed = !rest.lastMode && !(rest.ink && rest.ink.strokes.length) && (rest.nameKn.trim() || rest.nameEn.trim());
          return { ...rest, ...(typed ? { lastMode: 'text' as const } : {}) };
        }),
        customer: who,
        customerBalanceAt: who ? (full.previousBalanceAt ?? null) : null,
        typed: who || !full.customer ? { name: '', nameKn: '', phone: '' }
          : { name: full.customer.name, nameKn: full.customer.nameKn ?? '', phone: full.customer.phone },
        note: full.note ?? '',
        ...(full.hideNames ? { hideNames: true } : {}),
        paidInput: inFull ? '' : String(full.paid),
        ...(full.digital ? { digitalInput: inFull && full.digital === full.paid ? ALL_DIGITAL : String(full.digital) } : {}),
        printBalance: full.showBalance,
        ...(full.balanceOut ? { balanceOut: true } : {}),
        editsBill: {
          no: full.no,
          at: full.at,
          ...(full.customer?.id ? { customerId: full.customer.id } : {}),
          previousBalance: full.previousBalance ?? 0,
          previousBalanceAt: full.previousBalanceAt ?? null,
        },
      };
      return { list: [...prev.list, fresh], activeId: fresh.id };
    });
    return true;
  }, [parked.list]);

  const setEditDate = useCallback((text: string) => {
    patchActive((d) => (d.editsBill ? { ...d, editsBill: { ...d.editsBill, dateText: text } } : d));
  }, [patchActive]);

  const billForCustomer = useCallback(async (c: Customer): Promise<boolean> => {
    const reuse = isDraftEmpty(active) && active.kind !== 'quotation' && active.fromQuotation == null;
    if (!reuse && parked.list.length >= MAX_PARKED) return false;
    // Fresh figures and the date their balance was last added to, for the slip; the profile's copy will do.
    let who = c;
    let balanceAt: string | null = owedSince(c);
    try {
      const got = await api.getCustomer(c.id);
      who = got.customer;
      balanceAt = got.balanceAt;
    } catch { /* offline: the profile's copy is enough to start the bill */ }
    const theirs = (d: Draft): Draft => ({
      ...d,
      customer: who,
      customerBalanceAt: balanceAt,
      typed: { name: '', nameKn: '', phone: '' },
      paidInput: '',
      digitalInput: '',
      printBalance: false,
      balanceOut: undefined,
    });
    setParked((prev) => {
      if (reuse && prev.list.some((d) => d.id === prev.activeId)) {
        return { ...prev, list: prev.list.map((d) => (d.id === prev.activeId ? theirs(d) : d)) };
      }
      if (prev.list.length >= MAX_PARKED) return prev;
      const fresh = theirs(emptyDraft(nextLineId('bill')));
      return { list: [...prev.list, fresh], activeId: fresh.id };
    });
    return true;
  }, [active, parked.list.length]);

  const newBill = useCallback(() => {
    setParked((prev) => {
      if (prev.list.length >= MAX_PARKED) return prev;
      const fresh = emptyDraft(nextLineId('bill'));
      return { list: [...prev.list, fresh], activeId: fresh.id };
    });
  }, []);

  const switchBill = useCallback((id: string) => {
    setParked((prev) => (prev.list.some((d) => d.id === id) ? { ...prev, activeId: id } : prev));
  }, []);

  const closeBill = useCallback((id: string) => {
    setParked((prev) => {
      const nextActive = afterClosing(prev.list, id, prev.activeId);
      const list = closeDraft(prev.list, id, nextLineId('bill'));
      return { list, activeId: list.some((d) => d.id === nextActive) ? nextActive : list[0]!.id };
    });
  }, []);


  const signOut = useCallback(() => {
    setToken(null);
    setSignedIn(false);
    resetDraft();
  }, [resetDraft]);

  const addItemToCart = useCallback((item: Item, qty = 1) => {
    setCart((prev) => {
      // Handwritten lines are never merged: two of them are two different things written.
      const at = prev.findIndex((l) => l.itemId === item.id && l.rate === item.rate && !l.ink);
      if (at >= 0) {
        const next = [...prev];
        const existing = next[at]!;
        next[at] = { ...existing, qty: existing.qty + qty };
        return next;
      }
      return [...prev, { itemId: item.id, nameKn: item.nameKn, nameEn: item.nameEn, qty, rate: item.rate }];
    });
  }, []);

  const addCalcLine = useCallback(({ id, rate, qty }: { id: string; rate: number; qty: number }) => {
    setCart((prev) => {
      // On the bill already: the item being typed, its rate and quantity following the keys.
      const at = prev.findIndex((l) => l.itemId === id);
      if (at >= 0) {
        const old = prev[at]!;
        if (old.rate === rate && old.qty === qty) return prev;
        const next = [...prev];
        next[at] = { ...old, rate, qty };
        return next;
      }
      const line: BillLine = { itemId: id, nameKn: '', nameEn: '', qty, rate, lastMode: 'text' };
      const last = prev[prev.length - 1];
      // Above the blank line at the foot, so that one stays the next to write on.
      return last && !lineHasSomething(last) ? [...prev.slice(0, -1), line, last] : [...prev, line];
    });
  }, []);

  const dropCalcLine = useCallback((id: string) => {
    setCart((prev) => (prev.some((l) => l.itemId === id) ? prev.filter((l) => l.itemId !== id) : prev));
  }, []);

  const addLooseLine = useCallback(({ name, ink, rate, qty }: { name?: string; ink?: Ink | null; rate: number; qty: number }) => {
    const trimmed = (name ?? '').trim();
    setCart((prev) => [
      ...prev,
      {
        itemId: nextLineId('loose'),
        nameKn: trimmed,
        nameEn: trimmed,
        ...(ink && ink.strokes.length > 0 ? { ink } : {}),
        qty,
        rate,
      },
    ]);
  }, []);

  const setLineQty = useCallback((index: number, qty: number) => {
    setCart((prev) => {
      if (qty <= 0) return prev.filter((_, i) => i !== index);
      const next = [...prev];
      const existing = next[index];
      if (!existing) return prev;
      next[index] = { ...existing, qty };
      groupWait.touch(existing.itemId, Date.now());
      return next;
    });
  }, []);

  /** Replace what was written on one line of the slip. */
  const setLineInk = useCallback((index: number, ink: Ink | null) => {
    setCart((prev) => {
      const next = [...prev];
      const existing = next[index];
      if (!existing) return prev;
      const { ink: _drop, ...rest } = existing;
      // Writing something makes writing the line's last-used way; clearing it does not.
      next[index] = ink && ink.strokes.length > 0 ? { ...rest, ink, lastMode: 'ink' } : rest;
      return next;
    });
  }, []);

  const setLineSale = useCallback((index: number, qty: number, rate: number) => {
    setCart((prev) => {
      const existing = prev[index];
      if (!existing || !(qty > 0) || (existing.qty === qty && existing.rate === rate)) return prev;
      const next = [...prev];
      next[index] = { ...existing, qty, rate };
      groupWait.touch(existing.itemId, Date.now());
      return next;
    });
  }, []);

  const setLineTotal = useCallback((index: number, total: number) => {
    setCart((prev) => {
      const next = [...prev];
      const existing = next[index];
      if (!existing) return prev;
      const qty = existing.qty > 0 ? existing.qty : 1;
      next[index] = { ...existing, qty, rate: rateForTotal(total, qty) };
      groupWait.touch(existing.itemId, Date.now());
      return next;
    });
  }, []);

  /** The item's name, typed rather than written. Kannada goes in the same box as English. */
  const setLineName = useCallback((index: number, name: string) => {
    setCart((prev) => {
      const next = [...prev];
      const existing = next[index];
      if (!existing || existing.nameKn === name) return prev;
      /*
       * Typing over an item picked from stock lets go of it: the unit and stock's id named that
       * item, and what is in the box now is something else. The rate stays -- it is the
       * shopkeeper's to change, and clearing it would be a surprise.
       */
      const { unit: _unit, stockItemId: _stock, category: _cat, ...plain } = existing;
      const base = existing.stockItemId ? { ...plain, nameEn: '' } : existing;
      // Typing something makes typing the line's last-used way, so that is what prints.
      next[index] = name.trim() ? { ...base, nameKn: name, lastMode: 'text' } : { ...base, nameKn: name };
      return next;
    });
  }, []);

  /** Handed over, as against merely listed. */
  /*
   * More lines of writing for one item, as a long item carries on to the next line on paper.
   * Each added strip is an empty Ink in `moreInk` until something is written on it; empty ones
   * are dropped before a bill is saved, so an added strip nobody used prints nothing.
   */
  const updateLine = useCallback((index: number, fn: (l: BillLine) => BillLine) => {
    setCart((prev) => {
      const existing = prev[index];
      if (!existing) return prev;
      const changed = fn(existing);
      if (changed === existing) return prev;
      const next = [...prev];
      next[index] = changed;
      return next;
    });
  }, []);

  const addLineStrip = useCallback((index: number) => {
    updateLine(index, (l) => {
      const more = l.moreInk ?? [];
      if (more.length >= 2) return l;
      return { ...l, moreInk: [...more, { w: 0, h: 0, strokes: [] }] };
    });
  }, [updateLine]);

  const removeLineStrip = useCallback((index: number, strip: number) => {
    updateLine(index, (l) => {
      const more = (l.moreInk ?? []).filter((_, i) => i !== strip);
      const { moreInk: _drop, ...rest } = l;
      return more.length ? { ...rest, moreInk: more } : rest;
    });
  }, [updateLine]);

  const setLineMoreInk = useCallback((index: number, strip: number, ink: Ink | null) => {
    updateLine(index, (l) => {
      const more = [...(l.moreInk ?? [])];
      if (strip >= more.length) return l;
      more[strip] = ink ?? { w: 0, h: 0, strokes: [] };
      return { ...l, moreInk: more, ...(ink && ink.strokes.length ? { lastMode: 'ink' as const } : {}) };
    });
  }, [updateLine]);


  /*
   * The tick, and when it moved. Stock's workers tick the same lines from the racks, and when
   * the two disagree the later change wins -- so every change here is stamped.
   */
  const setLineGiven = useCallback((index: number, given: boolean) => {
    patchActive((d) => {
      const existing = d.lines[index];
      if (!existing || (existing.given ?? false) === given) return d;
      const lines = [...d.lines];
      lines[index] = { ...existing, given };
      return { ...d, lines, givenAt: { ...d.givenAt, [existing.itemId]: Date.now() } };
    });
  }, [patchActive]);

  /** Left off the printout and the WhatsApp text, still counted in the total and in stock. */
  const setLineHidden = useCallback((index: number, hidden: boolean) => {
    updateLine(index, (l) => {
      if ((l.hidden ?? false) === hidden) return l;
      if (hidden) return { ...l, hidden: true };
      const { hidden: _shown, ...rest } = l;
      return rest;
    });
  }, [updateLine]);

  /** Every line at once, for the common case where the whole bag went over the counter. */
  const setAllGiven = useCallback((given: boolean) => {
    patchActive((d) => {
      if (d.lines.every((l) => (l.given ?? false) === given)) return d;
      const now = Date.now();
      const givenAt = { ...d.givenAt };
      for (const l of d.lines) if ((l.given ?? false) !== given) givenAt[l.itemId] = now;
      return { ...d, lines: d.lines.map((l) => ({ ...l, given })), givenAt };
    });
  }, [patchActive]);

  /**
   * An item picked from the stock app's suggestions: both names, the unit and stock's price.
   * Typing over the name afterwards lets go of the pick -- see setLineName.
   */
  /*
   * A stock item brings its category, and the line then goes beside the others of that category, a
   * few seconds later (GroupWait): only when its category is new to it, so a unit change or the same
   * item again never moves it. A pick with no stock id (NOS) drops the category, and never moves.
   * Callers do anything else they do to this line BY INDEX before this, never after, and find it by
   * itemId from then on: once it moves, the index is another line's.
   */
  const pickStockItem = useCallback((index: number, pick: StockPick) => {
    patchActive((d) => {
      const l = d.lines[index];
      if (!l) return d;
      const { stockItemId: _old, category: before, ...rest } = l;
      const category = pick.stockItemId && pick.category ? pick.category.trim() : '';
      const lines = [...d.lines];
      lines[index] = {
        ...rest,
        nameEn: pick.nameEn,
        nameKn: pick.nameKn,
        unit: pick.unit,
        ...(pick.stockItemId ? { stockItemId: pick.stockItemId } : {}),
        ...(category ? { category } : {}),
        rate: pick.rate,
        lastMode: 'text',
      };
      /*
       * It stays where it is for now (build 122): the quantity comes next. groupWhenDue then groups the
       * whole bill, not only this line (build 117), so lines there before Group by was on, or brought
       * from a quotation or another device, join their groups too. The same item again, or its unit
       * changed, is in its group already.
       */
      if (category && categoryKey(category) !== categoryKey(before)) groupWait.pick(l.itemId, Date.now());
      else groupWait.touch(l.itemId, Date.now());
      return { ...d, lines };
    });
  }, [patchActive, groupWait]);

  /** An empty line at the foot of the slip, so there is always somewhere to write next. */
  const addBlankLine = useCallback(() => {
    setCart((prev) => [
      ...prev,
      { itemId: nextLineId(), nameKn: '', nameEn: '', qty: 1, rate: 0 },
    ]);
  }, []);

  const setLineRate = useCallback((index: number, rate: number) => {
    setCart((prev) => {
      const next = [...prev];
      const existing = next[index];
      if (!existing) return prev;
      next[index] = { ...existing, rate };
      groupWait.touch(existing.itemId, Date.now());
      return next;
    });
  }, []);

  const removeLine = useCallback((index: number) => {
    setCart((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const clearCart = useCallback(() => resetDraft(), [resetDraft]);

  const commitBill = useCallback(
    async (options: CommitOptions = {}) => {
      // The slip always carries one empty line so there is somewhere to write next. It is
      // scaffolding, not something the customer bought, so it never reaches the printer.
      // An added line of writing nobody wrote on is an empty strip, which the server rightly
      // refuses as ink -- so it is dropped here, and the bill saves.
      const lines = linesForPaper(cart).filter(lineHasSomething).map((l) => {
        if (!l.moreInk) return l;
        const { moreInk, ...rest } = l;
        const used = moreInk.filter((i) => i.strokes.length > 0);
        return used.length ? { ...rest, moreInk: used } : rest;
      });
      if (lines.length === 0) throw new Error(t('bill.nothingYet'));
      const billTo = options.customer !== undefined ? options.customer : customer;
      if (active.kind === 'quotation') {
        // A quotation: its own numbers, nothing paid, nothing in the day's takings or the
        // customer's figures. Handed back bill-shaped (kind 'quotation') so the same printer,
        // preview and share code draws it, headed QUOTATION.
        const payload = {
          lines,
          ...(billTo ? { customerId: billTo.id } : {}),
          ...(hideNames ? { hideNames: true } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
          clientId: active.draftId,
        };
        let q: Quotation;
        if (active.editsQuotation) {
          // Changed in place: the same number. Sending it twice only changes it twice to the same.
          const { clientId: _id, ...changes } = payload;
          try {
            q = await api.updateQuotation(active.editsQuotation, changes);
          } catch (e) {
            if (!(e instanceof ApiError) || e.status !== 0) throw e;
            q = await api.updateQuotation(active.editsQuotation, changes);
          }
        } else {
          try {
            q = await api.createQuotation(payload);
          } catch (e) {
            if (!(e instanceof ApiError) || e.status !== 0) throw e;
            q = await api.createQuotation(payload);
          }
        }
        setParked((prev) => closeSaved(prev, active, nextLineId('bill')));
        return quotationAsBill(q);
      }
      if (active.editsBill) {
        // A saved bill edited: the same number, the figures redone on the server.
        // A date typed in the box: refused here if it is not one, or later than now.
        const when = editedBillDate(active.editsBill.at, active.editsBill.dateText);
        if (!when.ok) throw new Error(t('bill.editDateBad'));
        const edited = await api.updateBill(active.editsBill.no, {
          ...(when.at ? { at: when.at } : {}),
          lines,
          ...(billTo ? { customerId: billTo.id } : {}),
          ...(options.paid == null ? {} : { paid: options.paid }),
          ...(options.digital == null ? {} : { digital: options.digital }),
          showBalance: Boolean(options.showBalance && billTo),
          ...(options.balanceOut && billTo ? { balanceOut: true } : {}),
          ...(hideNames ? { hideNames: true } : {}),
          ...(note.trim() ? { note: note.trim() } : {}),
        });
        setParked((prev) => closeSaved(prev, active, nextLineId('bill')));
        setBills((prev) => prev.map((b) => (b.no === edited.no ? edited : b)));
        void api.today().then(setToday).catch(() => undefined);
        return edited;
      }
      const payload = {
        lines,
        ...(billTo ? { customerId: billTo.id } : {}),
        ...(options.paid == null ? {} : { paid: options.paid }),
        ...(options.digital == null ? {} : { digital: options.digital }),
        showBalance: Boolean(options.showBalance && billTo),
        ...(options.balanceOut && billTo ? { balanceOut: true } : {}),
        ...(hideNames ? { hideNames: true } : {}),
        ...(note.trim() ? { note: note.trim() } : {}),
        // So stock can swap the live draft on its worker screen for this bill, ticks and all.
        ...(stockOn ? { draftId: active.draftId } : {}),
        // This bill's own id. The server answers a second save carrying it with the first bill,
        // so a retry -- here, or the shopkeeper tapping again -- never records it twice.
        clientId: active.draftId,
        // Opened from a quotation by "Make bill": the server marks that one billed.
        ...(active.fromQuotation ? { fromQuotation: active.fromQuotation } : {}),
      };
      let bill: Bill;
      try {
        bill = await api.createBill(payload);
      } catch (e) {
        // No answer is not "not saved": the server may have saved it and the answer got lost.
        // One more try, same id -- it either saves now or hands back the bill already saved.
        if (!(e instanceof ApiError) || e.status !== 0) throw e;
        bill = await api.createBill(payload);
      }
      stockSaved.current.add(active.draftId);
      stockSent.current.delete(active.draftId);
      /*
       * A printed bill leaves the stack. When it was the only one, the slip is simply cleared --
       * there has to be something to write on. With others parked, closing takes the shopkeeper
       * back to one of those, which is where they were going anyway.
       */
      setParked((prev) => closeSaved(prev, active, nextLineId('bill')));
      setBills((prev) => [bill, ...prev].slice(0, 100));
      const came = moneyIn([bill], []);
      setToday((prev) => ({
        count: prev.count + 1,
        total: round2(prev.total + bill.total),
        ...(prev.cash == null ? {} : { cash: round2(prev.cash + came.cash), digital: round2((prev.digital ?? 0) + came.digital) }),
      }));
      // A customer who just bought something is no longer overdue a nudge.
      if (bill.customer) setInactive((prev) => prev.filter((c) => c.id !== bill.customer?.id));
      return bill;
    },
    [cart, customer, note, hideNames, resetDraft, t, stockOn, active, linesForPaper],
  );

  const setBillHideNames = useCallback(async (no: number, hide: boolean) => {
    const saved = await api.setBillHideNames(no, hide);
    // Only the flag, so a lite bill in the list stays lite.
    setBills((prev) => prev.map((b) => {
      if (b.no !== no) return b;
      const { hideNames: _old, ...rest } = b;
      return saved.hideNames ? { ...rest, hideNames: true } : rest;
    }));
    return saved;
  }, []);

  const saveCustomer = useCallback(async (input: {
    id?: string; name: string; nameKn?: string; phone: string; address?: string; notes?: string;
  }) => {
    const saved = await api.saveCustomer(input);
    setCustomer(saved);
    return saved;
  }, []);



  // Only the quiet customers not dismissed: the notice and the badge both count these.
  const inactive = useMemo(() => visibleInactive(inactiveAll, settings.dismissedInactive), [inactiveAll, settings.dismissedInactive]);
  const dismissInactiveNow = useCallback(async (ids: string[]) => {
    const dismissedInactive = dismissInactive(settings.dismissedInactive, ids, inactiveAll.map((c) => c.id));
    setSettings((s) => ({ ...s, dismissedInactive }));
    try {
      setSettings(await api.updateSettings({ dismissedInactive }));
    } catch {
      // Offline: hidden on this device for now; the next dismissal saves the whole map again.
    }
  }, [settings.dismissedInactive, inactiveAll]);

  const saveSettings = useCallback(async (patch: Partial<Settings>) => {
    const next = await api.updateSettings(patch);
    setSettings(next);
    // The nudge list depends on the window, so it has to be recomputed when that changes.
    if (patch.inactiveAfterDays != null) void refreshInactive();
  }, [refreshInactive]);

  // What the bill will be saved at, shown live: billing's own rounding step on the lines' sum.
  // Each line rounded on billing's step and the total their sum: nothing left over to round.
  const roundedCart = billTotal(roundLines(cart, settings.roundTo ?? 0));

  const value = useMemo<Shop>(
    () => ({
      ready, signedIn, offline, loadState, refresh, settings, bills, today, cart,
      cartTotal: roundedCart, cartRoundOff: 0, setLineHidden,
      customer, inactive, dismissInactive: dismissInactiveNow, paidInput, digitalInput, balanceOut, setBalanceOut, lineBox, linesForPaper, printBalance, note, hideNames, setHideNames, calcOn, setCalcOn, groupOn, setGroupOn, quoteOnly, setQuoteOnly, setBillHideNames,
      lang, t, receiptLabels,
      signIn, signOut, reload, refreshInactive,
      addItemToCart, addLooseLine, addCalcLine, dropCalcLine, setLineQty, setLineInk, addBlankLine, setLineRate, setLineTotal, setLineSale, removeLine, clearCart, commitBill,
      setLineName, setLineGiven, addLineStrip, removeLineStrip, setLineMoreInk, setAllGiven,
      stockOn, pickStockItem,
      drafts: parked.list, activeDraftId: parked.activeId, newBill, switchBill, closeBill,
      quotationMode, setQuotationMode, fromQuotation, billFromQuotation, openLiveDraft, editQuotation, editingQuotation, billForCustomer, editing, editBill, setEditDate,
      customerBalanceAt, setCustomer, saveCustomer, setPay, setPrintBalance, setNote,
      customerDraft, setCustomerDraft,
      saveSettings, forgetEverything, dataVersion,
    }),
    [
      ready, signedIn, offline, loadState, refresh, settings, bills, today, cart, customer, inactive, dismissInactiveNow,
      paidInput, digitalInput, balanceOut, setBalanceOut, lineBox, linesForPaper, printBalance, note, hideNames, setHideNames, calcOn, setCalcOn, groupOn, setGroupOn, quoteOnly, setQuoteOnly, setBillHideNames, lang, t, receiptLabels,
      signIn, signOut, reload, refreshInactive,
      addItemToCart, addLooseLine, addCalcLine, dropCalcLine, setLineQty, setLineInk, addBlankLine, setLineRate, setLineTotal, setLineSale, removeLine, clearCart, commitBill,
      setLineName, setLineGiven, setLineHidden, addLineStrip, removeLineStrip, setLineMoreInk, setAllGiven,
      stockOn, pickStockItem,
      parked, newBill, switchBill, closeBill,
      quotationMode, setQuotationMode, fromQuotation, billFromQuotation, openLiveDraft, editQuotation, editingQuotation, billForCustomer, editing, editBill, setEditDate,
      customerBalanceAt, setCustomer, saveCustomer, setPrintBalance, setNote, customerDraft,
      saveSettings, forgetEverything, dataVersion,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** Reload every 60 s while the page using this (History, Bill) is open and the tab is in view. */
export function useKeepFresh(active = true): void {
  const shop = useContext(Ctx);
  const refresh = shop?.refresh;
  const on = active && !!shop?.signedIn;
  useEffect(() => {
    if (!on || !refresh) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void refresh();
    }, SCREEN_REFRESH_MS);
    return () => clearInterval(timer);
  }, [on, refresh]);
}

export function useShop(): Shop {
  const shop = useContext(Ctx);
  if (!shop) throw new Error('useShop must be used inside ShopProvider');
  return shop;
}
