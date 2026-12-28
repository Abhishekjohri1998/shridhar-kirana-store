import { promises as fs } from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SETTINGS, migrateSettings, advanceFor, billTotal, liteBill, customerMatches, lastPriceOf, digitalPart, keepsBalanceDate, moneyIn, round2, roundToStep,
  type Bill, type Customer, type Item, type Payment, type Quotation, type Settings, type TodaySummary,
  type CustomerGift,
} from '@shridhar/shared';
import {
  DuplicateClientId, contactsOf, customerBalance, dayBounds, inactiveCutoff, makeCustomerId, makePaymentId,
  type BookSnapshot, type NewBill, type Repo,
  withGift,
} from './types';

type CustomerRow = {
  id: string;
  name: string;
  /** Their name on a Kannada keypad. Absent on every row written before the field existed. */
  nameKn?: string;
  phone: string;
  /** Every number, `phone` first, and the WhatsApp one. Absent on older rows. */
  phones?: string[];
  whatsapp?: string;
  /** Where to deliver, and anything worth remembering. Absent on rows written before they
   *  existed, which reads as empty. */
  address?: string;
  notes?: string;
  /** Other names and town; absent on rows written before they existed. */
  aliases?: string[];
  town?: string;
  preferredName?: string;
  since: string;
  totalBilled: number;
  totalPaid: number;
  billCount: number;
  lastVisit: string | null;
  balanceOutAt?: string;
  gifts?: CustomerGift[];
};

type Db = {
  items: Item[];
  bills: Bill[];
  customers: CustomerRow[];
  payments: Payment[];
  settings: Settings;
  billNo: number;
  /** Quotations, with their own numbers. Absent in a file written before they existed. */
  quotations: Quotation[];
  quotationNo: number;
};

const EMPTY: Db = {
  items: [], bills: [], customers: [], payments: [], settings: { ...DEFAULT_SETTINGS }, billNo: 0, quotations: [], quotationNo: 0,
};

/**
 * Stand-in for MongoDB until the connection string arrives. One JSON file, writes serialised
 * through a single promise chain and committed by rename so a crash mid-write cannot leave a
 * half-written file. Good enough to build and demo against; not something to run a shop on.
 */
export async function createFileRepo(dir: string): Promise<Repo> {
  const file = path.join(dir, 'db.json');
  await fs.mkdir(dir, { recursive: true });

  let db: Db = EMPTY;
  try {
    db = { ...EMPTY, ...(JSON.parse(await fs.readFile(file, 'utf8')) as Partial<Db>) };
  } catch {
    // No file yet, or it is unreadable -- start empty and write on the first change.
  }

  let queue: Promise<unknown> = Promise.resolve();
  /** Runs mutations one at a time, so two requests cannot both read-modify-write the same file. */
  function serial<T>(fn: () => Promise<T> | T): Promise<T> {
    const run = queue.then(fn, fn);
    queue = run.catch(() => undefined);
    return run;
  }

  async function flush(): Promise<void> {
    const tmp = file + '.tmp';
    await fs.writeFile(tmp, JSON.stringify(db, null, 2), 'utf8');
    await fs.rename(tmp, file);
  }

  const toCustomer = (row: CustomerRow): Customer => {
    // Never a stored oldBalance (build 110): it is worked out per answer, and a backup restored from
    // the API's own shape could have written a stale one onto the record.
    const { oldBalance: _stale, ...rest } = row as CustomerRow & { oldBalance?: unknown };
    return {
      ...rest,
      phones: row.phones && row.phones.length ? row.phones : row.phone ? [row.phone] : [],
      whatsapp: row.whatsapp ?? '',
      balance: customerBalance(row),
    };
  };
  /*
   * When a customer was last in (build 107): their newest bill or payment, which is the day their
   * old balance became what it is. It dates the "Old bal." line; it used to be the newest unpaid
   * bill, which stayed on an old date after they came in and paid. A bill the old balance was left
   * out of, and which was paid itself, does not count: the balance keeps the date it had (build 122).
   */
  const lastSeen = (customerId: string, notBill?: number): string | null => {
    let at: string | null = null;
    for (const b of db.bills) {
      if (b.customer?.id === customerId && !b.cancelled && b.no !== notBill && !keepsBalanceDate(b) && (at == null || b.at > at)) at = b.at;
    }
    for (const p of db.payments ?? []) {
      if (p.customerId === customerId && !p.cancelled && (at == null || p.at > at)) at = p.at;
    }
    return at;
  };
  if (!Array.isArray(db.payments)) db.payments = [];
  if (!Array.isArray(db.quotations)) db.quotations = [];
  if (typeof db.quotationNo !== 'number') db.quotationNo = 0;

  return {
    kind: 'file',


    async getSettings() {
      return migrateSettings(db.settings);
    },

    updateSettings(patch) {
      return serial(async () => {
        db.settings = migrateSettings({ ...db.settings, ...patch });
        await flush();
        return { ...db.settings };
      });
    },

    async listBills(limit, customerId, options = {}) {
      const { since, lite, editedAfter, skip = 0 } = options;
      const mine = db.bills.filter((b) => (customerId ? b.customer?.id === customerId : true))
        .filter((b) => (editedAfter ? (b.editedAt ?? '') > editedAfter : true));
      const picked = since != null
        ? mine.filter((b) => b.no > since).sort((a, b) => a.no - b.no).slice(0, limit).reverse()
        : mine.sort((a, b) => b.no - a.no).slice(skip, skip + limit);
      return lite ? picked.map(liteBill) : picked;
    },

    async getBill(no) {
      return db.bills.find((b) => b.no === no) ?? null;
    },

    async getBillByClientId(clientId) {
      return db.bills.find((b) => b.clientId === clientId) ?? null;
    },

    async lastPrice(ask) {
      return lastPriceOf(ask, db.bills);
    },

    createBill({ lines, customerId, paid, digital, showBalance, balanceOut, hideNames, note, roundTo, draftId, clientId }: NewBill) {
      return serial(async () => {
        // Checked inside the queue, so two copies of one save racing each other cannot both pass.
        if (clientId && db.bills.some((b) => b.clientId === clientId)) throw new DuplicateClientId(clientId);
        const exact = billTotal(lines);
        const total = roundToStep(exact, roundTo ?? 0);
        const roundOff = round2(total - exact);

        let row: CustomerRow | undefined;
        let previousBalance = 0;
        let previousBalanceAt: string | null = null;
        /** The old balance left out of this bill: only when there is one. */
        let out = false;
        if (customerId) row = db.customers.find((c) => c.id === customerId);
        // Paid ahead: that much comes off this bill, so "paid in full" is the rest.
        const advance = row ? advanceFor(customerBalance(row), total) : 0;
        const takings = round2(paid ?? total - advance);
        if (customerId) {
          if (row) {
            // Both read before the figures move: this store mutates the row in place, so there
            // is no "before" to go back to afterwards. The mongo store reaches the same number
            // by subtracting this bill back out of the after state.
            previousBalance = customerBalance(row);
            previousBalanceAt = lastSeen(customerId);

            // Roll the running figures forward first, so the balance on the slip is the balance
            // after this bill.
            row.totalBilled = round2(row.totalBilled + total);
            row.totalPaid = round2(row.totalPaid + takings);
            row.billCount += 1;
            row.lastVisit = new Date().toISOString();
            out = balanceOut === true && previousBalance > 0;
            if (keepsBalanceDate({ balanceOut: out, total, paid: takings })) row.balanceOutAt = row.lastVisit;
          }
        }

        db.billNo += 1;
        const bill: Bill = {
          no: db.billNo,
          at: new Date().toISOString(),
          ...(row
            ? {
                customer: {
                  id: row.id, name: row.name, nameKn: row.nameKn ?? '', phone: row.phone,
                },
              }
            : {}),
          lines,
          total,
          paid: takings,
          ...(digital == null ? {} : { digital: digitalPart(takings, digital) }),
          balance: row ? customerBalance(row) : round2(total - takings),
          previousBalance,
          previousBalanceAt: previousBalance === 0 ? null : previousBalanceAt,
          showBalance: out ? false : showBalance ?? false,
          ...(out ? { balanceOut: true } : {}),
          ...(hideNames ? { hideNames: true } : {}),
          note: note ?? '',
          ...(roundOff !== 0 ? { roundOff } : {}),
          ...(advance > 0 ? { advance } : {}),
          roundTo: roundTo ?? 0,
          ...(draftId ? { draftId } : {}),
          ...(clientId ? { clientId } : {}),
        };
        db.bills.push(bill);
        await flush();
        return bill;
      });
    },

    editBill(no, { lines, customerId, paid, digital, showBalance, balanceOut, hideNames, note, roundTo, at }) {
      return serial(async () => {
        const bill = db.bills.find((b) => b.no === no);
        if (!bill) return 'missing';
        if (bill.cancelled) return 'cancelled';
        const exact = billTotal(lines);
        const total = roundToStep(exact, roundTo ?? 0);
        const roundOff = round2(total - exact);

        // Out of the customer it had, as a cancel would.
        const oldRow = bill.customer ? db.customers.find((c) => c.id === bill.customer?.id) : undefined;
        if (oldRow) {
          oldRow.totalBilled = round2(oldRow.totalBilled - bill.total);
          oldRow.totalPaid = round2(oldRow.totalPaid - bill.paid);
          oldRow.billCount = Math.max(0, oldRow.billCount - 1);
        }
        const row = customerId ? db.customers.find((c) => c.id === customerId) : undefined;
        const same = row != null && oldRow != null && row.id === oldRow.id;
        // The same customer: what they owed before this bill stays what it was. Another customer:
        // what they owe now, as for a new bill.
        const previousBalance = row ? (same ? round2(bill.previousBalance ?? 0) : customerBalance(row)) : 0;
        const advance = row ? advanceFor(previousBalance, total) : 0;
        const takings = round2(paid ?? total - advance);
        let previousBalanceAt: string | null = null;
        if (row && same) previousBalanceAt = bill.previousBalanceAt ?? null;
        else if (row) {
          previousBalanceAt = lastSeen(row.id, no);
        }
        if (row) {
          row.totalBilled = round2(row.totalBilled + total);
          row.totalPaid = round2(row.totalPaid + takings);
          row.billCount += 1;
          if (!same) row.lastVisit = new Date().toISOString();
        }

        if (row) bill.customer = { id: row.id, name: row.name, nameKn: row.nameKn ?? '', phone: row.phone };
        else delete bill.customer;
        bill.lines = lines;
        bill.total = total;
        bill.paid = takings;
        // An older app sends no split: the one the bill has stays, within what is now paid.
        const split = digital ?? bill.digital;
        if (split != null) bill.digital = digitalPart(takings, split); else delete bill.digital;
        bill.balance = row ? round2(previousBalance + total - takings) : round2(total - takings);
        bill.previousBalance = previousBalance;
        bill.previousBalanceAt = previousBalance === 0 ? null : previousBalanceAt;
        const out = balanceOut === true && row != null && previousBalance > 0;
        if (out) bill.balanceOut = true; else delete bill.balanceOut;
        bill.showBalance = Boolean(showBalance && row && !out);
        // Their balance may be older than their last visit now: the server is asked for its date.
        if (row?.lastVisit && keepsBalanceDate({ balanceOut: out, total, paid: takings })) row.balanceOutAt = row.lastVisit;
        if (hideNames) bill.hideNames = true; else delete bill.hideNames;
        bill.note = note ?? '';
        if (roundOff !== 0) bill.roundOff = roundOff; else delete bill.roundOff;
        if (advance > 0) bill.advance = advance; else delete bill.advance;
        bill.roundTo = roundTo ?? 0;
        if (at) bill.at = at;
        bill.rev = (bill.rev ?? 1) + 1;
        bill.editedAt = new Date().toISOString();
        await flush();
        return { ...bill };
      });
    },

    cancelBill(no) {
      // Serialised, so the read-then-write cannot interleave and subtract twice.
      return serial(async () => {
        const bill = db.bills.find((b) => b.no === no);
        if (!bill) return null;
        // Already cancelled is not an error, and must not subtract a second time.
        if (bill.cancelled) return { ...bill };

        bill.cancelled = true;
        bill.cancelledAt = new Date().toISOString();
        if (bill.customer) {
          const row = db.customers.find((c) => c.id === bill.customer?.id);
          if (row) {
            row.totalBilled = round2(row.totalBilled - bill.total);
            row.totalPaid = round2(row.totalPaid - bill.paid);
            row.billCount = Math.max(0, row.billCount - 1);
          }
        }
        await flush();
        return { ...bill };
      });
    },

    deleteBill(no, force) {
      return serial(async () => {
        const bill = db.bills.find((b) => b.no === no);
        if (!bill) return 'missing' as const;

        // A live bill's money is still in the customer's totals. Cancelling is what takes it
        // out, so a forced delete does that first -- the same arithmetic cancelBill runs, not a
        // second copy of it sitting here waiting to disagree.
        if (!bill.cancelled) {
          if (!force) return 'live' as const;
          bill.cancelled = true;
          bill.cancelledAt = new Date().toISOString();
          if (bill.customer) {
            const row = db.customers.find((c) => c.id === bill.customer?.id);
            if (row) {
              row.totalBilled = round2(row.totalBilled - bill.total);
              row.totalPaid = round2(row.totalPaid - bill.paid);
              row.billCount = Math.max(0, row.billCount - 1);
            }
          }
        }

        db.bills = db.bills.filter((b) => b.no !== no);
        // db.billNo is left where it is: the number is spent, not returned to the pile.
        await flush();
        return 'deleted' as const;
      });
    },

    setLineGiven(no, index, given) {
      return serial(async () => {
        const bill = db.bills.find((b) => b.no === no);
        const line = bill?.lines[index];
        if (!bill || !line) return 'missing' as const;
        if (bill.cancelled) return 'cancelled' as const;
        if ((line.given ?? false) !== given) {
          line.given = given;
          await flush();
        }
        return 'ok' as const;
      });
    },

    setBillHideNames(no, hideNames) {
      return serial(async () => {
        const bill = db.bills.find((b) => b.no === no);
        if (!bill) return null;
        if ((bill.hideNames ?? false) !== hideNames) {
          if (hideNames) bill.hideNames = true;
          else delete bill.hideNames;
          await flush();
        }
        return { ...bill };
      });
    },

    eraseAll(keepCustomers) {
      return serial(async () => {
        db.bills = [];
        db.payments = [];
        if (keepCustomers) {
          // The four fields createBill adds to and cancelBill takes from. Zeroing them is what
          // "no bills" means for a customer; the name and the phone number are left alone.
          db.customers = db.customers.map((c) => ({
            ...c, totalBilled: 0, totalPaid: 0, billCount: 0, lastVisit: null,
          }));
        } else {
          db.customers = [];
        }
        db.billNo = 0;
        db.quotations = [];
        db.quotationNo = 0;
        // db.settings survives: a shop that clears its test bills should not be asked its name.
        await flush();
      });
    },

    async todaySummary(): Promise<TodaySummary> {
      const { start, end } = dayBounds();
      // A cancelled bill is not a sale, though it keeps its own date.
      const today = db.bills.filter((b) => {
        if (b.cancelled) return false;
        const t = new Date(b.at).getTime();
        return t >= start.getTime() && t < end.getTime();
      });
      const payments = db.payments.filter((p) => {
        const t = new Date(p.at).getTime();
        return !p.cancelled && t >= start.getTime() && t < end.getTime();
      });
      return { count: today.length, total: round2(today.reduce((s, b) => s + b.total, 0)), ...moneyIn(today, payments) };
    },

    async listCustomers() {
      return [...db.customers].sort((a, b) => a.name.localeCompare(b.name)).map(toCustomer);
    },

    async searchCustomers(query, limit) {
      if (!query.trim()) return [];
      return db.customers
        .filter((c) => customerMatches(c, query))
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, limit)
        .map(toCustomer);
    },

    async getCustomer(id) {
      const row = db.customers.find((c) => c.id === id);
      return row ? toCustomer(row) : null;
    },

    upsertCustomer({ id, name, nameKn, phone, phones, address, notes, whatsapp, aliases, town, preferredName }) {
      return serial(async () => {
        const contacts = contactsOf({ phone, phones, whatsapp });
        const digits = contacts.phone;
        // Found by id, or by phone when one is given -- which is what stops the same person
        // being saved twice as they get re-entered at the counter.
        const existing = id
          ? db.customers.find((c) => c.id === id)
          : digits
            ? db.customers.find((c) => c.phone === digits)
            : undefined;

        if (existing) {
          existing.name = name;
          existing.nameKn = nameKn ?? '';
          existing.phone = digits;
          existing.phones = contacts.phones;
          existing.whatsapp = contacts.whatsapp;
          existing.address = address ?? '';
          existing.notes = notes ?? '';
          if (aliases !== undefined) existing.aliases = aliases;
          if (town !== undefined) existing.town = town;
          if (preferredName !== undefined) {
            if (preferredName) existing.preferredName = preferredName;
            else delete existing.preferredName;
          }
          await flush();
          return toCustomer(existing);
        }

        const fresh: CustomerRow = {
          id: id ?? makeCustomerId(name || (nameKn ?? ''), digits),
          name,
          nameKn: nameKn ?? '',
          phone: digits,
          phones: contacts.phones,
          whatsapp: contacts.whatsapp,
          address: address ?? '',
          notes: notes ?? '',
          ...(aliases?.length ? { aliases } : {}),
          ...(town ? { town } : {}),
          ...(preferredName ? { preferredName } : {}),
          since: new Date().toISOString(),
          totalBilled: 0,
          totalPaid: 0,
          billCount: 0,
          lastVisit: null,
        };
        db.customers.push(fresh);
        await flush();
        return toCustomer(fresh);
      });
    },

    setCustomerGift(id, year, gift) {
      return serial(async () => {
        const row = db.customers.find((c) => c.id === id);
        if (!row) return null;
        const gifts = withGift(row.gifts, year, gift);
        if (gifts.length) row.gifts = gifts;
        else delete row.gifts;
        await flush();
        return toCustomer(row);
      });
    },

    deleteCustomer(id) {
      return serial(async () => {
        const before = db.customers.length;
        db.customers = db.customers.filter((c) => c.id !== id);
        if (db.customers.length === before) return false;
        await flush();
        return true;
      });
    },

    createPayment(customerId, { amount, digital, at, note, kind }) {
      return serial(async () => {
        const row = db.customers.find((c) => c.id === customerId);
        if (!row) return null;
        const now = new Date().toISOString();
        const payment: Payment = {
          id: makePaymentId(), customerId, amount: round2(amount),
          ...(digital == null ? {} : { digital: digitalPart(round2(amount), digital) }),
          at: at ?? now, note: note ?? '', createdAt: now,
          ...(kind ? { kind } : {}),
        };
        row.totalPaid = round2(row.totalPaid + payment.amount);
        // A payment or a balance update is a visit (build 115): the list's "last in" follows it.
        if (!row.lastVisit || payment.at > row.lastVisit) row.lastVisit = payment.at;
        db.payments.push(payment);
        await flush();
        return { ...payment };
      });
    },

    cancelPayment(id) {
      return serial(async () => {
        const payment = db.payments.find((p) => p.id === id);
        if (!payment) return null;
        if (payment.cancelled) return { ...payment };
        payment.cancelled = true;
        payment.cancelledAt = new Date().toISOString();
        const row = db.customers.find((c) => c.id === payment.customerId);
        if (row) row.totalPaid = round2(row.totalPaid - payment.amount);
        await flush();
        return { ...payment };
      });
    },

    async listPayments(limit, customerId, { skip = 0 } = {}) {
      return db.payments
        .filter((p) => (customerId ? p.customerId === customerId : true))
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(skip, skip + limit)
        .map((p) => ({ ...p }));
    },

    async balanceSince(customerId) {
      return lastSeen(customerId);
    },

    async oldBalances(customerId) {
      const out: Record<string, number> = {};
      for (const p of db.payments) {
        if (p.kind !== 'oldBalance' || p.cancelled) continue;
        if (customerId && p.customerId !== customerId) continue;
        out[p.customerId] = round2((out[p.customerId] ?? 0) - p.amount);
      }
      return out;
    },

    async lastPaidAt(customerId) {
      const out: Record<string, string> = {};
      for (const p of db.payments) {
        if (p.cancelled || (customerId && p.customerId !== customerId)) continue;
        if (!out[p.customerId] || p.at > out[p.customerId]!) out[p.customerId] = p.at;
      }
      return out;
    },

    async inactiveCustomers(days) {
      const cutoff = inactiveCutoff(days).getTime();
      return db.customers
        .filter((c) => c.billCount > 0 && c.lastVisit != null && new Date(c.lastVisit).getTime() < cutoff)
        .sort((a, b) => String(a.lastVisit).localeCompare(String(b.lastVisit)))
        .map(toCustomer);
    },

    async listQuotations(limit, customerId, { skip = 0, lite } = {}) {
      return db.quotations
        .filter((q) => (customerId ? q.customer?.id === customerId : true))
        .sort((a, b) => b.no - a.no)
        .slice(skip, skip + limit)
        .map((q) => (lite ? liteBill(q) : { ...q }));
    },

    async getQuotation(no) {
      const q = db.quotations.find((x) => x.no === no);
      return q ? { ...q } : null;
    },

    async getQuotationByClientId(clientId) {
      const q = db.quotations.find((x) => x.clientId === clientId);
      return q ? { ...q } : null;
    },

    createQuotation({ lines, customerId, hideNames, note, roundTo, clientId }) {
      return serial(async () => {
        if (clientId && db.quotations.some((q) => q.clientId === clientId)) throw new DuplicateClientId(clientId);
        const exact = billTotal(lines);
        const total = roundToStep(exact, roundTo ?? 0);
        const roundOff = round2(total - exact);
        // Read only, for the copy on the slip: a quotation moves none of the customer's figures.
        const row = customerId ? db.customers.find((c) => c.id === customerId) : undefined;
        const no = db.quotationNo + 1;
        const quotation: Quotation = {
          no,
          at: new Date().toISOString(),
          ...(row ? { customer: { id: row.id, name: row.name, nameKn: row.nameKn ?? '', phone: row.phone } } : {}),
          lines,
          total,
          roundTo: roundTo ?? 0,
          ...(roundOff !== 0 ? { roundOff } : {}),
          ...(hideNames ? { hideNames: true } : {}),
          note: note ?? '',
          status: 'open',
          ...(clientId ? { clientId } : {}),
        };
        const before = { list: db.quotations, no: db.quotationNo };
        db.quotations = [...db.quotations, quotation];
        db.quotationNo = no;
        try {
          await flush();
        } catch (err) {
          db.quotations = before.list;
          db.quotationNo = before.no;
          throw err;
        }
        return { ...quotation };
      });
    },

    setQuotationStatus(no, status, billNo) {
      return serial(async () => {
        const at = db.quotations.findIndex((q) => q.no === no);
        if (at < 0) return null;
        const now = new Date().toISOString();
        const old = db.quotations[at]!;
        const next: Quotation = status === 'billed'
          ? { ...old, status, ...(billNo != null ? { billNo } : {}), billedAt: now }
          : { ...old, status, cancelledAt: now };
        db.quotations = db.quotations.map((q, i) => (i === at ? next : q));
        await flush();
        return { ...next };
      });
    },

    editQuotation(no, { lines, customerId, hideNames, note, roundTo }) {
      return serial(async () => {
        const at = db.quotations.findIndex((q) => q.no === no);
        if (at < 0) return 'missing' as const;
        const old = db.quotations[at]!;
        if (old.status !== 'open') return 'closed' as const;
        const exact = billTotal(lines);
        const total = roundToStep(exact, roundTo ?? 0);
        const roundOff = round2(total - exact);
        const row = customerId ? db.customers.find((c) => c.id === customerId) : undefined;
        const { customer: _c, hideNames: _h, roundOff: _r, ...kept } = old;
        const next: Quotation = {
          ...kept,
          ...(row ? { customer: { id: row.id, name: row.name, nameKn: row.nameKn ?? '', phone: row.phone } } : {}),
          lines,
          total,
          roundTo: roundTo ?? 0,
          ...(roundOff !== 0 ? { roundOff } : {}),
          ...(hideNames ? { hideNames: true } : {}),
          note: note ?? '',
          rev: (old.rev ?? 1) + 1,
          editedAt: new Date().toISOString(),
        };
        const before = db.quotations;
        db.quotations = db.quotations.map((q, i) => (i === at ? next : q));
        try {
          await flush();
        } catch (err) {
          db.quotations = before;
          throw err;
        }
        return { ...next };
      });
    },

    deleteQuotation(no) {
      return serial(async () => {
        const before = db.quotations.length;
        db.quotations = db.quotations.filter((q) => q.no !== no);
        if (db.quotations.length === before) return false;
        // db.quotationNo stays: the number is spent.
        await flush();
        return true;
      });
    },

    // Through the queue, so a backup never catches a bill half-recorded. Copied, so nothing the
    // caller does to it reaches the live book.
    snapshot() {
      return serial(() => JSON.parse(JSON.stringify({
        settings: db.settings,
        customers: db.customers,
        bills: [...db.bills].sort((a, b) => a.no - b.no),
        payments: db.payments,
        billNo: db.billNo,
        items: Array.isArray(db.items) ? db.items : [],
        quotations: [...db.quotations].sort((a, b) => a.no - b.no),
        quotationNo: db.quotationNo,
      })) as BookSnapshot);
    },

    /*
     * One file written beside the old and renamed over it (flush), so a crash leaves either the
     * old book or the new, never a mixture. The catalogue (`items`) is replaced when the book
     * carries it, and left as it is when it does not (a version 1 or 2 backup).
     */
    replaceAll(book) {
      return serial(async () => {
        const before = db;
        const copy = JSON.parse(JSON.stringify(book)) as BookSnapshot;
        db = {
          ...db,
          settings: copy.settings as Settings,
          customers: copy.customers as CustomerRow[],
          bills: copy.bills,
          payments: copy.payments,
          billNo: copy.billNo,
          items: copy.items !== undefined ? (copy.items as unknown as Item[]) : db.items,
          // A backup from before quotations existed leaves the live ones as they are.
          quotations: copy.quotations !== undefined ? copy.quotations : db.quotations,
          quotationNo: copy.quotationNo !== undefined ? copy.quotationNo : db.quotationNo,
        };
        try {
          await flush();
        } catch (err) {
          db = before;
          throw err;
        }
      });
    },
  };
}
