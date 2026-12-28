import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import {
  LOAD_TIMEOUT_MS, PAGE_SIZE, SAVE_TIMEOUT_MS, movedAddress, normaliseServerUrl, pinDigest, type Bill, type BillLine, type Customer, type Item, type Payment,
  type Person, type PersonRole, type Settings, type TodaySummary,
} from '@shridhar/shared';
import type { LiveDraft, LiveDraftEntry, Quotation, ScanAnswer, StockItem, StockQuote, StockTicks, draftForStock } from '@shridhar/shared';

const TOKEN_KEY = 'shridhar.token';
/*
 * What the PIN is checked against when the app is opened again, and the per-device salt that
 * makes it say nothing on its own. Kept beside the token because they are granted together: a
 * session that has no token has nothing to unlock.
 */
const PIN_KEY = 'shridhar.pin';
const SALT_KEY = 'shridhar.salt';
const SERVER_KEY = 'shridhar.server';
/** Set once the build-116 address move has been asked (`movedAddress`). */
const SERVER_MOVED_KEY = 'shridhar.serverMoved';
/* Who signed in by their own phone and PIN, and the stock session that came with it. */
const PERSON_KEY = 'shridhar.person';
const STOCK_TOKEN_KEY = 'shridhar.stockToken';
/* Set by "Switch user", so the Stock window drops the last person's session on its next open. */
const STOCK_SIGNOUT_KEY = 'shridhar.stockSignOut';

/** The signed-in person, with the phone they used (for unlocking when no PIN digest is kept). */
export type StoredPerson = Person & { phone: string };

export async function loadPerson(): Promise<{ person: StoredPerson | null; stockToken: string | null }> {
  try {
    const pairs = await AsyncStorage.multiGet([PERSON_KEY, STOCK_TOKEN_KEY]);
    const raw = pairs[0]?.[1];
    const parsed = raw ? (JSON.parse(raw) as StoredPerson) : null;
    const ok = parsed && (['admin', 'worker', 'godown'] as PersonRole[]).includes(parsed.role);
    return { person: ok ? parsed : null, stockToken: pairs[1]?.[1] || null };
  } catch {
    return { person: null, stockToken: null };
  }
}

export async function savePerson(person: StoredPerson | null, stockToken: string | null): Promise<void> {
  try {
    if (person) await AsyncStorage.setItem(PERSON_KEY, JSON.stringify(person));
    else await AsyncStorage.removeItem(PERSON_KEY);
    if (stockToken) await AsyncStorage.setItem(STOCK_TOKEN_KEY, stockToken);
    else await AsyncStorage.removeItem(STOCK_TOKEN_KEY);
  } catch {
    /* the person will simply be asked to sign in again */
  }
}

/** Keep just the stock session (one the Stock window signed in with, after a shop-PIN sign-in). */
export async function saveStockToken(stockToken: string | null): Promise<void> {
  try {
    if (stockToken) await AsyncStorage.setItem(STOCK_TOKEN_KEY, stockToken);
    else await AsyncStorage.removeItem(STOCK_TOKEN_KEY);
  } catch {
    /* the Stock window will simply ask again */
  }
}

export async function markStockSignOut(on: boolean): Promise<void> {
  try {
    if (on) await AsyncStorage.setItem(STOCK_SIGNOUT_KEY, '1');
    else await AsyncStorage.removeItem(STOCK_SIGNOUT_KEY);
  } catch { /* nothing to do */ }
}

export async function stockSignOutPending(): Promise<boolean> {
  try { return (await AsyncStorage.getItem(STOCK_SIGNOUT_KEY)) === '1'; } catch { return false; }
}

/**
 * Where the server is.
 *
 * The web app never needed this -- it is served by the same process it talks to. A phone is a
 * different machine, so "localhost" would mean the phone itself.
 *
 * The build carries the shop's own address, so an installed app goes straight to the PIN screen
 * with nothing to type. It is only ever a default: anything the shopkeeper has saved wins over
 * it, and Settings -> Change server still works, so a build is not welded to one server.
 */
let baseUrl = '';

function shippedExtra(): { retiredServerUrls?: unknown } {
  return (Constants.expoConfig?.extra ?? {}) as { retiredServerUrls?: unknown };
}

/** The address this build was made for, or '' for a build made for nobody in particular. */
export function defaultServerUrl(): string {
  const extra = Constants.expoConfig?.extra as { serverUrl?: unknown } | undefined;
  const raw = typeof extra?.serverUrl === 'string' ? extra.serverUrl : '';
  return raw.trim() ? normaliseServerUrl(raw) : '';
}
let token: string | null = null;

export function getBaseUrl(): string {
  return baseUrl;
}

export function getToken(): string | null {
  return token;
}

/** Read the saved address and session once at startup. */
export async function loadStoredConfig(): Promise<{ baseUrl: string; token: string | null }> {
  try {
    const pairs = await AsyncStorage.multiGet([SERVER_KEY, TOKEN_KEY, SERVER_MOVED_KEY]);
    let saved = pairs[0]?.[1] || '';
    if (!pairs[2]?.[1]) {
      // Once per device (build 116): an address an earlier build shipped moves to today's.
      const moved = movedAddress(saved, shippedExtra().retiredServerUrls, defaultServerUrl());
      if (moved) {
        saved = moved;
        await AsyncStorage.setItem(SERVER_KEY, moved);
      }
      await AsyncStorage.setItem(SERVER_MOVED_KEY, '1');
    }
    // A saved address beats the built-in one. Someone who has pointed this device somewhere
    // else meant it, and an app update must not drag them back.
    baseUrl = saved || defaultServerUrl();
    token = pairs[1]?.[1] ?? null;
  } catch {
    // Storage unavailable. The built-in address still lets the app work; without one it asks.
    baseUrl = defaultServerUrl();
  }
  return { baseUrl, token };
}

export async function setServerUrl(raw: string): Promise<string> {
  baseUrl = normaliseServerUrl(raw);
  try {
    await AsyncStorage.setItem(SERVER_KEY, baseUrl);
  } catch {
    /* it will just have to be entered again next launch */
  }
  return baseUrl;
}

/**
 * Remember what the PIN was, without remembering the PIN.
 *
 * Called on a successful sign-in, when the server has just said the PIN is right -- so the
 * digest can only ever be of a PIN the server accepted.
 */
export async function rememberPin(pin: string): Promise<void> {
  try {
    let salt = await AsyncStorage.getItem(SALT_KEY);
    if (!salt) {
      salt = String(Date.now()) + ':' + Math.random().toString(36).slice(2);
      await AsyncStorage.setItem(SALT_KEY, salt);
    }
    await AsyncStorage.setItem(PIN_KEY, pinDigest(pin, salt));
  } catch {
    /* the lock simply falls back to asking the server */
  }
}

/**
 * Whether this is the PIN this device was signed in with.
 *
 * `null` means there is nothing stored to check against -- an app upgraded from a build that
 * predates the lock -- and the caller should ask the server instead, which will store one.
 */
export async function checkStoredPin(pin: string): Promise<boolean | null> {
  try {
    const [salt, stored] = await Promise.all([
      AsyncStorage.getItem(SALT_KEY),
      AsyncStorage.getItem(PIN_KEY),
    ]);
    if (!salt || !stored) return null;
    return pinDigest(pin, salt) === stored;
  } catch {
    return null;
  }
}

export async function forgetPin(): Promise<void> {
  try {
    await AsyncStorage.multiRemove([PIN_KEY, SALT_KEY]);
  } catch {
    /* nothing to do */
  }
}

export async function setToken(next: string | null): Promise<void> {
  token = next;
  try {
    if (next) await AsyncStorage.setItem(TOKEN_KEY, next);
    else await AsyncStorage.removeItem(TOKEN_KEY);
  } catch {
    /* the session simply will not be remembered */
  }
}

export { normaliseServerUrl };

/** What a restore answers: how much came back, and the copy of the book it replaced. */
export type RestoreResult = {
  /** Which halves of the whole-shop file were put back (older servers leave this out). */
  halves?: { billing: boolean; stock: boolean };
  /** Null when the file had no billing half and billing was left as it was. */
  restored: { bills: number; customers: number; payments: number; nextBillNo: number; from: string | null; version: number } | null;
  safety: { file: string; url: string } | null;
  /** Stock's half: how many of each it put back, and its own safety copy (on the stock server). */
  stock?: { counts: Record<string, number>; safety: string } | null;
};

/** The whole-shop backup: billing's and stock's own files side by side; `stock` null when not linked. */
export type WholeBackup = { format: 'shridhar-backup'; version: number; at: string; billing: unknown; stock: unknown | null };

export type StockEraseMode = 'everything' | 'stock';

/** A restore uploads the whole book, handwriting and all: given two minutes, not fifteen seconds. */
const RESTORE_TIMEOUT_MS = 120_000;

/** Routes whose 401 means a wrong reset password, not a lapsed session. */
const PASSWORD_ROUTES = new Set(['/reset', '/restore']);

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

/*
 * Whether the server is answering, told to whoever listens (useShop's offline flag). Any answer
 * at all counts -- a 404 or a 500 is still a server that is there -- and only no answer, or none
 * in time, counts against it. See createLinkWatch in shared for what is made of these.
 */
type LinkListener = (ok: boolean) => void;
const linkListeners = new Set<LinkListener>();
export function onLink(fn: LinkListener): () => void {
  linkListeners.add(fn);
  return () => { linkListeners.delete(fn); };
}
const tellLink = (ok: boolean) => linkListeners.forEach((fn) => fn(ok));

/*
 * How long to wait. It was 8 s for everything, which the shop's 4G missed often enough that the
 * app spent the day saying the server could not be reached: reads now get 15 s, a save 20 s.
 */
async function request<T>(path: string, init: RequestInit = {}, timeoutMs = LOAD_TIMEOUT_MS): Promise<T> {
  if (!baseUrl) throw new ApiError(0, 'No server address set yet.');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res: Response;
  try {
    res = await fetch(baseUrl + '/api' + path, {
      ...init,
      signal: controller.signal,
      headers: {
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...init.headers,
      },
    });
  } catch (e) {
    // On a phone this is nearly always the address or the wifi, so say that rather than
    // repeating the browser's wording about a failed fetch.
    const aborted = e instanceof Error && e.name === 'AbortError';
    tellLink(false);
    throw new ApiError(
      0,
      aborted
        ? 'The server did not answer. Check the address and that the phone is on the same wifi.'
        : 'Cannot reach ' + baseUrl + '. Check the address and the wifi.',
    );
  } finally {
    clearTimeout(timer);
  }
  tellLink(true);

  // A 401 from the login route means the PIN was wrong, not that a session lapsed.
  // Nor from erasing or restoring, where it is the reset password that was wrong: that must say
  // so, not sign the shop out.
  // Nor from renewing a stock session: that is stock's answer about stock, not about billing.
  if (res.status === 401 && path !== '/auth/login' && path !== '/auth/person' && !PASSWORD_ROUTES.has(path)
    && path !== '/stock/session' && path !== '/stock/renew') {
    await setToken(null);
    throw new ApiError(401, 'Your session has expired. Sign in again.');
  }
  if (res.status === 204) return undefined as T;

  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new ApiError(res.status, body?.error ?? 'Request failed (' + res.status + ')');
  return body as T;
}

export type CustomerInput = {
  id?: string; name: string; nameKn?: string; phone: string; address?: string; notes?: string;
  phones?: string[]; whatsapp?: string; aliases?: string[]; town?: string; preferredName?: string;
};

export const api = {
  /** Used by the setup screen to check an address before saving it. */
  health: () => request<{ ok: boolean; storage: 'mongo' | 'file' }>('/health'),
  /** A new 30-day billing token for a session that still works (build 77). */
  refresh: () => request<{ token: string }>('/auth/refresh', { method: 'POST', body: '{}' }),
  login: (pin: string) => request<{ token: string; stockToken?: string }>('/auth/login', { method: 'POST', body: JSON.stringify({ pin }) }),
  /** A fresh stock session for a shop-PIN sign-in, so Stock renews without the PIN. */
  stockSession: (stockToken?: string | null) => request<{ stockToken: string }>('/stock/session', {
    method: 'POST', body: JSON.stringify(stockToken ? { stockToken } : {}),
  }),
  /** A worker's or the godown's stock session, renewed from the one they held (they have no billing token). */
  stockRenew: (stockToken: string) => request<{ stockToken: string }>('/stock/renew', {
    method: 'POST', body: JSON.stringify({ stockToken }),
  }),
  /** Phone and PIN of a stock account. Only an admin gets `token` (billing). */
  person: (phone: string, pin: string) =>
    request<{ role: PersonRole; name: string; stockToken: string; token?: string }>(
      '/auth/person', { method: 'POST', body: JSON.stringify({ phone, pin }) }),

  listItems: () => request<Item[]>('/items'),
  createItem: (item: Omit<Item, 'id'> & { id?: string }) =>
    request<Item>('/items', { method: 'POST', body: JSON.stringify(item) }),
  updateItem: (id: string, item: Omit<Item, 'id'>) =>
    request<Item>('/items/' + encodeURIComponent(id), { method: 'PUT', body: JSON.stringify(item) }),
  deleteItem: (id: string) => request<void>('/items/' + encodeURIComponent(id), { method: 'DELETE' }),

  getSettings: () => request<Settings>('/settings'),
  updateSettings: (patch: Partial<Settings>) =>
    request<Settings>('/settings', { method: 'PUT', body: JSON.stringify(patch) }),

  /** Without the handwriting (`lite`): a written bill says `hasInk`, and getBill has the strokes. */
  listBills: (limit = PAGE_SIZE, skip = 0, customerId?: string) =>
    request<Bill[]>('/bills?lite=1&limit=' + limit + (skip ? '&skip=' + skip : '') + (customerId ? '&customerId=' + encodeURIComponent(customerId) : '')),
  /** One bill in full, handwriting included -- for showing or reprinting one from a lite list. */
  getBill: (no: number) => request<Bill>('/bills/' + no),
  /**
   * `clientId` is the draft's id. The same save sent twice -- a retry after a timeout, a second
   * tap -- is answered with the first bill, not recorded again.
   */
  createBill: (
    payload: {
      lines: BillLine[]; customerId?: string; paid?: number; digital?: number; showBalance?: boolean; balanceOut?: boolean; note?: string;
      hideNames?: boolean; draftId?: string; clientId?: string; fromQuotation?: number;
    },
  ) =>
    request<Bill>('/bills', { method: 'POST', body: JSON.stringify(payload) }, SAVE_TIMEOUT_MS),
  /** A saved bill edited: the same body as a new one, bar the device's ids. */
  updateBill: (
    no: number,
    payload: { lines: BillLine[]; customerId?: string; paid?: number; digital?: number; showBalance?: boolean; balanceOut?: boolean; note?: string; hideNames?: boolean; at?: string },
  ) =>
    request<Bill>('/bills/' + no, { method: 'PUT', body: JSON.stringify(payload) }, SAVE_TIMEOUT_MS),
  /** Quotations: estimates with their own numbers, never sales (see the server's routes). */
  createQuotation: (
    payload: { lines: BillLine[]; customerId?: string; note?: string; hideNames?: boolean; clientId?: string },
  ) =>
    request<Quotation>('/quotations', { method: 'POST', body: JSON.stringify(payload) }, SAVE_TIMEOUT_MS),
  /** Newest first, without handwriting (each written line says hasInk). */
  listQuotations: (limit = PAGE_SIZE, skip = 0, customerId?: string) =>
    request<Quotation[]>('/quotations?limit=' + limit + (skip ? '&skip=' + skip : '') + (customerId ? '&customerId=' + encodeURIComponent(customerId) : '')),
  getQuotation: (no: number) => request<Quotation>('/quotations/' + no),
  /** Changes a saved quotation in place: the same number (build 98). */
  updateQuotation: (no: number, payload: { lines: BillLine[]; customerId?: string; hideNames?: boolean; note?: string }) =>
    request<Quotation>('/quotations/' + no, { method: 'PUT', body: JSON.stringify(payload) }, SAVE_TIMEOUT_MS),
  cancelQuotation: (no: number) => request<Quotation>('/quotations/' + no + '/cancel', { method: 'POST' }),
  deleteQuotation: (no: number) => request<void>('/quotations/' + no, { method: 'DELETE' }),
  /** Leaves the item descriptions off a saved bill's reprints and shares, or puts them back. */
  setBillHideNames: (no: number, hideNames: boolean) =>
    request<Bill>('/bills/' + no, { method: 'PATCH', body: JSON.stringify({ hideNames }) }),
  /** Marks a bill cancelled and takes it out of the customer's totals. Not a delete. */
  cancelBill: (no: number) => request<Bill>('/bills/' + no + '/cancel', { method: 'POST' }),
  /**
   * Removes a bill. Without `force` the server refuses a live one with 409; with it, the server
   * cancels first -- taking the money back out of the customer's totals -- and then deletes.
   */
  deleteBill: (no: number, force = false) =>
    request<void>('/bills/' + no + (force ? '?force=1' : ''), { method: 'DELETE' }),
  /** Everything in the book, for keeping before a reset. */
  backup: () => request<{ at: string; settings: unknown; customers: unknown[]; bills: unknown[] }>('/backup'),
  /** `keepCustomers` spares the names and phone numbers and zeroes what they are owed. */
  /** Both books in one file (Settings → Backup). Long timeout: stock's half is fetched on the way. */
  backupWhole: () => request<WholeBackup>('/backup/whole', {}, RESTORE_TIMEOUT_MS),
  /** `stock` erases stock's half too, in that mode; left out, billing alone. */
  eraseAll: (password: string, confirm: string, keepCustomers = false, stock?: StockEraseMode) =>
    request<unknown>('/reset', {
      method: 'POST',
      body: JSON.stringify({ password, confirm, keepCustomers, ...(stock ? { stock } : {}) }),
    }, stock ? RESTORE_TIMEOUT_MS : undefined),
  /**
   * Puts a downloaded backup back over the book. `backupText` is the file as read, already
   * checked to be JSON; it is sent as it is rather than parsed and written out again, which on a
   * book of handwritten bills is megabytes of work for nothing. Long timeout: it is a big upload.
   */
  restore: (password: string, confirm: string, backupText: string) =>
    request<RestoreResult>('/restore', {
      method: 'POST',
      body: '{"password":' + JSON.stringify(password) + ',"confirm":' + JSON.stringify(confirm)
        + ',"backup":' + backupText + '}',
    }, RESTORE_TIMEOUT_MS),
  /** The copy of the book the server saved just before a restore. */
  safetyBackup: (file: string) => request<unknown>('/restore/safety/' + encodeURIComponent(file), {}, RESTORE_TIMEOUT_MS),
  today: () => request<TodaySummary>('/summary/today'),

  listCustomers: () => request<Customer[]>('/customers'),
  /** A few bytes that change whenever the book does (see the server's /stamp). */
  stamp: () => request<{ v: string; wipe: string }>('/stamp', {}, 6000),
  searchCustomers: (q: string) => request<Customer[]>('/customers/search?q=' + encodeURIComponent(q)),
  getCustomer: (id: string) =>
    request<{ customer: Customer; bills: Bill[]; payments?: Payment[]; balanceAt: string | null }>(
      '/customers/' + encodeURIComponent(id),
    ),
  /** Money received with no bill. */
  /** What they owed before this book, added to their balance (build 101). */
  addOldBalance: (customerId: string, input: { amount: number; at?: string; note?: string }) =>
    request<{ payment: Payment; customer: Customer }>(
      '/customers/' + encodeURIComponent(customerId) + '/old-balance',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  /**
   * What they owe in all on a day (build 105): the server records the difference, as an old balance
   * or a payment, or nothing when there is none.
   */
  setBalance: (customerId: string, input: { balance: number; at?: string; note?: string }) =>
    request<{ payment: Payment | null; customer: Customer; before: number }>(
      '/customers/' + encodeURIComponent(customerId) + '/set-balance',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  /** A Diwali gift given, or taken back (build 106). */
  setGift: (customerId: string, input: { year: number; given: boolean; note?: string }) =>
    request<{ customer: Customer }>(
      '/customers/' + encodeURIComponent(customerId) + '/gift',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  receivePayment: (customerId: string, input: { amount: number; digital?: number; at?: string; note?: string }) =>
    request<{ payment: Payment; customer: Customer }>(
      '/customers/' + encodeURIComponent(customerId) + '/payments',
      { method: 'POST', body: JSON.stringify(input) },
    ),
  cancelPayment: (id: string) =>
    request<Payment>('/payments/' + encodeURIComponent(id) + '/cancel', { method: 'POST' }),
  listPayments: (limit = PAGE_SIZE, skip = 0, customerId?: string) =>
    request<Payment[]>('/payments?limit=' + limit + (skip ? '&skip=' + skip : '') + (customerId ? '&customerId=' + encodeURIComponent(customerId) : '')),
  saveCustomer: (input: CustomerInput) =>
    input.id
      ? request<Customer>('/customers/' + encodeURIComponent(input.id), {
          method: 'PUT',
          // The whole customer, not a hand-picked pair. Sending {name, phone} alone left the
          // server's schema to fill nameKn with its '' default, so editing a phone number wiped
          // the Kannada name the shopkeeper had typed.
          body: JSON.stringify(input),
        })
      : request<Customer>('/customers', { method: 'POST', body: JSON.stringify(input) }),
  deleteCustomer: (id: string) => request<void>('/customers/' + encodeURIComponent(id), { method: 'DELETE' }),
  /** Build 117: a town renamed on every customer in it. */
  renameTown: (from: string, to: string) =>
    request<{ renamed: number }>('/customers/towns/rename', { method: 'POST', body: JSON.stringify({ from, to }) }),
  inactiveCustomers: (days?: number, never?: boolean) => request<{ days: number; customers: Customer[] }>(
    '/customers/inactive' + (days ? '?days=' + days + (never ? '&never=1' : '') : ''),
  ),

  /*
   * The stock app, through this server. Billing only shows what comes back; see the server's
   * stockLink.ts. Every one of these may fail, and every caller carries on when it does.
   */
  stockStatus: () => request<{ on: boolean }>('/stock/status'),
  stockItems: (q: string, limit = 8) =>
    request<{ items: StockItem[] }>('/stock/items?q=' + encodeURIComponent(q) + '&limit=' + limit),
  /** Items by stock's id: the units of lines already on a bill (build 118). */
  stockUnits: (ids: string[]) => request<{ items: StockItem[] }>('/stock/items?ids=' + encodeURIComponent(ids.join(','))),
  /** A scanned barcode: stock's item in the unit the code is on, else unknown (404), else off. */
  stockBarcode: (code: string): Promise<ScanAnswer<StockItem>> =>
    request<{ item: StockItem }>('/stock/barcode?code=' + encodeURIComponent(code))
      .then((r) => ({ kind: 'found' as const, item: r.item }))
      .catch((e: unknown) => (e instanceof ApiError && e.status === 404 ? { kind: 'unknown' as const } : { kind: 'off' as const })),
  stockQuote: (item: string, unit: string, qty: number) =>
    request<StockQuote>(
      '/stock/quote?item=' + encodeURIComponent(item) + '&unit=' + encodeURIComponent(unit) + '&qty=' + qty,
    ),
  /** The rate an item last sold at: this customer's last, else anyone's; `rate: null` when never. */
  lastPrice: (name: string, stockId?: string, customer?: string) =>
    request<{ rate: number | null; billNo?: number; sameCustomer?: boolean }>(
      '/items/last-price?name=' + encodeURIComponent(name)
        + (stockId ? '&stockId=' + encodeURIComponent(stockId) : '')
        + (customer ? '&customer=' + encodeURIComponent(customer) : ''),
    ),
  /** Bills being written on the shop's devices (build 111). */
  liveDrafts: (device: string) =>
    request<{ drafts: LiveDraftEntry[]; taken: { draftId: string; by: string }[] }>('/live/drafts?device=' + encodeURIComponent(device)),
  putLiveDraft: (body: { device: string; deviceName: string; total: number; draft: LiveDraft }) =>
    request<{ taken: string | null }>('/live/drafts/' + encodeURIComponent(body.draft.draftId), { method: 'PUT', body: JSON.stringify(body) }),
  dropLiveDraft: (draftId: string, device: string) =>
    request<void>('/live/drafts/' + encodeURIComponent(draftId) + '?device=' + encodeURIComponent(device), { method: 'DELETE' }),
  takeLiveDraft: (draftId: string, device: string, deviceName: string) =>
    request<{ draft: LiveDraft }>('/live/drafts/' + encodeURIComponent(draftId) + '/take', { method: 'POST', body: JSON.stringify({ device, deviceName }) }),
  stockDraft: (body: ReturnType<typeof draftForStock>) =>
    request<{ ticks: StockTicks }>('/stock/draft', { method: 'POST', body: JSON.stringify(body) }),
};
