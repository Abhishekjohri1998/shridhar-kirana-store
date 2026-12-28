import {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import { AppState } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  lineHasSomething, groupDraft, groupLinesByCategory, categoryKey, GroupWait, ungroupDraft, PAGE_SIZE,
  DEFAULT_SETTINGS, MAX_PARKED, afterClosing, billTotal, closeDraft, closeSaved, dateBalances, owedSince, undatedCustomers, moneyIn, ALL_DIGITAL, emptyDraft, isDraftEmpty, makeT,
  nextLineId, receiptLabelsFor, receiptLangOf, editedBillDate, type EditTarget, reviveDraft, round2, rateForTotal, draftForStock, parkedToTell, mergeStockTicks,
  coldStart, acceptStockToken, tokenState,
  LINK_RETRY_MS, createLinkWatch, retryDelay, msUntilMidnight, SCREEN_REFRESH_MS, BOOK_STAMP_MS, type LoadState, roundLines, shouldAutoHide, visibleInactive, dismissInactive,
  type Bill, type BillLine, type Customer, type Draft, type Ink, type Item, type Lang, type PersonRole,
  type ReceiptLabels, type Settings, type T, type TodaySummary, type Quotation, quotationAsBill, type LiveDraft,
} from '@shridhar/shared';

/** What a stock suggestion fills a line with. */
/** A line filled from stock, or -- with no stockItemId -- a typed name stock does not know, in NOS. */
/** This device's switches (build 115). */
const GROUP_KEY = 'shridhar.groupByCategory';
const QUOTE_ONLY_KEY = 'shridhar.quoteOnly';

export type StockPick = { nameEn: string; nameKn: string; unit: string; stockItemId?: string; rate: number; category?: string };
import {
  ApiError, api, checkStoredPin, onLink, forgetPin, getBaseUrl, getToken, loadPerson, loadStoredConfig,
  markStockSignOut, rememberPin, savePerson, saveStockToken, setServerUrl, setToken,
  type CustomerInput, type StoredPerson,
} from './api';

/**
 * Whether somebody has signed in since this app was opened. Kept outside React: if Android remakes
 * the screen while the app stays open (a keyboard or scanner connecting used to), everything below
 * starts over, and it must not ask for the PIN again. A new process starts at false and does.
 */
let signedInSinceOpened = false;

const CACHE_KEY = 'shridhar.cache';
/* One key per parked bill, and a small index saying which exist and which is showing.
 *
 * Per bill rather than one blob because handwriting is the bulk of it -- a written line is a few
 * kilobytes of stroke coordinates, and a long bill runs to a hundred and more. Small keys keep
 * each write cheap and stop one enormous bill taking the others down with it if storage is full. */
const DRAFTS_KEY = 'shridhar.drafts';
const DRAFT_KEY = 'shridhar.draft.';

type Parked = { list: Draft[]; activeId: string };

async function readParked(): Promise<Parked | null> {
  try {
    const raw = await AsyncStorage.getItem(DRAFTS_KEY);
    if (!raw) return null;
    const index = JSON.parse(raw) as { ids: string[]; activeId: string };
    const pairs = await AsyncStorage.multiGet(index.ids.map((id) => DRAFT_KEY + id));
    const list = pairs
      .map(([, value]) => (value ? reviveDraft(JSON.parse(value) as Draft) : null))
      .filter((d): d is Draft => d != null);
    if (list.length === 0) return null;
    return { list, activeId: list.some((d) => d.id === index.activeId) ? index.activeId : list[0]!.id };
  } catch {
    return null;
  }
}

/*
 * The open bills already written as they are now (build 115). A bill changes by being replaced, so
 * one still in here is unchanged and is not written again: writing every open bill, handwriting and
 * all, a second after any change made the tablet stall while a long bill was being written.
 */
const writtenDrafts = new WeakSet<Draft>();
let writtenIds = '';

async function writeParked(parked: Parked): Promise<void> {
  try {
    const ids = parked.list.map((d) => d.id);
    const changed = parked.list.filter((d) => !writtenDrafts.has(d));
    await AsyncStorage.multiSet([
      [DRAFTS_KEY, JSON.stringify({ ids, activeId: parked.activeId })],
      ...changed.map((d) => [DRAFT_KEY + d.id, JSON.stringify(d)] as [string, string]),
    ]);
    for (const d of changed) writtenDrafts.add(d);
    // Bills that have been printed or closed since the last write: looked for only when the list
    // of open bills itself changed.
    const idKey = ids.join(',');
    if (idKey !== writtenIds) {
      const keys = await AsyncStorage.getAllKeys();
      const stale = keys.filter(
        (k) => k.startsWith(DRAFT_KEY) && !ids.includes(k.slice(DRAFT_KEY.length)),
      );
      if (stale.length > 0) await AsyncStorage.multiRemove(stale);
      writtenIds = idKey;
    }
  } catch {
    // Storage full or unavailable. A parked bill will not survive a restart; the one on screen
    // is untouched, which is the part that matters.
  }
}


/** Settings, plus the last bills and today that loaded, so a failed reload never shows an empty book. */
type Cache = { settings: Settings; bills?: Bill[]; today?: TodaySummary };

/**
 * `customer` overrides whoever is attached in state.
 *
 * A customer saved moments earlier is not visible here yet: this callback closed over the old
 * value, and React has not re-rendered. Passing the fresh one is the only reliable way to bill
 * someone who was attached in the same click.
 */
export type CommitOptions = { paid?: number; digital?: number; showBalance?: boolean; balanceOut?: boolean; customer?: Customer | null };

type Shop = {
  /** False until the saved address and session have been read off the device. */
  ready: boolean;
  serverUrl: string;
  signedIn: boolean;
  /** Signed in, but the PIN has not been given since the app was last opened. */
  locked: boolean;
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
  customer: Customer | null;
  inactive: Customer[];
  /** Hide the "haven't come back" notice for these customers, on every device (build 71). */
  dismissInactive: (ids: string[]) => Promise<void>;
  paidInput: string;
  /** How much of what was paid came digitally, as typed (build 121); the rest is cash. */
  digitalInput: string;
  printBalance: boolean;
  /** Extra information about this sale, which prints under the totals. */
  note: string;

  lang: Lang;
  t: T;
  receiptLabels: ReceiptLabels;

  saveServerUrl: (url: string) => Promise<void>;
  signIn: (pin: string) => Promise<void>;
  /** Who signed in by phone and PIN; null for the shop PIN. */
  person: StoredPerson | null;
  /** The stock session that came with the person, handed to the Stock window. */
  stockToken: string | null;
  /** A shop worker or the godown: stock's screens only, no billing. */
  stockOnly: boolean;
  /** Sign in by personal phone and PIN, checked by the stock server. */
  signInPerson: (phone: string, pin: string) => Promise<PersonRole>;
  /** Back to the sign-in screen for somebody else. Parked bills stay. */
  switchUser: () => void;
  /** Whether the sign-in screen shows the shop PIN rather than phone + PIN. */
  pinMode: boolean;
  setPinMode: (on: boolean) => void;
  /** Let a signed-in session back in. Throws with a message if the PIN is wrong. */
  unlock: (pin: string) => Promise<void>;
  signOut: () => void;
  /** Keep a stock session the Stock window signed in with by itself. */
  keepStockToken: (token: unknown) => void;
  /**
   * A fresh stock session without a PIN, for the Stock window when its own is missing or over
   * (one sign-in for the whole app). Kept like any other; null when stock cannot give one now.
   */
  renewStockToken: () => Promise<string | null>;
  forgetServer: () => void;
  reload: () => Promise<void>;
  /**
   * Everything the server just erased, forgotten on this device too.
   *
   * `reload` refetches; this throws away. They are different jobs and the difference is what a
   * shopkeeper saw as "the customers are not getting deleted": the list on screen was the one
   * fetched at startup, and a parked bill still held a whole customer who no longer existed --
   * which is how a deleted customer got written back the next time that bill was saved.
   */
  forgetEverything: () => Promise<void>;
  /** Bumped when the books are emptied, so a screen holding its own list knows to fetch again. */
  dataVersion: number;
  refreshInactive: () => Promise<void>;
  /** Load bills, today and settings again now (Retry, pull to refresh). */
  refresh: () => Promise<void>;

  addItemToCart: (item: Item, qty?: number) => void;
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
  saveCustomer: (input: CustomerInput) => Promise<Customer>;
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
  const [ready, setReady] = useState(false);
  const [serverUrl, setServerUrlState] = useState('');
  const [signedIn, setSignedIn] = useState(false);
  /*
   * Locked until the PIN is given, and true to begin with.
   *
   * "Opened fresh" needs no AppState listener: this module is evaluated once per process, so a
   * warm resume keeps whatever the state was and a cold start begins here. Closing the app from
   * recents ends the process, which is exactly the case the shop asked about.
   *
   * It is not the same as being signed out. Signing out drops the token and resets the slip,
   * which would throw away a half-written bill someone parked before closing the app; locking
   * keeps the token, keeps the drafts, and only puts the screen behind the PIN.
   */
  /* APK 82: locked again on a cold start with a saved session (shared/src/session.ts coldStart
     decides). The start-up pass below sets it; an AppState resume never touches it. */
  const [locked, setLocked] = useState(false);
  const [person, setPerson] = useState<StoredPerson | null>(null);
  const [stockToken, setStockToken] = useState<string | null>(null);
  const [pinMode, setPinMode] = useState(false);
  const stockOnly = person != null && person.role !== 'admin' && stockToken != null;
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
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS);
  const [bills, setBills] = useState<Bill[]>([]);
  const [today, setToday] = useState<TodaySummary>({ count: 0, total: 0 });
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
    const first = emptyDraft(nextLineId('bill'));
    return { list: [first], activeId: first.id };
  });
  /** Held back until the saved bills have been read, so the first write cannot erase them. */
  const parkedLoaded = useRef(false);

  useEffect(() => {
    let alive = true;
    void readParked().then((saved) => {
      if (alive && saved) setParked(saved);
      parkedLoaded.current = true;
    });
    return () => { alive = false; };
  }, []);

  /*
   * Written a beat after the last change rather than on every pen stroke, which would be a write
   * every few milliseconds while somebody is writing. A crash between beats loses a second of the
   * bill on screen; today a crash loses the whole thing, so this is strictly better.
   */
  useEffect(() => {
    if (!parkedLoaded.current) return;
    const timer = setTimeout(() => void writeParked(parked), 1200);
    return () => clearTimeout(timer);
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
  const [groupOn, setGroupOnState] = useState(true);
  const [quoteOnly, setQuoteOnlyState] = useState(false);
  useEffect(() => {
    void AsyncStorage.multiGet([GROUP_KEY, QUOTE_ONLY_KEY]).then((pairs) => {
      setGroupOnState(pairs[0]?.[1] !== '0');
      setQuoteOnlyState(pairs[1]?.[1] === '1');
    }).catch(() => undefined);
  }, []);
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
    void AsyncStorage.setItem(GROUP_KEY, on ? '1' : '0').catch(() => undefined);
    setParked((prev) => {
      const list = prev.list.map((d) => (!on ? ungroupDraft(d) : d.editsBill && d.id !== prev.activeId ? d : groupDraft(d)));
      return list.every((d, i) => d === prev.list[i]) ? prev : { ...prev, list };
    });
  }, []);
  const setQuoteOnly = useCallback((on: boolean) => {
    setQuoteOnlyState(on);
    void AsyncStorage.setItem(QUOTE_ONLY_KEY, on ? '1' : '0').catch(() => undefined);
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

  const setPrintBalance = setPrintBalanceState;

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

  const refreshInactive = useCallback(async () => {
    try {
      const { customers } = await api.inactiveCustomers();
      setInactive(customers);
    } catch {
      // A missing nudge list is not worth interrupting billing over.
    }
  }, []);

  const loadEverything = useCallback(async () => {
    // A reload over a good list keeps saying ok; the list on screen stays while it runs.
    setLoadState((s) => (s === 'ok' ? 'ok' : 'loading'));
    let loadedSettings: Settings;
    let loadedBills: Bill[];
    let loadedToday: TodaySummary;
    try {
      [loadedSettings, loadedBills, loadedToday] = await Promise.all([
        api.getSettings(),
        api.listBills(PAGE_SIZE),
        api.today(),
      ]);
    } catch (e) {
      // Never "No bills yet" because of this: the last good list stays, and a retry is scheduled.
      failuresRef.current += 1;
      setLoadState('failed');
      setFailTick((n) => n + 1);
      throw e;
    }
    failuresRef.current = 0;
    setLoadState('ok');
    setSettings(loadedSettings);
    setBills(loadedBills);
    setToday(loadedToday);
    setSignedIn(true);
    try {
      await AsyncStorage.setItem(CACHE_KEY, JSON.stringify({ settings: loadedSettings, bills: loadedBills, today: loadedToday } satisfies Cache));
    } catch {
      /* cache is an optimisation */
    }
    void refreshInactive();
  }, [refreshInactive]);

  const reload = useCallback(async () => {
    if (!getBaseUrl() || getToken() == null) {
      setSignedIn(false);
      return;
    }
    try {
      await loadEverything();
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setSignedIn(false);
      /* the link watch has heard about it */
    }
  }, [loadEverything]);

  /*
   * Keeping the book fresh while the app sits open all day (the blank History of the client's
   * screenshot). Reload when the app comes back to the front, at local midnight so "Today" turns
   * over, and after a failed load on a 5 / 15 / 30 / 60 s backoff until it works. History and the
   * Bill screen add a 60 s reload while they show (useKeepFresh).
   */
  const busyRef = useRef(false);
  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    try { await reload(); } finally { busyRef.current = false; }
  }, [reload]);
  useEffect(() => {
    if (!signedIn) return;
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') void refresh(); });
    return () => sub.remove();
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
    // Coming back to the app is a good moment to try: the tablet may have slept through it.
    const sub = AppState.addEventListener('change', (state) => { if (state === 'active') knock(); });
    return () => { clearInterval(timer); sub.remove(); };
  }, [offline, reload]);

  const [dataVersion, setDataVersion] = useState(0);

  const forgetEverything = useCallback(async () => {
    // One empty bill, holding nobody. Parked drafts keep a Customer object of their own, and
    // after an erase that object refers to somebody the server has forgotten.
    const fresh = emptyDraft(nextLineId('bill'));
    setParked({ list: [fresh], activeId: fresh.id });
    try {
      const stale = await AsyncStorage.getAllKeys();
      await AsyncStorage.multiRemove([
        CACHE_KEY,
        DRAFTS_KEY,
        ...stale.filter((k) => k.startsWith(DRAFT_KEY)),
      ]);
    } catch {
      /* the cache is an optimisation; losing the removal is not worth failing the erase over */
    }
    setDataVersion((n) => n + 1);
    await reload();
  }, [reload]);

  /*
   * Another device changed the book (a bill, a customer, an erase): asked every few seconds for a
   * few bytes, and only then is everything loaded again, so every device follows within seconds
   * instead of on the next 60 s reload -- and the customer list, which had no reload at all,
   * follows too. An erase or restore elsewhere also drops what this device holds of the old book.
   */
  const stampRef = useRef<{ v: string; wipe: string } | null>(null);
  useEffect(() => {
    if (!signedIn) { stampRef.current = null; return; }
    let alive = true;
    let busy = false;
    const look = async () => {
      if (busy || AppState.currentState !== 'active') return;
      busy = true;
      try {
        const now = await api.stamp();
        const was = stampRef.current;
        stampRef.current = now;
        if (!alive || !was) return;
        if (now.wipe !== was.wipe && now.wipe.split('.')[0] === was.wipe.split('.')[0]) {
          await forgetEverything();
        } else if (now.v !== was.v) {
          setDataVersion((n) => n + 1);
          await refresh();
        }
      } catch {
        /* offline or an older server without /stamp: the 60 s reloads still run */
      } finally {
        busy = false;
      }
    };
    void look();
    const timer = setInterval(() => void look(), BOOK_STAMP_MS);
    return () => { alive = false; clearInterval(timer); };
  }, [signedIn, refresh, forgetEverything]);


  // One startup pass: the address and session live on the device, so both reads are async.
  useEffect(() => {
    let alive = true;
    (async () => {
      const stored = await loadStoredConfig();
      const who = await loadPerson();
      if (!alive) return;
      // One sign-in for everything (build 77): a saved session goes straight in, no PIN screen.
      const start = coldStart({
        token: stored.token,
        personRole: who.person?.role ?? null,
        stockToken: who.stockToken,
      }, Date.now());
      if (start.needSignIn && (stored.token || who.person)) {
        // A lapsed session: one trip to the sign-in screen. Stock's own saved session is left be.
        await setToken(null);
        await savePerson(null, null);
        stored.token = null;
      } else {
        setPerson(who.person);
        setStockToken(start.stockToken);
        // A new process with a saved session: sign in before anything (Stock included) shows.
        if (!signedInSinceOpened) setLocked(start.locked);
      }
      if (start.refreshBilling) {
        // Quietly, in the last week of the token: a fresh 30 days, or nothing changes.
        void api.refresh().then((r) => setToken(r.token)).catch(() => undefined);
      }
      if (!who.person && stored.token && !start.needSignIn) {
        // Signed in by shop PIN: a missing or ending stock session is renewed quietly, no PIN.
        const st = tokenState(who.stockToken, Date.now());
        if (st !== 'fresh') {
          void api.stockSession().then((r) => {
            const got = acceptStockToken(r.stockToken, Date.now());
            if (!got || !alive) return;
            void saveStockToken(got);
            setStockToken(got);
          }).catch(() => undefined);
        }
      }
      setServerUrlState(stored.baseUrl);
      // The cached settings let the slip draw with the shop's own name before the network answers.
      try {
        const raw = await AsyncStorage.getItem(CACHE_KEY);
        if (raw && alive) {
          const cache = JSON.parse(raw) as Cache;
          setSettings({ ...DEFAULT_SETTINGS, ...cache.settings });
          // The last good book, shown until (or instead of, if it fails) the first load.
          if (Array.isArray(cache.bills)) setBills(cache.bills);
          if (cache.today) setToday(cache.today);
        }
      } catch {
        /* no cache yet */
      }
      if (stored.baseUrl && stored.token) {
        setSignedIn(true);
        try {
          await loadEverything();
        } catch (e) {
          if (!alive) return;
          if (e instanceof ApiError && e.status === 401) setSignedIn(false);
          /* the link watch has heard about it */
        }
      }
      if (alive) setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, [loadEverything]);

  const inNow = signedIn || (person != null && person.role !== 'admin');
  useEffect(() => {
    if (ready) signedInSinceOpened = inNow && !locked;
  }, [ready, inNow, locked]);

  const saveServerUrl = useCallback(async (url: string) => {
    const saved = await setServerUrl(url);
    setServerUrlState(saved);
  }, []);

  const signIn = useCallback(
    async (pin: string) => {
      const { token, stockToken: st } = await api.login(pin);
      await setToken(token);
      await rememberPin(pin);
      // The shop PIN is nobody in particular; stock's session (when stock answered) is the shop admin's.
      const got = acceptStockToken(st, Date.now());
      await savePerson(null, got);
      if (got) await markStockSignOut(false);
      setPerson(null);
      setStockToken(got);
      setSignedIn(true);
      setLocked(false);
      await loadEverything();
    },
    [loadEverything],
  );

  /**
   * The PIN, checked on the device.
   *
   * Against the stored digest rather than the server, because the counter bills through power
   * cuts and dead links and a lock that needs the network is a lock that can shut the shop out
   * of its own till. An app upgraded from a build that predates the lock has nothing stored, so
   * that one case falls back to the server once and stores a digest on the way through.
   */
  const unlock = useCallback(async (pin: string) => {
    const known = await checkStoredPin(pin);
    // A person may have changed their PIN in stock since this device last saw it: the server
    // decides then, so the new PIN opens the app without a second, different sign-in.
    if (known === false && !person) throw new Error(t('login.wrongPin'));
    // Refresh both sessions as a sign-in does. With a stored PIN that matched, a dead link does
    // not keep the shop out of its own till: the saved tokens carry on.
    try {
      if (person) {
        const got = await api.person(person.phone, pin);
        if (got.token) await setToken(got.token);
        await savePerson({ ...person, role: got.role, name: got.name }, got.stockToken);
        setStockToken(got.stockToken);
      } else {
        const { token, stockToken: st } = await api.login(pin);
        await setToken(token);
        const got = acceptStockToken(st, Date.now());
        if (got) {
          await saveStockToken(got);
          setStockToken(got);
        }
      }
    } catch (e) {
      if (known === false) throw new Error(t('login.wrongPersonPin'));
      if (known !== true) throw e;
    }
    await rememberPin(pin);
    setLocked(false);
  }, [t, person]);

  /** The Stock window signed in by itself (after a shop-PIN sign-in): keep that session too. */
  const keepStockToken = useCallback((candidate: unknown): void => {
    const got = acceptStockToken(candidate, Date.now());
    if (!got) return;
    setStockToken((prev) => {
      if (prev === got) return prev;
      void saveStockToken(got);
      return got;
    });
  }, []);

  const renewing = useRef<Promise<string | null> | null>(null);
  const renewStockToken = useCallback((): Promise<string | null> => {
    // One request at a time, however often the window asks.
    if (renewing.current) return renewing.current;
    const run = (async () => {
      try {
        const held = await loadPerson();
        const current = held.stockToken;
        // A billing session (shop PIN or an admin) asks billing; a worker renews the one they held.
        const r = signedIn
          ? await api.stockSession(current)
          : current ? await api.stockRenew(current) : null;
        const got = r ? acceptStockToken(r.stockToken, Date.now()) : null;
        if (!got) return null;
        await saveStockToken(got);
        setStockToken(got);
        return got;
      } catch {
        return null;
      } finally {
        renewing.current = null;
      }
    })();
    renewing.current = run;
    return run;
  }, [signedIn]);

  const forgetPerson = useCallback((): void => {
    void savePerson(null, null);
    setPerson(null);
    setStockToken(null);
    setPinMode(false);
  }, []);

  const signOut = useCallback(() => {
    void setToken(null);
    void forgetPin();
    // Sign out clears both sessions: billing's and the Stock window's.
    void markStockSignOut(true);
    forgetPerson();
    setSignedIn(false);
    setLocked(false);
    resetDraft();
  }, [resetDraft, forgetPerson]);

  /*
   * Hand the tablet to somebody else. Like signing out, but the bills being written stay
   * parked, and the Stock window is told to drop the last person's session.
   */
  const switchUser = useCallback(() => {
    void setToken(null);
    void forgetPin();
    void markStockSignOut(true);
    forgetPerson();
    setSignedIn(false);
    setLocked(false);
  }, [forgetPerson]);

  const signInPerson = useCallback(async (phone: string, pin: string): Promise<PersonRole> => {
    const got = await api.person(phone.trim(), pin);
    const who: StoredPerson = { role: got.role, name: got.name, phone: phone.trim() };
    await savePerson(who, got.stockToken);
    await rememberPin(pin);
    // A fresh session for this person replaces whatever the Stock window held.
    await markStockSignOut(false);
    setPerson(who);
    setStockToken(got.stockToken);
    if (got.role === 'admin' && got.token) {
      await setToken(got.token);
      setLocked(false);
      await loadEverything();
    } else {
      // No billing for this role: drop any billing session the device still had.
      await setToken(null);
      setSignedIn(false);
      setLocked(false);
    }
    return got.role;
  }, [loadEverything]);

  /**
   * Forget where the server is, sending the app back to its first screen.
   *
   * Without this the address entered on day one is the address for ever: a shop that moves its
   * server, or a test build pointed at a tunnel whose URL rotates, would leave the operator
   * staring at "cannot reach" with no way out but reinstalling.
   */
  const forgetServer = useCallback(() => {
    void setToken(null);
    void setServerUrl('');
    setServerUrlState('');
    forgetPerson();
    setSignedIn(false);
    resetDraft();
  }, [resetDraft, forgetPerson]);

  const addItemToCart = useCallback((item: Item, qty = 1) => {
    setCart((prev) => {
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

  const addLooseLine = useCallback(
    ({ name, ink, rate, qty }: { name?: string; ink?: Ink | null; rate: number; qty: number }) => {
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
    },
    [],
  );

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

  const saveCustomer = useCallback(async (input: CustomerInput) => {
    const saved = await api.saveCustomer(input);
    // Through setCustomer, not the bare customer: saving by phone can match somebody who already
    // owes money, and their balance needs dating like any other attachment. The web app has
    // always gone this way round.
    setCustomer(saved);
    return saved;
  }, [setCustomer]);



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

  const saveSettings = useCallback(
    async (patch: Partial<Settings>) => {
      const next = await api.updateSettings(patch);
      setSettings(next);
      if (patch.inactiveAfterDays != null) void refreshInactive();
    },
    [refreshInactive],
  );

  // What the bill will be saved at, shown live: billing's own rounding step on the lines' sum.
  // Each line rounded on billing's step and the total their sum: nothing left over to round.
  const roundedCart = billTotal(roundLines(cart, settings.roundTo ?? 0));

  const value = useMemo<Shop>(
    () => ({
      ready, serverUrl, signedIn, locked, offline, loadState, refresh,
      settings, bills, today, cart, cartTotal: roundedCart, cartRoundOff: 0, setLineHidden,
      customer, inactive, dismissInactive: dismissInactiveNow, paidInput, digitalInput, balanceOut, setBalanceOut, lineBox, linesForPaper, printBalance, note, hideNames, setHideNames, calcOn, setCalcOn, groupOn, setGroupOn, quoteOnly, setQuoteOnly, setBillHideNames,
      lang, t, receiptLabels,
      saveServerUrl, signIn, unlock, signOut, forgetServer, reload, refreshInactive,
      person, stockToken: locked ? null : stockToken, stockOnly, signInPerson, switchUser, pinMode, setPinMode, keepStockToken, renewStockToken,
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
      ready, serverUrl, signedIn, locked, offline, loadState, refresh, settings, bills, today, cart,
      customer, inactive, dismissInactiveNow, paidInput, digitalInput, balanceOut, setBalanceOut, lineBox, linesForPaper, printBalance, note, hideNames, setHideNames, calcOn, setCalcOn, groupOn, setGroupOn, quoteOnly, setQuoteOnly, setBillHideNames, lang, t, receiptLabels,
      saveServerUrl, signIn, unlock, signOut, forgetServer, reload, refreshInactive,
      person, stockToken, stockOnly, signInPerson, switchUser, pinMode, keepStockToken, renewStockToken,
      addItemToCart, addLooseLine, addCalcLine, dropCalcLine, setLineQty, setLineInk, addBlankLine, setLineRate, setLineTotal, setLineSale, removeLine, clearCart, commitBill,
      setLineName, setLineGiven, setLineHidden, addLineStrip, removeLineStrip, setLineMoreInk, setAllGiven,
      stockOn, pickStockItem,
      parked, newBill, switchBill, closeBill,
      quotationMode, setQuotationMode, fromQuotation, billFromQuotation, openLiveDraft, editQuotation, editingQuotation, billForCustomer, editing, editBill, setEditDate,
      customerBalanceAt, setCustomer, saveCustomer, setPrintBalance, setNote, customerDraft, saveSettings,
      forgetEverything, dataVersion,
    ],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/**
 * Reload every 60 s while `active` -- History or the Bill screen showing, the app in front.
 * Mounted screens on the tablet stay mounted when hidden, hence the flag.
 */
export function useKeepFresh(active: boolean): void {
  const shop = useContext(Ctx);
  const refresh = shop?.refresh;
  const on = active && !!shop?.signedIn;
  useEffect(() => {
    if (!on || !refresh) return;
    const timer = setInterval(() => {
      if (AppState.currentState === 'active') void refresh();
    }, SCREEN_REFRESH_MS);
    return () => clearInterval(timer);
  }, [on, refresh]);
}

/**
 * A tab that is mounted but not showing keeps the shop as it last saw it, so it is not drawn again
 * for every key and pen stroke on the bill (build 97): Customers, History and Settings were, whole
 * lists and all, and that is what made writing lag and the app seem stuck. It catches up the moment
 * it shows.
 */
export function ShopGate({ active, children }: { active: boolean; children: ReactNode }) {
  const live = useContext(Ctx);
  const held = useRef(live);
  if (active) held.current = live;
  return <Ctx.Provider value={held.current}>{children}</Ctx.Provider>;
}

export function useShop(): Shop {
  const shop = useContext(Ctx);
  if (!shop) throw new Error('useShop must be used inside ShopProvider');
  return shop;
}
