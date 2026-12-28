import mongoose, { Schema, type Model } from 'mongoose';
import {
  DEFAULT_SETTINGS, migrateSettings, advanceFor, billTotal, customerMatches, itemNameKey, lastPriceOf, digitalPart, keepsBalanceDate, moneyIn, round2, roundToStep,
  type Bill, type BillLine, type Customer, type Ink, type Payment, type Quotation, type Settings, type TodaySummary,
  type CustomerGift,
} from '@shridhar/shared';
import {
  BOOK_COLLECTIONS, DuplicateClientId, contactsOf, customerBalance, dayBounds, inactiveCutoff, makeCustomerId, makePaymentId,
  upsertDoc, type BookSnapshot, type CustomerInput, type NewBill, type Repo,
  withGift,
} from './types';

/** What is actually stored for a customer: the running figures, without the derived balance. */
type CustomerDoc = {
  id: string;
  name: string;
  nameKn?: string;
  phone: string;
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

type SettingsDoc = Settings & { key: string };
type CounterDoc = { key: string; value: number };

const inkSchema = new Schema<Ink>(
  {
    w: { type: Number, required: true },
    h: { type: Number, required: true },
    strokes: { type: [[Number]], required: true },
  },
  { _id: false, versionKey: false },
);

const lineSchema = new Schema<BillLine>(
  {
    itemId: { type: String, required: true },
    // Blank on a handwritten line, and blank on a bare price with no description at all.
    // Not required. Every line of the slip is handwriting now, and handwriting has no typed name
    // -- `required` rejects an empty string, so this schema refused to save any bill at all.
    nameKn: { type: String, default: '' },
    nameEn: { type: String, default: '' },
    ink: { type: inkSchema, required: false },
    moreInk: { type: [inkSchema], required: false, default: undefined },
    lastMode: { type: String, required: false, enum: ['ink', 'text'], default: undefined },
    qty: { type: Number, required: true },
    rate: { type: Number, required: true },
    // Optional with a plain default, never `required: true` beside one -- that pairing on the
    // names above is what made every print return 500 and the reason schematest exists.
    given: { type: Boolean, required: false, default: false },
    inkRows: { type: Number, required: false, default: 1 },
    // Picked from the stock app's suggestions. Optional with no default: absent means a line
    // typed freely or written by hand, and that must stay distinguishable from an empty unit.
    unit: { type: String, required: false },
    stockItemId: { type: String, required: false },
    // The picked item's stock category (keeps lines grouped). Optional, no default.
    category: { type: String, required: false },
    // Left off the paper, still in the total. Optional, no default: absent prints as before.
    hidden: { type: Boolean, required: false },
  },
  { _id: false, versionKey: false },
);

const billCustomerSchema = new Schema(
  {
    id: { type: String, required: true },
    // Optional with a plain default -- never `required: true` beside one, the pairing that made
    // every print return 500 once. Mongoose takes '' for "missing" on a required string, so a
    // customer with no phone (or only a Kannada name) could not be billed.
    name: { type: String, required: false, default: '' },
    nameKn: { type: String, required: false, default: '' },
    phone: { type: String, required: false, default: '' },
  },
  { _id: false, versionKey: false },
);

const billSchema = new Schema<Bill>(
  {
    no: { type: Number, required: true, unique: true, index: true },
    at: { type: String, required: true },
    customer: { type: billCustomerSchema, required: false },
    lines: { type: [lineSchema], required: true },
    total: { type: Number, required: true },
    paid: { type: Number, required: true },
    // How much of `paid` was digital (build 121). Optional, no default: absent means nobody said.
    digital: { type: Number, required: false },
    balance: { type: Number, required: true },
    // Optional, and no `required: true` with a default -- that pairing on the line names is what
    // made every print return 500, and schematest exists because of it.
    previousBalance: { type: Number, required: false, default: 0 },
    previousBalanceAt: { type: String, required: false, default: null },
    cancelled: { type: Boolean, required: false, default: false },
    cancelledAt: { type: String, required: false, default: null },
    showBalance: { type: Boolean, required: true, default: false },
    // The old balance left out of this bill (build 122). Optional, no default: absent means it was in.
    balanceOut: { type: Boolean, required: false },
    // Optional, no default: absent means the names print. See Bill.hideNames.
    hideNames: { type: Boolean, required: false },
    note: { type: String, required: false, default: '' },
    // The stock link's two fields. Optional, never `required` beside a default -- see above.
    draftId: { type: String, required: false },
    roundOff: { type: Number, required: false },
    // The step that was asked for, and the device's id for the save. Optional, no defaults.
    roundTo: { type: Number, required: false },
    clientId: { type: String, required: false },
    // The advance this bill used, and its edit count and time. Optional, no defaults (schematest).
    advance: { type: Number, required: false },
    rev: { type: Number, required: false },
    editedAt: { type: String, required: false },
  },
  { versionKey: false },
);
// Bills are read newest first, the day summary scans one day, and a customer's history filters by id.
billSchema.index({ at: -1 });
billSchema.index({ 'customer.id': 1, no: -1 });
// A typed line's last price: found by stock's id, or by either name, newest bill first.
billSchema.index({ 'lines.stockItemId': 1, no: -1 });
billSchema.index({ 'lines.nameEn': 1, no: -1 });
billSchema.index({ 'lines.nameKn': 1, no: -1 });
// One bill per device save: a retried POST finds the first by this and is answered with it.
// Sparse, because every bill from before this existed has none.
billSchema.index({ clientId: 1 }, { unique: true, sparse: true });
// The list itself, newest first and `since` a number, rides the unique index on `no`.

/*
 * Quotations: bill-shaped, in their own collection with their own numbers, so nothing that reads
 * bills (the day's takings, a customer's figures, the stock app) can ever count one. The same
 * schema rules as the bill's: optional fields carry no `required: true` beside a default.
 */
const quotationSchema = new Schema<Quotation>(
  {
    no: { type: Number, required: true, unique: true, index: true },
    at: { type: String, required: true },
    customer: { type: billCustomerSchema, required: false },
    lines: { type: [lineSchema], required: true },
    total: { type: Number, required: true },
    roundTo: { type: Number, required: false },
    roundOff: { type: Number, required: false },
    hideNames: { type: Boolean, required: false },
    note: { type: String, required: false, default: '' },
    status: { type: String, required: false, default: 'open', enum: ['open', 'billed', 'cancelled'] },
    billNo: { type: Number, required: false },
    billedAt: { type: String, required: false },
    cancelledAt: { type: String, required: false },
    rev: { type: Number, required: false },
    editedAt: { type: String, required: false },
    clientId: { type: String, required: false },
  },
  { versionKey: false },
);
quotationSchema.index({ at: -1 });
quotationSchema.index({ 'customer.id': 1, no: -1 });
quotationSchema.index({ clientId: 1 }, { unique: true, sparse: true });

/** Mongo's "that key is taken" -- error 11000, however the driver happens to wrap it. */
function isDuplicateKey(err: unknown): boolean {
  const code = (err as { code?: unknown })?.code;
  return code === 11000 || code === 11001;
}

const customerSchema = new Schema<CustomerDoc>(
  {
    id: { type: String, required: true, unique: true, index: true },
    // All three optional with a plain default -- see the note on the bill's copy above. A
    // required phone refused every customer saved without one ("Path `phone` is required").
    name: { type: String, required: false, default: '' },
    nameKn: { type: String, required: false, default: '' },
    phone: { type: String, required: false, default: '' },
    // Optional, no `required` beside a default. Absent on older rows, read as [phone].
    phones: { type: [String], required: false, default: undefined },
    whatsapp: { type: String, required: false, default: '' },
    // Kept in the app only: a 58mm slip has no room for an address.
    address: { type: String, required: false, default: '' },
    notes: { type: String, required: false, default: '' },
    // Other names and town: optional, no required beside a default (schematest).
    aliases: { type: [String], required: false, default: undefined },
    town: { type: String, required: false, default: '' },
    // What the shop calls them (build 115). Optional, no required beside a default (schematest).
    preferredName: { type: String, required: false, default: '' },
    since: { type: String, required: true },
    totalBilled: { type: Number, required: true, default: 0 },
    totalPaid: { type: Number, required: true, default: 0 },
    billCount: { type: Number, required: true, default: 0 },
    lastVisit: { type: String, required: false, default: null },
    // The visit whose bill left the old balance out (build 122). Optional, no default.
    balanceOutAt: { type: String, required: false },
    // Diwali gifts, one per year (build 106). Optional, no default: absent until the first.
    gifts: {
      type: [new Schema({ year: { type: Number, required: true }, at: { type: String, required: true }, note: { type: String, required: false } }, { _id: false })],
      required: false,
      default: undefined,
    },
  },
  { versionKey: false },
);
customerSchema.index({ lastVisit: 1 });

const paymentSchema = new Schema<Payment>(
  {
    id: { type: String, required: true, unique: true, index: true },
    customerId: { type: String, required: true, index: true },
    amount: { type: Number, required: true },
    digital: { type: Number, required: false },
    at: { type: String, required: true },
    note: { type: String, required: false, default: '' },
    createdAt: { type: String, required: true },
    cancelled: { type: Boolean, required: false, default: false },
    cancelledAt: { type: String, required: false, default: null },
    kind: { type: String, required: false, enum: ['oldBalance'] },
  },
  { versionKey: false },
);
paymentSchema.index({ customerId: 1, at: -1 });

const settingsSchema = new Schema<SettingsDoc>(
  {
    key: { type: String, required: true, unique: true, default: 'shop' },
    // Not required: '' is a shop that wants no name on its bills (build 120), and fails `required`.
    shopName: { type: String, required: false },
    shopNameWas: { type: String, required: false },
    footer: { type: String, required: true },
    paper: { type: String, required: true, default: DEFAULT_SETTINGS.paper },
    language: { type: String, required: true, default: DEFAULT_SETTINGS.language },
    printSpeed: { type: String, required: false, default: 'fast' },
    printSpeedV: { type: Number, required: false },
    // Optional with a plain default, never `required: true` alongside one -- that pairing is
    // what made every print return 500 once, and schematest exists because of it.
    gstin: { type: String, required: false, default: '' },
    shopNameKn: { type: String, required: false, default: '' },
    // The address under the shop name, in each language. Optional, no `required` beside a default.
    shopAddress: { type: String, required: false, default: '' },
    shopAddressKn: { type: String, required: false, default: '' },
    shopPhone: { type: String, required: false, default: '' },
    footerKn: { type: String, required: false, default: '' },
    showRate: { type: Boolean, required: true },
    showGstin: { type: Boolean, required: false, default: true },
    // The old receipt setting, read only to migrate it (see migrateSettings). No default on
    // receiptStyle: absent means "never set", which falls back to hiddenReceipt.
    hiddenReceipt: { type: String, required: false },
    receiptStyle: { type: String, required: false },
    // Absent until the switch is first used: then the receipt follows `language`.
    receiptKannada: { type: Boolean, required: false },
    inactiveAfterDays: { type: Number, required: true, default: DEFAULT_SETTINGS.inactiveAfterDays },
    // No default on purpose: absent means "never set", which the first start fills from stock.
    roundTo: { type: Number, required: false },
    // Customer id -> ISO date the quiet notice was dismissed. Absent until the first dismissal.
    dismissedInactive: { type: Schema.Types.Mixed, required: false },
  },
  { versionKey: false },
);

const counterSchema = new Schema<CounterDoc>(
  { key: { type: String, required: true, unique: true }, value: { type: Number, required: true } },
  { versionKey: false },
);

/**
 * Registered when this module loads, not when a connection is made.
 *
 * Registration needs no database, and putting it here means the schemas can be validated in a
 * test that never connects -- which is what `npm run schematest` does. That test exists because a
 * schema saying `required` on a field the app always leaves empty made every bill unsaveable, and
 * nothing caught it: the pipeline test drives the JSON file store, which validates nothing.
 *
 * The explicit annotations matter. Without them the `??` yields a union TypeScript will not call.
 */
const Bills: Model<Bill> =
  (mongoose.models.Bill as Model<Bill> | undefined) ?? mongoose.model<Bill>('Bill', billSchema);
const Customers: Model<CustomerDoc> =
  (mongoose.models.Customer as Model<CustomerDoc> | undefined) ??
  mongoose.model<CustomerDoc>('Customer', customerSchema);
const SettingsModel: Model<SettingsDoc> =
  (mongoose.models.Settings as Model<SettingsDoc> | undefined) ??
  mongoose.model<SettingsDoc>('Settings', settingsSchema);
const Payments: Model<Payment> =
  (mongoose.models.Payment as Model<Payment> | undefined) ?? mongoose.model<Payment>('Payment', paymentSchema);
const Counters: Model<CounterDoc> =
  (mongoose.models.Counter as Model<CounterDoc> | undefined) ??
  mongoose.model<CounterDoc>('Counter', counterSchema);
const Quotations: Model<Quotation> =
  (mongoose.models.Quotation as Model<Quotation> | undefined) ??
  mongoose.model<Quotation>('Quotation', quotationSchema);

/**
 * The old item catalogue. Its model went with the /items routes, but the shop's database still
 * holds the collection, so the backup carries it as raw documents and a restore puts it back.
 */
const ITEMS = 'items';

/**
 * Every collection this store keeps: the five models and the catalogue. restoretest checks this
 * is exactly BOOK_COLLECTIONS, so a model added here without a place in the backup fails a test.
 */
export function mongoCollections(): string[] {
  return [Bills, Customers, SettingsModel, Payments, Counters, Quotations].map((m) => m.collection.collectionName).concat(ITEMS);
}

/** Collections of this database a backup would not carry. Must be none, or the backup refuses. */
async function uncoveredCollections(): Promise<string[]> {
  const db = mongoose.connection.db;
  if (!db) throw new Error('Not connected to MongoDB');
  const known: readonly string[] = BOOK_COLLECTIONS;
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
  // system.* is the server's own; `__restore` is a side copy from a restore that stopped.
  return names.filter((n) => !n.startsWith('system.') && !n.endsWith('__restore') && !known.includes(n));
}

/** A list of bills or quotations without their handwriting, taken off in the database (the shape of liteBill). */
const hadInk = {
  $or: [
    { $gt: [{ $size: { $ifNull: ['$$l.ink.strokes', []] } }, 0] },
    { $gt: [{ $size: { $ifNull: ['$$l.moreInk', []] } }, 0] },
  ],
};
const WITHOUT_INK = [
  {
    $addFields: {
      lines: {
        $map: {
          input: '$lines',
          as: 'l',
          in: {
            $mergeObjects: [
              {
                $arrayToObject: {
                  $filter: {
                    input: { $objectToArray: '$$l' },
                    as: 'f',
                    cond: { $not: [{ $in: ['$$f.k', ['ink', 'moreInk']] }] },
                  },
                },
              },
              { $cond: [hadInk, { hasInk: true }, {}] },
            ],
          },
        },
      },
    },
  },
  {
    $addFields: {
      hasInk: { $anyElementTrue: [{ $map: { input: '$lines', as: 'l', in: { $eq: ['$$l.hasInk', true] } } }] },
    },
  },
];

export async function createMongoRepo(uri: string): Promise<Repo> {
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });

  const strip = <T extends object>(doc: T): T => {
    const { _id, __v, ...rest } = doc as Record<string, unknown>;
    return rest as T;
  };

  const toCustomer = (doc: CustomerDoc): Customer => {
    // Never a stored oldBalance (build 110): it is worked out per answer. See the file store's copy.
    const { oldBalance: _stale, ...c } = strip(doc) as CustomerDoc & { oldBalance?: unknown };
    return {
      ...c,
      phones: c.phones && c.phones.length ? c.phones : c.phone ? [c.phone] : [],
      whatsapp: c.whatsapp ?? '',
      balance: customerBalance(c),
    };
  };

  /*
   * When a customer was last in (build 107): their newest bill or payment, the day their old
   * balance became what it is. See the file store's copy: a bill that left the old balance out and
   * was paid itself (keepsBalanceDate) is passed over.
   */
  const lastSeen = async (customerId: string, notBill?: number): Promise<string | null> => {
    const [bill, payment] = await Promise.all([
      Bills.findOne(
        {
          'customer.id': customerId, cancelled: { $ne: true }, ...(notBill != null ? { no: { $ne: notBill } } : {}),
          $or: [{ balanceOut: { $ne: true } }, { $expr: { $ne: ['$paid', '$total'] } }],
        },
        { at: 1 },
      ).sort({ at: -1 }).lean(),
      Payments.findOne({ customerId, cancelled: { $ne: true } }, { at: 1 }).sort({ at: -1 }).lean(),
    ]);
    const a = bill ? (bill as unknown as Bill).at : null;
    const b = payment ? (payment as unknown as Payment).at : null;
    return a && b ? (a > b ? a : b) : a ?? b;
  };

  // Named rather than returned inline, so deleteBill can reach cancelBill: the money has to go
  // back out through the one piece of code that knows how to move it.
  const repo: Repo = {
    kind: 'mongo',

    async getSettings() {
      const doc = await SettingsModel.findOneAndUpdate(
        { key: 'shop' },
        { $setOnInsert: { ...DEFAULT_SETTINGS, key: 'shop' } },
        { upsert: true, new: true },
      ).lean();
      const { key, ...rest } = strip(doc as unknown as SettingsDoc);
      return migrateSettings(rest as Record<string, unknown>);
    },

    async updateSettings(patch) {
      const doc = await SettingsModel.findOneAndUpdate(
        { key: 'shop' },
        upsertDoc(patch as Record<string, unknown>, { ...DEFAULT_SETTINGS, key: 'shop' }),
        { upsert: true, new: true },
      ).lean();
      const { key, ...rest } = strip(doc as unknown as SettingsDoc);
      return migrateSettings(rest as Record<string, unknown>);
    },

    async listBills(limit, customerId, options = {}) {
      const { since, lite, editedAfter } = options;
      // A page further back; a reader catching up (`since`) pages by number instead.
      const skip = since != null ? 0 : options.skip ?? 0;
      const filter: Record<string, unknown> = customerId ? { 'customer.id': customerId } : {};
      if (since != null) filter.no = { $gt: since };
      if (editedAfter) filter.editedAt = { $gt: editedAfter };
      // Catching up takes the bills just after `since`, oldest first, then hands them back newest
      // first like every list -- so a reader paging forward never skips one.
      const order = since != null ? 1 : -1;
      if (!lite) {
        const docs = await Bills.find(filter).sort({ no: order }).skip(skip).limit(limit).lean();
        const bills = docs.map((d) => strip(d as unknown as Bill));
        return since != null ? bills.reverse() : bills;
      }
      /*
       * Without the handwriting, which is nearly all of a bill's weight: the list that took eight
       * seconds and 880 KB was pen strokes. Done in the database, so the strokes never leave it.
       * Each line loses `ink` and `moreInk` and gains `hasInk` when it had any; the bill gains
       * `hasInk` when any line did. The same shape liteBill gives the file store.
       */
      const docs = await Bills.aggregate([
        { $match: filter },
        { $sort: { no: order } },
        { $skip: skip },
        { $limit: limit },
        { $sort: { no: -1 } },
        ...WITHOUT_INK,
        { $project: { _id: 0, __v: 0 } },
      ]);
      return docs as Bill[];
    },

    async getBill(no) {
      const doc = await Bills.findOne({ no }).lean();
      return doc ? strip(doc as unknown as Bill) : null;
    },

    async getBillByClientId(clientId) {
      const doc = await Bills.findOne({ clientId }).lean();
      return doc ? strip(doc as unknown as Bill) : null;
    },

    async lastPrice(ask) {
      /*
       * Mongo only narrows to the bills that could hold the item -- by stock's id, or by a name
       * spelled the way it was asked for or its lowercase -- newest first, a handful at most.
       * Which line and which customer win is decided by lastPriceOf, the same as the file store.
       */
      const key = itemNameKey(ask.name);
      const names = [...new Set([ask.name.trim(), key].filter(Boolean))];
      const or: Record<string, unknown>[] = [];
      if (ask.stockItemId) or.push({ 'lines.stockItemId': ask.stockItemId });
      if (names.length) or.push({ 'lines.nameEn': { $in: names } }, { 'lines.nameKn': { $in: names } });
      if (!or.length) return null;
      const base = { cancelled: { $ne: true }, $or: or };
      const newest = async (filter: Record<string, unknown>) =>
        (await Bills.find(filter).sort({ no: -1 }).limit(5).lean()).map((d) => strip(d as unknown as Bill));
      if (ask.customerId) {
        const theirs = lastPriceOf(ask, await newest({ ...base, 'customer.id': ask.customerId }));
        if (theirs) return theirs;
      }
      return lastPriceOf({ ...ask, customerId: undefined }, await newest(base));
    },

    async createBill({ lines, customerId, paid, digital, showBalance, balanceOut, hideNames, note, roundTo, draftId, clientId }) {
      // A save already on file is answered with that bill, before any money moves.
      if (clientId && (await Bills.exists({ clientId }))) throw new DuplicateClientId(clientId);
      const exact = billTotal(lines);
      // Rounded before anything moves, so the customer's figures move by the printed total.
      const total = roundToStep(exact, roundTo ?? 0);
      const roundOff = round2(total - exact);
      // Paid ahead: that much comes off this bill, so "paid in full" (no figure sent) is the rest.
      // Read before the $inc below, as previousBalanceAt is; the bill records what it used.
      let advance = 0;
      /** The old balance left out of this bill: only when there is one. */
      let out = false;
      if (customerId) {
        const had = await Customers.findOne({ id: customerId }).lean();
        if (had) {
          const owed = customerBalance(strip(had as unknown as CustomerDoc));
          advance = advanceFor(owed, total);
          out = balanceOut === true && owed > 0;
        }
      }
      const takings = round2(paid ?? total - advance);

      /*
       * When the balance was last added to: the newest earlier bill of theirs that was not
       * settled in full.
       *
       * Read here, before the customer's running figures move. Anything that throws between the
       * $inc below and the try/catch that compensates it would leave the ledger claiming money
       * for a bill that does not exist, so a lookup this incidental has no business living
       * inside that window. Served by the { 'customer.id': 1, no: -1 } index and stops at the
       * first match.
       *
       * The honest limit of this date: a customer can only reduce their balance by overpaying on
       * a later bill, so one who settles up in cash keeps the old date until they buy again.
       */
      let previousBalanceAt: string | null = null;
      if (customerId) {
        previousBalanceAt = await lastSeen(customerId);
      }

      let customerDoc: CustomerDoc | null = null;
      if (customerId) {
        // Roll the running figures forward first, so the balance printed on the slip is the
        // balance after this bill.
        const visit = new Date().toISOString();
        const updated = await Customers.findOneAndUpdate(
          { id: customerId },
          {
            $inc: { totalBilled: total, totalPaid: takings, billCount: 1 },
            $set: { lastVisit: visit, ...(keepsBalanceDate({ balanceOut: out, total, paid: takings }) ? { balanceOutAt: visit } : {}) },
          },
          { new: true },
        ).lean();
        customerDoc = updated ? strip(updated as unknown as CustomerDoc) : null;
      }

      // $inc on a single counter document is atomic, so two tills cannot take the same number.
      const counter = await Counters.findOneAndUpdate(
        { key: 'billNo' },
        { $inc: { value: 1 } },
        { upsert: true, new: true },
      ).lean();
      const no = (counter as unknown as CounterDoc).value;

      // The customer doc above is the state *after* this bill, so what they owed before is that
      // figure with this bill's own movement taken back out. No second read, and it cannot
      // disagree with `balance` by a paisa because it is derived from it.
      const balance = customerDoc ? customerBalance(customerDoc) : round2(total - takings);
      const previousBalance = customerDoc ? round2(balance - total + takings) : 0;

      const bill: Bill = {
        no,
        at: new Date().toISOString(),
        ...(customerDoc
          ? {
              customer: {
                id: customerDoc.id,
                name: customerDoc.name,
                nameKn: customerDoc.nameKn ?? '',
                phone: customerDoc.phone,
              },
            }
          : {}),
        lines,
        total,
        paid: takings,
        ...(digital == null ? {} : { digital: digitalPart(takings, digital) }),
        balance,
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

      try {
        await Bills.create(bill);
      } catch (err) {
        // The customer's totals were already moved. Put them back rather than leave the ledger
        // claiming money for a bill that does not exist.
        if (customerId) {
          await Customers.updateOne(
            { id: customerId },
            { $inc: { totalBilled: -total, totalPaid: -takings, billCount: -1 } },
          ).catch(() => undefined);
        }

        // Give the number back, but only if nobody has taken one since. A shopkeeper reads a gap
        // in the bill book as a missing bill, and a run of failures burned six numbers before
        // anyone noticed. The guard on `value: no` is what keeps two tills from ever sharing a
        // number: if another bill has already advanced the counter, the gap stays and that is the
        // safe outcome.
        await Counters.updateOne({ key: 'billNo', value: no }, { $inc: { value: -1 } })
          .catch(() => undefined);
        // Two copies of one save racing past the check above: the unique index stopped the
        // second, and it is the first bill's answer, not an error.
        if (clientId && isDuplicateKey(err) && /clientId/.test(String((err as Error).message))) {
          throw new DuplicateClientId(clientId);
        }
        throw err;
      }

      return bill;
    },

    async editBill(no, { lines, customerId, paid, digital, showBalance, balanceOut, hideNames, note, roundTo, at }) {
      const doc = await Bills.findOne({ no }).lean();
      if (!doc) return 'missing';
      const bill = strip(doc as unknown as Bill);
      if (bill.cancelled) return 'cancelled';
      const exact = billTotal(lines);
      const total = roundToStep(exact, roundTo ?? 0);
      const roundOff = round2(total - exact);
      const oldId = bill.customer?.id;
      const same = customerId != null && customerId === oldId;

      let fresh: CustomerDoc | null = null;
      if (customerId) {
        const had = await Customers.findOne({ id: customerId }).lean();
        fresh = had ? strip(had as unknown as CustomerDoc) : null;
      }
      // The same customer: what they owed before this bill stays what it was. Another: what they
      // owe now (this bill not on them yet), as for a new bill.
      const previousBalance = fresh ? (same ? round2(bill.previousBalance ?? 0) : customerBalance(fresh)) : 0;
      const advance = fresh ? advanceFor(previousBalance, total) : 0;
      const takings = round2(paid ?? total - advance);
      let previousBalanceAt: string | null = null;
      if (fresh && same) previousBalanceAt = bill.previousBalanceAt ?? null;
      else if (fresh) {
        previousBalanceAt = customerId ? await lastSeen(customerId, no) : null;
      }

      const out = balanceOut === true && fresh != null && previousBalance > 0;

      // An older app sends no split: the one the bill has stays, within what is now paid.
      const split = digital ?? bill.digital;
      const set: Record<string, unknown> = {
        lines, total, paid: takings,
        ...(split == null ? {} : { digital: digitalPart(takings, split) }),
        balance: fresh ? round2(previousBalance + total - takings) : round2(total - takings),
        previousBalance,
        previousBalanceAt: previousBalance === 0 ? null : previousBalanceAt,
        showBalance: Boolean(showBalance && fresh && !out),
        ...(out ? { balanceOut: true } : {}),
        note: note ?? '',
        roundTo: roundTo ?? 0,
        rev: (bill.rev ?? 1) + 1,
        editedAt: new Date().toISOString(),
        ...(at ? { at } : {}),
        ...(fresh ? { customer: { id: fresh.id, name: fresh.name, nameKn: fresh.nameKn ?? '', phone: fresh.phone } } : {}),
        ...(hideNames ? { hideNames: true } : {}),
        ...(roundOff !== 0 ? { roundOff } : {}),
        ...(advance > 0 ? { advance } : {}),
      };
      const unset: Record<string, ''> = {};
      if (!fresh) unset.customer = '';
      if (!hideNames) unset.hideNames = '';
      if (!out) unset.balanceOut = '';
      if (roundOff === 0) unset.roundOff = '';
      if (advance === 0) unset.advance = '';
      // Claimed on the revision it was read at: two edits racing cannot both land.
      const claimed = await Bills.findOneAndUpdate(
        { no, cancelled: { $ne: true }, ...(bill.rev ? { rev: bill.rev } : { rev: { $exists: false } }) },
        { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
        { new: true },
      ).lean();
      if (!claimed) return 'stale';

      // The money: out of the customer it had, onto the one it has now. Moved after the claim,
      // so a lost race moves nothing.
      if (oldId) {
        await Customers.updateOne({ id: oldId }, { $inc: { totalBilled: -bill.total, totalPaid: -bill.paid, billCount: -1 } });
      }
      if (fresh) {
        // Another customer's bill is a visit of theirs now. And with the old balance left out, their
        // balance may be older than their last visit: the server is asked for its date.
        const at = same ? fresh.lastVisit : new Date().toISOString();
        const visit = {
          ...(same || !at ? {} : { lastVisit: at }),
          ...(at && keepsBalanceDate({ balanceOut: out, total, paid: takings }) ? { balanceOutAt: at } : {}),
        };
        await Customers.updateOne(
          { id: fresh.id },
          { $inc: { totalBilled: total, totalPaid: takings, billCount: 1 }, ...(Object.keys(visit).length ? { $set: visit } : {}) },
        );
      }
      return strip(claimed as unknown as Bill);
    },

    async cancelBill(no) {
      /*
       * The mark is claimed first, with a guard on it not already being set, so two tills cannot
       * both subtract for the same bill. Only once that claim succeeds are the customer's figures
       * moved -- and if that fails, the mark comes back off, the same compensation createBill
       * does when the insert fails. The bill staying live is the safe end of a half-done cancel;
       * a ledger short of money is not.
       */
      const claimed = await Bills.findOneAndUpdate(
        { no, cancelled: { $ne: true } },
        { $set: { cancelled: true, cancelledAt: new Date().toISOString() } },
        { new: true },
      ).lean();

      if (!claimed) {
        // Either there is no such bill, or it was already cancelled -- which is not an error.
        const existing = await Bills.findOne({ no }).lean();
        return existing ? strip(existing as unknown as Bill) : null;
      }

      const bill = strip(claimed as unknown as Bill);
      if (bill.customer) {
        try {
          await Customers.updateOne(
            { id: bill.customer.id },
            { $inc: { totalBilled: -bill.total, totalPaid: -bill.paid, billCount: -1 } },
          );
        } catch (err) {
          await Bills.updateOne({ no }, { $set: { cancelled: false, cancelledAt: null } })
            .catch(() => undefined);
          throw err;
        }
      }
      return bill;
    },

    async deleteBill(no, force) {
      /*
       * Conditional on the bill already being cancelled, in the delete itself rather than in a
       * read beforehand: two tills could otherwise both see a cancelled bill and only one of
       * them be right about it by the time the delete lands.
       */
      const gone = await Bills.findOneAndDelete({ no, cancelled: true }).lean();
      if (gone) return 'deleted';

      // Nothing deleted: either it is live, or it was never there.
      const existing = await Bills.findOne({ no }).lean();
      if (!existing) return 'missing';
      if (!force) return 'live';

      // Asked for in one step. The cancel is what moves the money, and it is the only thing that
      // knows how -- so it runs first and the delete follows, rather than a second copy of the
      // arithmetic living here. If the delete then loses a race the bill is merely cancelled,
      // which is the safe end of a half-done job.
      await repo.cancelBill(no);
      const forced = await Bills.findOneAndDelete({ no, cancelled: true }).lean();
      return forced ? 'deleted' : 'missing';
    },

    async setLineGiven(no, index, given) {
      const doc = await Bills.findOne({ no }, { cancelled: 1, lines: 1 }).lean();
      const bill = doc as unknown as Bill | null;
      if (!bill || !bill.lines[index]) return 'missing';
      if (bill.cancelled) return 'cancelled';
      // One field of one line, by position. The cancelled guard is repeated in the filter so a
      // cancel landing between the read and this write cannot be ticked over.
      await Bills.updateOne(
        { no, cancelled: { $ne: true } },
        { $set: { ['lines.' + index + '.given']: given } },
      );
      return 'ok';
    },

    async setBillHideNames(no, hideNames) {
      // The one flag and nothing else, so a reprint setting cannot disturb the bill's figures.
      const doc = await Bills.findOneAndUpdate(
        { no },
        hideNames ? { $set: { hideNames: true } } : { $unset: { hideNames: 1 } },
        { new: true },
      ).lean();
      return doc ? strip(doc as unknown as Bill) : null;
    },

    async eraseAll(keepCustomers) {
      await Bills.deleteMany({});
      await Payments.deleteMany({});
      if (keepCustomers) {
        // The four fields createBill adds to and cancelBill takes from. Zeroing them is what
        // "no bills" means for a customer; the name and the phone number are left alone.
        await Customers.updateMany({}, {
          $set: { totalBilled: 0, totalPaid: 0, billCount: 0, lastVisit: null },
        });
      } else {
        await Customers.deleteMany({});
      }
      await Quotations.deleteMany({});
      // Back to the start of the book. Settings are deliberately untouched.
      await Counters.updateOne({ key: 'billNo' }, { $set: { value: 0 } }, { upsert: true });
      await Counters.updateOne({ key: 'quotationNo' }, { $set: { value: 0 } }, { upsert: true });
    },

    async listQuotations(limit, customerId, { skip = 0, lite } = {}) {
      const filter = customerId ? { 'customer.id': customerId } : {};
      if (lite) {
        return (await Quotations.aggregate([
          { $match: filter }, { $sort: { no: -1 } }, { $skip: skip }, { $limit: limit }, ...WITHOUT_INK, { $project: { _id: 0, __v: 0 } },
        ])) as Quotation[];
      }
      const docs = await Quotations.find(filter).sort({ no: -1 }).skip(skip).limit(limit).lean();
      return docs.map((d) => strip(d as unknown as Quotation));
    },

    async getQuotation(no) {
      const doc = await Quotations.findOne({ no }).lean();
      return doc ? strip(doc as unknown as Quotation) : null;
    },

    async getQuotationByClientId(clientId) {
      const doc = await Quotations.findOne({ clientId }).lean();
      return doc ? strip(doc as unknown as Quotation) : null;
    },

    async createQuotation({ lines, customerId, hideNames, note, roundTo, clientId }) {
      if (clientId && (await Quotations.exists({ clientId }))) throw new DuplicateClientId(clientId);
      const exact = billTotal(lines);
      const total = roundToStep(exact, roundTo ?? 0);
      const roundOff = round2(total - exact);
      // Read only, for the copy on the slip: a quotation moves none of the customer's figures.
      const row = customerId ? ((await Customers.findOne({ id: customerId }).lean()) as unknown as CustomerDoc | null) : null;
      const counter = await Counters.findOneAndUpdate(
        { key: 'quotationNo' },
        { $inc: { value: 1 } },
        { upsert: true, new: true },
      ).lean();
      const no = (counter as unknown as CounterDoc).value;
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
      try {
        await Quotations.create(quotation);
      } catch (err) {
        // Give the number back only if nobody has taken one since, as createBill does.
        await Counters.updateOne({ key: 'quotationNo', value: no }, { $inc: { value: -1 } }).catch(() => undefined);
        if (clientId && isDuplicateKey(err) && /clientId/.test(String((err as Error).message))) {
          throw new DuplicateClientId(clientId);
        }
        throw err;
      }
      return quotation;
    },

    async setQuotationStatus(no, status, billNo) {
      const now = new Date().toISOString();
      const set = status === 'billed'
        ? { status, billedAt: now, ...(billNo != null ? { billNo } : {}) }
        : { status, cancelledAt: now };
      const doc = await Quotations.findOneAndUpdate({ no }, { $set: set }, { new: true }).lean();
      return doc ? strip(doc as unknown as Quotation) : null;
    },

    async editQuotation(no, { lines, customerId, hideNames, note, roundTo }) {
      const old = (await Quotations.findOne({ no }).lean()) as unknown as Quotation | null;
      if (!old) return 'missing';
      if (old.status !== 'open') return 'closed';
      const exact = billTotal(lines);
      const total = roundToStep(exact, roundTo ?? 0);
      const roundOff = round2(total - exact);
      const row = customerId ? ((await Customers.findOne({ id: customerId }).lean()) as unknown as CustomerDoc | null) : null;
      const set: Record<string, unknown> = {
        lines,
        total,
        roundTo: roundTo ?? 0,
        note: note ?? '',
        rev: (old.rev ?? 1) + 1,
        editedAt: new Date().toISOString(),
        ...(row ? { customer: { id: row.id, name: row.name, nameKn: row.nameKn ?? '', phone: row.phone } } : {}),
        ...(roundOff !== 0 ? { roundOff } : {}),
        ...(hideNames ? { hideNames: true } : {}),
      };
      const unset: Record<string, 1> = {
        ...(row ? {} : { customer: 1 }),
        ...(roundOff !== 0 ? {} : { roundOff: 1 }),
        ...(hideNames ? {} : { hideNames: 1 }),
      };
      // Only while still open: billed or cancelled meanwhile on another device, it is left alone.
      const doc = await Quotations.findOneAndUpdate(
        { no, status: 'open' },
        { $set: set, ...(Object.keys(unset).length ? { $unset: unset } : {}) },
        { new: true },
      ).lean();
      return doc ? strip(doc as unknown as Quotation) : 'closed';
    },

    async deleteQuotation(no) {
      const r = await Quotations.deleteOne({ no });
      return r.deletedCount > 0;
    },

    async todaySummary(): Promise<TodaySummary> {
      const { start, end } = dayBounds();
      // A cancelled bill is not a sale. `at` is still its own date, so it would otherwise keep
      // counting towards the day it was written.
      const today = { at: { $gte: start.toISOString(), $lt: end.toISOString() }, cancelled: { $ne: true } };
      const [docs, payments] = await Promise.all([
        Bills.find(today).select({ total: 1, paid: 1, digital: 1 }).lean(),
        Payments.find(today).select({ amount: 1, digital: 1, kind: 1 }).lean(),
      ]);
      return {
        count: docs.length,
        total: round2(docs.reduce((s, d) => s + (d as unknown as Bill).total, 0)),
        ...moneyIn(docs as unknown as Bill[], payments as unknown as Payment[]),
      };
    },

    async listCustomers() {
      const docs = await Customers.find().sort({ name: 1 }).lean();
      return docs.map((d) => toCustomer(d as unknown as CustomerDoc));
    },

    async searchCustomers(query, limit) {
      if (!query.trim()) return [];
      /*
       * Matched here rather than in the query.
       *
       * A phonetic key cannot be compared by a regex against a name the database has never
       * reduced, and the point of the key is that every customer already in the book becomes
       * findable by typing English -- nothing re-entered, no backfill. So the names come back and
       * the matching happens in the one place both stores and both apps share.
       *
       * listCustomers() already returns every customer to the Customers page, so this is not a
       * new order of magnitude. If the shop ever has thousands rather than dozens, the answer is
       * to store searchKey(name) on the document and index it -- and then to backfill it.
       */
      const docs = await Customers.find().sort({ name: 1 }).lean();
      return docs
        .map((d) => toCustomer(d as unknown as CustomerDoc))
        .filter((c) => customerMatches(c, query))
        .slice(0, limit);
    },

    async getCustomer(id) {
      const doc = await Customers.findOne({ id }).lean();
      return doc ? toCustomer(doc as unknown as CustomerDoc) : null;
    },

    async upsertCustomer({ id, name, nameKn, phone, phones, address, notes, whatsapp, aliases, town, preferredName }) {
      const contacts = contactsOf({ phone, phones, whatsapp });
      const digits = contacts.phone;
      // An existing record is found by id, or by phone when one is given -- which is what stops
      // the same person being saved twice as they get re-entered at the counter.
      const existing = id
        ? await Customers.findOne({ id }).lean()
        : digits
          ? await Customers.findOne({ phone: digits }).lean()
          : null;

      if (existing) {
        const doc = await Customers.findOneAndUpdate(
          { id: (existing as unknown as CustomerDoc).id },
          { $set: {
            name, nameKn: nameKn ?? '', phone: digits, phones: contacts.phones,
            whatsapp: contacts.whatsapp, address: address ?? '', notes: notes ?? '',
            // Only when given: a save from an older app leaves them as they are.
            ...(aliases !== undefined ? { aliases } : {}),
            ...(town !== undefined ? { town } : {}),
            ...(preferredName !== undefined ? { preferredName } : {}),
          } },
          { new: true },
        ).lean();
        return toCustomer(doc as unknown as CustomerDoc);
      }

      const fresh: CustomerDoc = {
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
      try {
        await Customers.create(fresh);
      } catch (err) {
        // A customer that already holds this id. It should not happen now that the id carries
        // the whole clock and six random characters, but a save that fails is a customer the
        // shop cannot write down -- so it is worth one more try with a fresh id rather than a
        // 500 at the counter. Only for a duplicate key; anything else is a real fault and is
        // thrown on.
        if (!isDuplicateKey(err)) throw err;
        fresh.id = makeCustomerId(name || (nameKn ?? ''), digits);
        await Customers.create(fresh);
      }
      return toCustomer(fresh);
    },

    async setCustomerGift(id, year, gift) {
      const doc = await Customers.findOne({ id }).lean();
      if (!doc) return null;
      const gifts = withGift((doc as unknown as CustomerDoc).gifts, year, gift);
      const next = await Customers.findOneAndUpdate(
        { id },
        gifts.length ? { $set: { gifts } } : { $unset: { gifts: 1 } },
        { new: true },
      ).lean();
      return next ? toCustomer(next as unknown as CustomerDoc) : null;
    },

    async deleteCustomer(id) {
      const res = await Customers.deleteOne({ id });
      return res.deletedCount > 0;
    },

    async createPayment(customerId, { amount, digital, at, note, kind }) {
      const now = new Date().toISOString();
      const payment: Payment = {
        id: makePaymentId(), customerId, amount: round2(amount),
        ...(digital == null ? {} : { digital: digitalPart(round2(amount), digital) }),
        at: at ?? now, note: note ?? '', createdAt: now, cancelled: false, cancelledAt: null,
        ...(kind ? { kind } : {}),
      };
      // The figures first, and only for a customer who exists; undone if the record fails.
      // A payment or a balance update is a visit (build 115): `lastVisit` moves on to it, never back.
      const moved = await Customers.updateOne({ id: customerId }, { $inc: { totalPaid: payment.amount }, $max: { lastVisit: payment.at } });
      if (moved.matchedCount === 0) return null;
      try {
        await Payments.create(payment);
      } catch (err) {
        await Customers.updateOne({ id: customerId }, { $inc: { totalPaid: -payment.amount } })
          .catch(() => undefined);
        throw err;
      }
      return payment;
    },

    async cancelPayment(id) {
      // Claimed with a guard, as cancelBill does, so two tills cannot both take it back.
      const claimed = await Payments.findOneAndUpdate(
        { id, cancelled: { $ne: true } },
        { $set: { cancelled: true, cancelledAt: new Date().toISOString() } },
        { new: true },
      ).lean();
      if (!claimed) {
        const existing = await Payments.findOne({ id }).lean();
        return existing ? strip(existing as unknown as Payment) : null;
      }
      const payment = strip(claimed as unknown as Payment);
      try {
        await Customers.updateOne({ id: payment.customerId }, { $inc: { totalPaid: -payment.amount } });
      } catch (err) {
        await Payments.updateOne({ id }, { $set: { cancelled: false, cancelledAt: null } })
          .catch(() => undefined);
        throw err;
      }
      return payment;
    },

    async listPayments(limit, customerId, { skip = 0 } = {}) {
      // By _id too, so two taken in the same minute keep one order from page to page.
      const docs = await Payments.find(customerId ? { customerId } : {}).sort({ at: -1, _id: -1 }).skip(skip).limit(limit).lean();
      return docs.map((d) => strip(d as unknown as Payment));
    },

    balanceSince(customerId) {
      return lastSeen(customerId);
    },

    async oldBalances(customerId) {
      // One pass in the database, every payment counted: no limit, unlike listPayments.
      const rows = await Payments.aggregate<{ _id: string; sum: number }>([
        { $match: { kind: 'oldBalance', cancelled: { $ne: true }, ...(customerId ? { customerId } : {}) } },
        { $group: { _id: '$customerId', sum: { $sum: '$amount' } } },
      ]);
      const out: Record<string, number> = {};
      for (const r of rows) if (r._id != null) out[String(r._id)] = round2(-Number(r.sum) || 0);
      return out;
    },

    async lastPaidAt(customerId) {
      const rows = await Payments.aggregate<{ _id: string; at: string }>([
        { $match: { cancelled: { $ne: true }, ...(customerId ? { customerId } : {}) } },
        { $group: { _id: '$customerId', at: { $max: '$at' } } },
      ]);
      const out: Record<string, string> = {};
      for (const r of rows) if (r._id != null && typeof r.at === 'string') out[String(r._id)] = r.at;
      return out;
    },

    async inactiveCustomers(days) {
      const cutoff = inactiveCutoff(days).toISOString();
      const docs = await Customers.find({
        billCount: { $gt: 0 },
        lastVisit: { $ne: null, $lt: cutoff },
      })
        .sort({ lastVisit: 1 })
        .lean();
      return docs.map((d) => toCustomer(d as unknown as CustomerDoc));
    },

    async snapshot() {
      // A collection the backup does not know is one it would silently leave behind. Refused,
      // loudly: a backup that is trusted and incomplete is worse than none.
      const uncovered = await uncoveredCollections();
      if (uncovered.length) {
        throw new Error('The database holds ' + uncovered.join(', ') + ', which a backup does not carry. '
          + 'Update the server before taking a backup or restoring one.');
      }
      const [settingsDoc, customers, bills, payments, counter, items, quotations, quotationCounter] = await Promise.all([
        SettingsModel.findOne({ key: 'shop' }).lean(),
        Customers.find({}).lean(),
        Bills.find({}).sort({ no: 1 }).lean(),
        Payments.find({}).lean(),
        Counters.findOne({ key: 'billNo' }).lean(),
        mongoose.connection.db!.collection(ITEMS).find({}).sort({ _id: 1 }).toArray(),
        Quotations.find({}).sort({ no: 1 }).lean(),
        Counters.findOne({ key: 'quotationNo' }).lean(),
      ]);
      let settings: Record<string, unknown> = { ...DEFAULT_SETTINGS };
      if (settingsDoc) {
        const { key: _key, ...rest } = strip(settingsDoc as unknown as SettingsDoc);
        settings = rest as Record<string, unknown>;
      }
      return {
        settings,
        customers: customers.map((d) => strip(d as unknown as Record<string, unknown>)),
        bills: bills.map((d) => strip(d as unknown as Bill)),
        payments: payments.map((d) => strip(d as unknown as Payment)),
        billNo: (counter as unknown as CounterDoc | null)?.value ?? 0,
        items: items.map((d) => strip(d as unknown as Record<string, unknown>)),
        quotations: quotations.map((d) => strip(d as unknown as Quotation)),
        quotationNo: (quotationCounter as unknown as CounterDoc | null)?.value ?? 0,
      };
    },

    replaceAll(book) {
      return replaceMongoBook(book);
    },
  };

  return repo;
}

/** Inserted in slices, so a book of thousands of bills never becomes one enormous command. */
const SLICE = 500;

type IndexSpec = [Record<string, unknown>, Record<string, unknown>];

/** The indexes a raw collection has now (its `_id` aside), to build the same on its side copy. */
async function liveIndexes(name: string): Promise<IndexSpec[]> {
  const db = mongoose.connection.db;
  if (!db) return [];
  try {
    const all = await db.collection(name).listIndexes().toArray();
    return all
      .filter((ix) => ix.name !== '_id_')
      .map((ix) => {
        const { key, v: _v, ns: _ns, ...options } = ix as Record<string, unknown>;
        return [key as Record<string, unknown>, options] as IndexSpec;
      });
  } catch {
    return []; // No such collection yet: nothing to copy.
  }
}

/**
 * A whole book in place of the live one.
 *
 * Each collection is filled on the side (`<name>__restore`) with its indexes built there -- so a
 * duplicate bill number fails here, before anything live is touched -- and then all of them are
 * renamed over the live ones one after another. The slow part, writing every bill, happens while
 * the shop's book is still whole; the swap itself is a few quick renames.
 *
 * The item catalogue is in the plan only when the book carries it. A version 1 or 2 backup does
 * not, and then the live items are left exactly as they are.
 *
 * Should the server refuse a rename before anything has moved (some hosted tiers limit it), the
 * same writes are made inside one transaction instead. A rename failing part-way through is the
 * one case left half-done, which is what the safety backup the route takes first is for, and the
 * error says so.
 */
async function replaceMongoBook(book: BookSnapshot): Promise<void> {
  const db = mongoose.connection.db;
  if (!db) throw new Error('Not connected to MongoDB');

  // Other counters are carried across untouched; the bill number moves, and the quotation number
  // too when the book carries one (a backup from before quotations leaves it as it is).
  const moving = book.quotationNo !== undefined ? ['billNo', 'quotationNo'] : ['billNo'];
  const otherCounters = (await Counters.find({ key: { $nin: moving } }).lean())
    .map((d) => { const { _id, __v, ...rest } = d as unknown as Record<string, unknown>; return rest; });
  const quotationCounter = book.quotationNo !== undefined ? [{ key: 'quotationNo', value: book.quotationNo }] : [];
  const ofModel = (model: Model<any>, docs: Record<string, unknown>[]) => ({
    name: model.collection.collectionName,
    docs,
    indexes: model.schema.indexes() as unknown as IndexSpec[],
  });
  const plan: { name: string; docs: Record<string, unknown>[]; indexes: IndexSpec[] }[] = [
    ofModel(Bills, book.bills as unknown as Record<string, unknown>[]),
    ofModel(Customers, book.customers),
    ofModel(Payments, book.payments as unknown as Record<string, unknown>[]),
    ofModel(SettingsModel, [{ ...book.settings, key: 'shop' }]),
    ofModel(Counters, [...otherCounters, { key: 'billNo', value: book.billNo }, ...quotationCounter]),
  ];
  if (book.items !== undefined) plan.push({ name: ITEMS, docs: book.items, indexes: await liveIndexes(ITEMS) });
  if (book.quotations !== undefined) plan.push(ofModel(Quotations, book.quotations as unknown as Record<string, unknown>[]));
  const sideName = (name: string) => name + '__restore';
  const dropSide = async (name: string) => {
    await db.dropCollection(name).catch(() => undefined);
  };

  try {
    for (const { name: live, docs, indexes } of plan) {
      const name = sideName(live);
      await dropSide(name);
      await db.createCollection(name);
      const side = db.collection(name);
      for (let i = 0; i < docs.length; i += SLICE) {
        await side.insertMany(docs.slice(i, i + SLICE).map((d) => ({ ...d })), { ordered: true });
      }
      for (const [fields, options] of indexes) {
        await side.createIndex(fields as Record<string, 1 | -1>, options);
      }
    }
  } catch (err) {
    for (const { name } of plan) await dropSide(sideName(name));
    throw new Error('The backup could not be written, and nothing was changed: ' + (err as Error).message);
  }

  let swapped = 0;
  try {
    for (const { name } of plan) {
      await db.renameCollection(sideName(name), name, { dropTarget: true });
      swapped++;
    }
    return;
  } catch (err) {
    if (swapped > 0) {
      throw new Error('The restore stopped part-way (' + swapped + ' of ' + plan.length
        + ' parts put back): ' + (err as Error).message + '. Restore the safety backup to undo it.');
    }
    console.warn('[restore] rename refused, using a transaction instead:', (err as Error).message);
  }

  // The rename was refused before anything moved: the same writes, all or nothing.
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      for (const { name, docs } of plan) {
        const live = db.collection(name);
        await live.deleteMany({}, { session });
        for (let i = 0; i < docs.length; i += SLICE) {
          await live.insertMany(docs.slice(i, i + SLICE).map((d) => ({ ...d })), { ordered: true, session });
        }
      }
    });
  } catch (err) {
    throw new Error('The backup could not be put in place, and nothing was changed: ' + (err as Error).message);
  } finally {
    await session.endSession();
    for (const { name } of plan) await dropSide(sideName(name));
  }
}
