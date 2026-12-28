import { normalisePhone } from '@shridhar/shared';
import type { Bill, BillLine, Customer, CustomerGift, Item, LastPrice, LastPriceAsk, Payment, Quotation, Settings, TodaySummary } from '@shridhar/shared';

export { normalisePhone };

export type NewBill = {
  lines: BillLine[];
  customerId?: string;
  /** Money taken, cash and digital together. Defaults to the whole total, i.e. a fully paid bill. */
  paid?: number;
  /** How much of it was digital (build 121). Absent from an older app: nothing is recorded. */
  digital?: number;
  showBalance?: boolean;
  /** The old balance is left out of this bill (build 122). See Bill.balanceOut. */
  balanceOut?: boolean;
  /** Leave the item descriptions off the customer's copy. See Bill.hideNames. */
  hideNames?: boolean;
  /** Extra information about this sale, printed under the totals. */
  note?: string;
  /**
   * The rounding step to land the total on, in rupees: 0 or absent for none. The store rounds,
   * not the route, so the figure the customer's balance moves by is the very one on the bill.
   */
  roundTo?: number;
  /** The id the bill had while being written, for the stock app to swap its draft for this. */
  draftId?: string;
  /** The device's id for this bill; a second save carrying it is the same bill. See Bill.clientId. */
  clientId?: string;
};

/** What a new quotation is saved from. The store numbers it and works out its total. */
export type NewQuotation = {
  lines: BillLine[];
  customerId?: string;
  hideNames?: boolean;
  note?: string;
  roundTo?: number;
  clientId?: string;
};

/** How a bill list is asked for. */
export type BillListOptions = {
  /** Leave the handwriting out (see liteBill); each bill and written line says `hasInk`. */
  lite?: boolean;
  /**
   * Only bills numbered above this. The `limit` bills just after it are taken -- the oldest
   * first, so a reader catching up in pages never skips one -- and returned newest first like
   * every other list.
   */
  since?: number;
  /** Only bills edited after this time (ISO), for stock to catch edits of older bills. */
  editedAfter?: string;
  /** Leave out this many of the newest: the next page of a list already read that far (build 118). */
  skip?: number;
};

/** How payments and quotations are asked for: a page, and for quotations without the handwriting. */
export type PageOptions = { skip?: number; lite?: boolean };

/** What an edit of a saved bill brings: everything a new bill does, bar the device's ids. */
export type BillEdit = Omit<NewBill, 'draftId' | 'clientId'> & {
  /** A new date for the bill (ISO); absent keeps the one it has. */
  at?: string;
};

/** A save that carries a clientId already on file: the bill exists, and is not made again. */
export class DuplicateClientId extends Error {
  constructor(readonly clientId: string) {
    super('A bill with this client id is already saved');
  }
}

export type CustomerInput = {
  id?: string; name: string; nameKn?: string; phone: string; address?: string; notes?: string;
  /** Other names; absent leaves what is stored (an older app never sends it). */
  aliases?: string[];
  /** Town or area; absent leaves what is stored. */
  town?: string;
  /** What the shop calls them (build 115); absent leaves what is stored, '' clears it. */
  preferredName?: string;
  /** Every number, primary first. When given, `phone` is taken from its first entry. */
  phones?: string[];
  whatsapp?: string;
};

export type NewPayment = { amount: number; digital?: number; at?: string; note?: string; kind?: 'oldBalance' };

/** The stored contact fields of a customer, from whatever an input carried. */
export function contactsOf(input: { phone: string; phones?: string[]; whatsapp?: string }):
  { phone: string; phones: string[]; whatsapp: string } {
  const list = input.phones && input.phones.length
    ? input.phones.map(normalisePhone).filter((p, i, a) => p && a.indexOf(p) === i)
    : [normalisePhone(input.phone)].filter(Boolean);
  return { phone: list[0] ?? '', phones: list, whatsapp: normalisePhone(input.whatsapp ?? '') };
}

/** Other names as stored: trimmed, empty ones dropped, each once (by lower case), at most 10. */
export function cleanAliases(list: string[] | undefined): string[] | undefined {
  if (list == null) return undefined;
  const out: string[] = [];
  for (const raw of list) {
    const a = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (a && !out.some((x) => x.toLowerCase() === a.toLowerCase())) out.push(a);
  }
  return out.slice(0, 10);
}

/** Readable payment ids, like the customer ones. */
export function makePaymentId(): string {
  return 'pay-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

/**
 * Everything the API needs from storage. Two implementations exist -- MongoDB, and a JSON file
 * for when MONGO_URI has not been handed over yet -- and the routes cannot tell them apart.
 */
export type Repo = {
  kind: 'mongo' | 'file';

  /**
   * Fill an empty shop with its starter catalogue, in one write.
   *
   * One write matters: this used to be a loop of single upserts, and a restart part-way through
   * (tsx watch reloading, or a crash) left four of the twenty-four items on disk. The next boot
   * then saw a non-empty shop, skipped seeding, and the other twenty were gone for good. Doing it
   * as one operation means the outcome is all of them or none, and none is retried next boot.
   *
   * Returns how many were inserted -- zero when the shop already had items.
   */

  getSettings(): Promise<Settings>;
  updateSettings(patch: Partial<Settings>): Promise<Settings>;

  listBills(limit: number, customerId?: string, options?: BillListOptions): Promise<Bill[]>;
  getBill(no: number): Promise<Bill | null>;
  /** The bill saved under this device id, if any. */
  getBillByClientId(clientId: string): Promise<Bill | null>;
  /**
   * The rate an item last sold at -- this customer's last bill with it first, else anyone's --
   * for a typed line to start from. See lastPriceOf in shared, which both stores answer through.
   */
  lastPrice(ask: LastPriceAsk): Promise<LastPrice | null>;
  /**
   * Assigns the bill number, recomputes the total, and rolls the customer's running balance
   * forward. Never trusts a total from the browser.
   */
  createBill(input: NewBill): Promise<Bill>;
  /**
   * Marks a bill cancelled and takes it back out of the customer's running figures.
   *
   * Not a delete: the customer may hold the printed slip, and later bills of theirs carry this
   * one's balance as a snapshot, so removing it would leave those quietly wrong. Idempotent --
   * cancelling twice must not subtract twice. Returns null when there is no such bill.
   */
  cancelBill(no: number): Promise<Bill | null>;
  /**
   * A saved bill changed: its lines, customer, payment, note -- everything a new bill has. It
   * keeps its number and date, takes its old figures back out of the customer it had (the same
   * arithmetic cancelBill runs) and puts the new ones on the customer it has now, and counts
   * `rev` up so stock knows to take its sales back and post them again. A cancelled bill is
   * refused; so is an edit that raced another (`stale`).
   */
  editBill(no: number, input: BillEdit): Promise<Bill | 'missing' | 'cancelled' | 'stale'>;
  /**
   * Removes a cancelled bill for good.
   *
   * Only a cancelled one, unless `force` is given -- then it cancels first and deletes second,
   * which is the same two steps in one ask. Either way the money goes back out through
   * `cancelBill`: that is the only code that knows how, and a second copy of the arithmetic is a
   * second copy to get wrong. Three answers rather than a boolean because "no such bill" and "that one is still
   * live" are different things to tell the shopkeeper.
   *
   * The number is not freed. A numbered book with a gap at 14 is honest; a second bill 14 is not.
   */
  deleteBill(no: number, force?: boolean): Promise<'deleted' | 'live' | 'missing'>;
  /**
   * Marks one line of a saved bill handed over, or not. The stock app calls this when a worker
   * ticks an item fetched after the bill was printed.
   *
   * Only `given` moves -- no money does, so the customer's figures are not touched. Cancelled
   * bills are refused: a cancelled bill is a record of what was, and ticking it changes nothing
   * anyone needs. Three answers for the same reason deleteBill has three.
   */
  setLineGiven(no: number, index: number, given: boolean): Promise<'ok' | 'missing' | 'cancelled'>;
  /**
   * Turns the item descriptions on the customer's copy off or on (Bill.hideNames). Only that flag
   * moves; nothing else on the bill, and no money. Null when there is no such bill.
   */
  setBillHideNames(no: number, hideNames: boolean): Promise<Bill | null>;
  /**
   * Empties the book: every bill, the numbering back to the start, and the customers too unless
   * they are spared.
   *
   * `keepCustomers` keeps each customer's name, Kannada name and phone and zeroes what they are
   * owed -- a balance is worked out from bills, so with the bills gone there is nothing behind
   * it and leaving a figure there would be a debt nobody could account for.
   *
   * Settings are left alone either way, so a shop that erases its test bills is ready to trade
   * again rather than being asked for its own name.
   */
  eraseAll(keepCustomers?: boolean): Promise<void>;
  todaySummary(): Promise<TodaySummary>;

  listCustomers(): Promise<Customer[]>;
  /** Prefix match on name or phone, for the suggestions under the customer fields. */
  searchCustomers(query: string, limit: number): Promise<Customer[]>;
  getCustomer(id: string): Promise<Customer | null>;
  /** Matches on phone when one is given, so the same person is not stored twice. */
  upsertCustomer(input: CustomerInput): Promise<Customer>;
  deleteCustomer(id: string): Promise<boolean>;
  /** Marks this year's (or any year's) Diwali gift given, with a note, or takes it off (null). */
  setCustomerGift(id: string, year: number, gift: { at: string; note?: string } | null): Promise<Customer | null>;
  /** Customers whose last bill is older than `days`, oldest visit first. */
  inactiveCustomers(days: number): Promise<Customer[]>;

  /**
   * Money received with no bill. Moves `totalPaid` up by the amount, so the balance falls.
   * Null when there is no such customer.
   */
  createPayment(customerId: string, input: NewPayment): Promise<Payment | null>;
  /** Takes a payment back out of the customer's figures. Idempotent; null when there is none. */
  cancelPayment(id: string): Promise<Payment | null>;
  /** Newest first, by when the money was received. */
  listPayments(limit: number, customerId?: string, options?: PageOptions): Promise<Payment[]>;
  /**
   * Build 110: each customer's old balances (payments of kind 'oldBalance', not cancelled) added up
   * as what they owed, i.e. minus the amounts, by customer id. Every payment counts, however many;
   * customers with none are left out. Only `customerId`'s when given.
   */
  oldBalances(customerId?: string): Promise<Record<string, number>>;
  /**
   * The day a customer's balance became what it is: their newest bill or payment, passing over bills
   * the old balance was left out of (keepsBalanceDate, build 122). Null when they have neither.
   */
  balanceSince(customerId: string): Promise<string | null>;

  /**
   * Each customer's newest payment (build 115), any kind, cancelled ones left out, by customer id:
   * a payment or a balance update is a visit to the shop. Only `customerId`'s when given.
   */
  lastPaidAt(customerId?: string): Promise<Record<string, string>>;

  /** Newest first; a customer's own when `customerId` is given. */
  listQuotations(limit: number, customerId?: string, options?: PageOptions): Promise<Quotation[]>;
  getQuotation(no: number): Promise<Quotation | null>;
  getQuotationByClientId(clientId: string): Promise<Quotation | null>;
  /**
   * Numbers a quotation from its own counter and works out its total. Touches nothing else: no
   * customer's figures move, because a quotation is not a sale. Throws DuplicateClientId when
   * the device's id is already on file.
   */
  createQuotation(input: NewQuotation): Promise<Quotation>;
  /** Marks it billed (with the bill's number) or cancelled. Null when there is no such one. */
  setQuotationStatus(no: number, status: 'billed' | 'cancelled', billNo?: number): Promise<Quotation | null>;
  /**
   * A quotation changed in place: new lines, customer, note; the same number. Only an open one:
   * 'closed' when it is already a bill or cancelled. The customer's figures never move.
   */
  editQuotation(no: number, input: Omit<NewQuotation, 'clientId'>): Promise<Quotation | 'missing' | 'closed'>;
  /** Removes one for good. Its number is not given out again. */
  deleteQuotation(no: number): Promise<boolean>;

  /** Every stored record of the book, exactly as kept. What a backup holds. */
  snapshot(): Promise<BookSnapshot>;
  /**
   * Puts a whole book in place of the one there, as one change as far as the store allows: the
   * file store writes a new file and renames it over the old; Mongo fills side collections and
   * renames them over the live ones. Nothing is merged -- what is not in the book is gone.
   */
  replaceAll(book: BookSnapshot): Promise<void>;
};

/**
 * The whole book, as stored. Customers are the stored rows (running figures, no derived balance);
 * settings are the stored document, unmigrated, so a restore puts back exactly what was there.
 * `billNo` is the last number handed out -- higher than any bill when the newest were deleted,
 * which is why it travels on its own rather than being worked out from the bills.
 */
export type BookSnapshot = {
  settings: Record<string, unknown>;
  customers: Record<string, unknown>[];
  bills: Bill[];
  payments: Payment[];
  billNo: number;
  /**
   * The old item catalogue (the `items` collection), as raw stored rows. No route reads it any
   * more, but the shop's database still holds it, and a backup leaves nothing behind.
   *
   * A snapshot always has it. On the way back in it can be absent -- a version 1 or 2 backup
   * never carried it -- and absent means "leave the items there as they are", not "erase them":
   * a file that says nothing about the items is no reason to throw them away.
   */
  items?: Record<string, unknown>[];
  /**
   * Quotations and the last quotation number handed out. A snapshot always has both. On the way
   * back in either can be absent -- a backup from before quotations existed -- and absent means
   * "leave the live ones as they are", the same rule as `items`.
   */
  quotations?: Quotation[];
  quotationNo?: number;
};

/**
 * Every collection either store keeps, by its MongoDB name. The backup carries each one (the
 * `billNo` counter travels as `counters`), the Mongo store refuses to take a backup of a database
 * holding a collection not named here, and restoretest fails when a store holds something this
 * list or the backup leaves out. A new collection goes here first, or it is not backed up.
 */
export const BOOK_COLLECTIONS = ['settings', 'customers', 'bills', 'payments', 'counters', 'items', 'quotations'] as const;

/** Midnight-to-midnight in the server's own timezone, which is the shop's day. */
export function dayBounds(now = new Date()): { start: Date; end: Date } {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}



/**
 * Readable ids, so the data stays legible if anyone looks at the collection directly.
 *
 * The suffix used to be the last four base-36 characters of the clock, which repeat every
 * 36^4 milliseconds -- about twenty-eight minutes. A customer saved with no phone number drew
 * from that, and one with no English name had no slug either, so every such customer was
 * `customer-XXXX` out of the same small space. Two of them landing on the same id is rejected by
 * the unique index, and what the shop saw was "Something went wrong on the server" when they
 * tried to save a customer with a Kannada name and no phone.
 *
 * The whole timestamp, and randomness after it. Still legible, and no longer a lottery.
 */
export function makeCustomerId(name: string, phone: string): string {
  const digits = normalisePhone(phone);
  if (digits) return 'p' + digits;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const stamp = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return (slug || 'customer') + '-' + stamp + rand;
}

export function customerBalance(c: { totalBilled: number; totalPaid: number }): number {
  return Math.round((c.totalBilled - c.totalPaid) * 100) / 100;
}

/**
 * The update document for "set these fields, and seed the rest if the row is new".
 *
 * MongoDB rejects an update whose operators touch the same path twice -- error 40,
 * ConflictingUpdateOperators -- so a field in `$set` must not also appear in `$setOnInsert`. It
 * did: settings were saved with `{ $set: patch, $setOnInsert: { ...DEFAULT_SETTINGS } }`, and
 * every settings field is in the defaults, so *every* save failed against Atlas with a 500 while
 * passing against the JSON file store the tests drive. The shop found it by trying to rename
 * itself.
 *
 * Empty operators are left out entirely: Mongo rejects `$set: {}` as well.
 */
export function upsertDoc(
  patch: Record<string, unknown>,
  seed: Record<string, unknown>,
): Record<string, Record<string, unknown>> {
  const onInsert: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(seed)) {
    if (!(k in patch)) onInsert[k] = v;
  }
  const doc: Record<string, Record<string, unknown>> = {};
  if (Object.keys(patch).length > 0) doc.$set = patch;
  if (Object.keys(onInsert).length > 0) doc.$setOnInsert = onInsert;
  return doc;
}

/** The cutoff a customer must have been seen after to count as active. */
export function inactiveCutoff(days: number, now = new Date()): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/** Their gifts with `year`'s replaced: the new one put in, or none. Newest year first. */
export function withGift(gifts: CustomerGift[] | undefined, year: number, gift: { at: string; note?: string } | null): CustomerGift[] {
  const rest = (gifts ?? []).filter((g) => g.year !== year);
  if (gift) rest.push({ year, at: gift.at, ...(gift.note ? { note: gift.note } : {}) });
  return rest.sort((a, b) => b.year - a.year);
}
