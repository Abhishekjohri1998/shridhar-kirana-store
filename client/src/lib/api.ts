import { LOAD_TIMEOUT_MS, PAGE_SIZE, SAVE_TIMEOUT_MS } from '@shridhar/shared';
import type { Bill, BillLine, Customer, Item, Payment, Settings, TodaySummary } from '@shridhar/shared';
import type { LiveDraft, LiveDraftEntry, Quotation, ScanAnswer, StockItem, StockQuote, StockTicks, draftForStock } from '@shridhar/shared';

const TOKEN_KEY = 'shridhar.token';

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Private browsing with storage blocked: the session simply will not be remembered.
  }
}

/** What a restore answers: how much came back, and the copy of the book it replaced. */
export type RestoreResult = {
  restored: { bills: number; customers: number; payments: number; nextBillNo: number; from: string | null; version: number };
  safety: { file: string; url: string };
};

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
 * at all counts; only no answer, or none in time, counts against it. See createLinkWatch.
 */
type LinkListener = (ok: boolean) => void;
const linkListeners = new Set<LinkListener>();
export function onLink(fn: LinkListener): () => void {
  linkListeners.add(fn);
  return () => { linkListeners.delete(fn); };
}
const tellLink = (ok: boolean) => linkListeners.forEach((fn) => fn(ok));

/* Reads get 15 s and a save 20 s: a slow connection is not a missing one. */
async function request<T>(path: string, init: RequestInit = {}, timeoutMs = LOAD_TIMEOUT_MS): Promise<T> {
  const token = getToken();
  let res: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    res = await fetch('/api' + path, {
      ...init,
      signal: controller.signal,
      headers: {
        ...(init.body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...init.headers,
      },
    });
  } catch {
    // The counter loses wifi more often than anything else goes wrong, so name that first.
    tellLink(false);
    throw new ApiError(0, 'Cannot reach the server. Check the network and try again.');
  } finally {
    clearTimeout(timer);
  }
  tellLink(true);

  // A 401 from the login route means the PIN was wrong, not that a session lapsed -- telling a
  // shopkeeper who mistyped their PIN that their session expired sends them looking for a
  // problem that is not there. Every other route's 401 really is an expired token.
  // Nor from erasing or restoring, where it is the reset password that was wrong: that must say
  // so, not sign the shop out.
  if (res.status === 401 && path !== '/auth/login' && !PASSWORD_ROUTES.has(path)) {
    setToken(null);
    throw new ApiError(401, 'Your session has expired. Sign in again.');
  }
  if (res.status === 204) return undefined as T;

  const body = (await res.json().catch(() => null)) as { error?: string } | null;
  if (!res.ok) throw new ApiError(res.status, body?.error ?? 'Request failed (' + res.status + ')');
  return body as T;
}

export const api = {
  /** A new 30-day billing token for a session that still works (build 77). */
  refresh: () => request<{ token: string }>('/auth/refresh', { method: 'POST', body: '{}' }),
  login: (pin: string) => request<{ token: string; stockToken?: string }>('/auth/login', { method: 'POST', body: JSON.stringify({ pin }) }),
  health: () => request<{ ok: boolean; storage: 'mongo' | 'file' }>('/health'),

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
  /** `clientId` is the draft's id: the same save sent twice gets the first bill back. */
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
  eraseAll: (password: string, confirm: string, keepCustomers = false) =>
    request<void>('/reset', {
      method: 'POST',
      body: JSON.stringify({ password, confirm, keepCustomers }),
    }),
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
  saveCustomer: (input: {
    id?: string; name: string; nameKn?: string; phone: string; address?: string; notes?: string;
    phones?: string[]; whatsapp?: string; aliases?: string[]; town?: string; preferredName?: string;
  }) =>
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
