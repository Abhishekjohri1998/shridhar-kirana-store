import type { PaperKey } from './paper';

/** Which language the interface and the receipt labels are shown in. */
export type Lang = 'en' | 'kn';
export const LANGS: Lang[] = ['en', 'kn'];

/** One sellable good. `nameKn` is what gets printed, `nameEn` is what the shopkeeper types to search. */
export type Item = {
  id: string;
  nameKn: string;
  nameEn: string;
  /** Price per unit, in rupees. */
  rate: number;
  /** Free text shown next to the rate: pc, kg, ltr, pkt ... */
  unit: string;
};

/**
 * A handwritten item description, kept as strokes rather than as a picture.
 *
 * The shop writes item names with a stylus today (Galaxy Tab + Samsung Notes), and Kannada is
 * quicker to write than to type. Storing the pen path instead of a bitmap means the same ink can
 * be redrawn crisply at screen resolution, at 384 dots for the print head, and at whatever a
 * future printer wants -- a flattened image could only ever be scaled.
 */
export type Ink = {
  /** The box the strokes were drawn in. Everything else scales against this. */
  w: number;
  h: number;
  /** One entry per pen-down..pen-up, flattened to [x0,y0,x1,y1,...] to keep the payload small. */
  strokes: number[][];
};

export const INK_LIMITS = {
  maxStrokes: 200,
  /** Points per stroke, after thinning. A written word needs a few dozen. */
  maxPointsPerStroke: 600,
  maxTotalPoints: 6000,
};

/**
 * A line on the bill. Names, ink and rate are copied in, so editing an item later never rewrites
 * a bill that has already been printed.
 *
 * A line carries an item description as typed text, as handwriting, or as neither -- the shop
 * sometimes rings up a bare price with no description at all.
 */
export type BillLine = {
  itemId: string;
  nameKn: string;
  nameEn: string;
  /** Handwritten description. When present it is what prints, in place of the names. */
  ink?: Ink;
  /**
   * Whether this item was actually handed over, as against merely listed.
   *
   * The shop packs a bag while the bill is being written, and wanted the difference on the paper
   * so the customer can see what they went home with. Absent on every bill written before this
   * existed, which reads as "not marked" rather than "not given".
   */
  given?: boolean;
  /**
   * How many rows tall the writing strip was: 2 for an item too long for one line, written as
   * two lines in one cell. It prints across two rows' height at the same letter size as every
   * other line. Absent on every line written before this existed, which reads as 1.
   */
  inkRows?: number;
  /**
   * More lines of writing for the same item, written on strips added under the first -- an item
   * too long for one line, continued on the next, as it would be on paper. At most two. Each
   * prints on its own row under the first, with no number, tick or price of its own.
   */
  moreInk?: Ink[];
  /**
   * Which way the line was last written, when it has been both written and typed: that is the
   * one that prints. Absent on lines from before this, which print both.
   */
  lastMode?: 'ink' | 'text';
  qty: number;
  rate: number;
  /**
   * The unit the quantity is counted in -- "pack", "pc", "kg" -- when the item was picked from
   * the stock app's suggestions. It prints beside the quantity ("2 pack"), and stock reads it
   * back to know which of an item's units was sold. Absent on every line typed freely or
   * written by hand, which prints exactly as before.
   */
  unit?: string;
  /** The stock app's id for the item picked, so stock can match the line exactly. */
  stockItemId?: string;
  /**
   * The stock category of the item picked ("Biscuits"), copied in with it. The bill keeps lines
   * of one category together (groupLineByCategory). Only on a line with a stockItemId; absent on
   * lines typed freely, written by hand, and every bill from before this existed.
   */
  category?: string;
  /**
   * Left off the printed slip, the WhatsApp text and the shared picture, at the shop's asking --
   * but still sold: it counts in the total, in the customer's balance and in stock. Absent on
   * every line written before this existed, which prints as before.
   */
  hidden?: boolean;
  /**
   * Only on a bill from a `lite` list, which leaves the handwriting out: true when this line
   * carried ink or extra strips of it. Fetch `GET /bills/:no` for the strokes themselves.
   */
  hasInk?: boolean;
};

export type BillCustomer = {
  id: string;
  name: string;
  /** Their name in Kannada, frozen with the rest: a reprint should read as the slip did. */
  nameKn?: string;
  phone: string;
};

export type Bill = {
  no: number;
  /** ISO timestamp. */
  at: string;
  /**
   * 'quotation' on the bill-shaped copy of a quotation made for printing and sharing
   * (quotationAsBill), so the slip says QUOTATION. Never on a bill that is stored.
   */
  kind?: 'quotation';
  /** Copied in, so a renamed customer does not change an old receipt. */
  customer?: BillCustomer;
  lines: BillLine[];
  total: number;
  /** Money taken for this bill, cash and digital together. The total on a fully paid bill. */
  paid: number;
  /** How much of `paid` came by UPI or card (build 121); the rest is cash. Absent: nobody was asked. */
  digital?: number;
  /** What the customer still owes across every bill, as of this one. */
  balance: number;
  /**
   * What they owed before this bill, and the date that figure was last added to.
   *
   * Stored rather than worked out again at print time, for the same reason the customer's name
   * is copied in: a reprint months later has to match the paper the customer is holding, even
   * though their balance has moved on since.
   */
  previousBalance?: number;
  previousBalanceAt?: string | null;
  /** Whether the paid and balance lines print. The shop wants this optional per bill. */
  showBalance: boolean;
  /**
   * The old balance was left out of this bill (build 122): it asks for its own lines alone, and the
   * old balance goes on with the date it had. Only on a customer's bill who owed something; absent
   * means the old balance was in, as on every bill before.
   */
  balanceOut?: boolean;
  /**
   * Leave each line's description (typed name or handwriting) off what the customer gets: the
   * slip, the preview, the shared picture and the WhatsApp text. Each line prints as its number
   * and price only (no quantity, unit or rate); totals still print. The shop's own screens keep showing the names. Absent means shown.
   */
  hideNames?: boolean;
  /**
   * A line of extra information about this sale, printed under the totals.
   *
   * "Delivery Tuesday", "2 bags returned" -- what was being written on the slip with a pen once
   * it came off the printer. It belongs to the sale rather than to the customer, which is why it
   * lives here and not beside the customer's own notes, and why it prints when their address
   * does not. Absent on every bill written before this existed.
   */
  note?: string;
  /**
   * The customer's advance this bill used up: what they had paid ahead, up to the bill's own
   * total. It prints as "Advance -200" and comes off TOTAL. Saved by the server on bills made
   * from build 91 on; absent on older ones, which print exactly as they always did.
   */
  advance?: number;
  /**
   * Bumped each time the saved bill is edited (absent = 1, never edited). Stock reads it to know
   * the bill's sales have to be taken back and posted again.
   */
  rev?: number;
  /** When the bill was last edited. Absent on a bill never edited. */
  editedAt?: string;
  /**
   * Set when the bill has been cancelled.
   *
   * Cancelled rather than deleted, and the record stays whole: the customer may be holding the
   * printed slip, and a later bill of theirs has this one's balance baked into it, so a bill that
   * simply vanished would leave the ones after it quietly wrong. A cancelled bill keeps its
   * number and its lines and stops counting towards any total.
   */
  cancelled?: boolean;
  cancelledAt?: string | null;
  /**
   * The id the bill carried while it was being written, which the stock app used to show it
   * live on the worker screen. Stock swaps that draft for this bill on its next read, keeping
   * whatever the workers ticked. Absent when the link to stock is off.
   */
  draftId?: string;
  /**
   * What the total was moved by to land on the shop's rounding step, signed: -1 when 151 became
   * 150. `total` is already the rounded figure, and it is what the customer's balance moves by.
   * Absent or 0 when nothing was rounded, which prints no line.
   */
  roundOff?: number;
  /**
   * The rounding step (0, 1, 5 or 10 rupees) billing's settings asked for when the bill was
   * saved. Absent on bills saved before rounding moved into billing.
   */
  roundTo?: number;
  /**
   * The device's own id for this bill while it was being written (its draft id). A save that
   * is sent twice -- a retry after a timeout, a double tap -- carries the same one, and the
   * server answers the second with the first bill rather than recording it again.
   */
  clientId?: string;
  /** Only on a bill from a `lite` list: whether any line carried handwriting. */
  hasInk?: boolean;
};

/**
 * A quotation (estimate): a bill-like slip given to a customer that is not a sale.
 *
 * Kept in its own collection with its own numbers (Q-1, Q-2, ...), so it can never be read as a
 * bill: it moves no money, never touches a customer's running figures, and the stock app, which
 * only reads bills, never sees it. "Make bill" turns one into a real bill later, which marks it
 * `billed` with that bill's number.
 */
export type QuotationStatus = 'open' | 'billed' | 'cancelled';

export type Quotation = {
  no: number;
  at: string;
  /** A copy of who it was for, taken when it was saved, like a bill's. */
  customer?: BillCustomer;
  lines: BillLine[];
  /** Worked out by the server from the lines, rounded the way a bill would be. */
  total: number;
  roundTo?: number;
  roundOff?: number;
  hideNames?: boolean;
  note?: string;
  status: QuotationStatus;
  /** The bill it became, once billed. */
  billNo?: number;
  billedAt?: string;
  cancelledAt?: string;
  /**
   * Changed in place (History -> Quotations -> Edit): a quotation goes back and forth with the
   * customer before it is settled, and each change keeps its number. Bumped on each change
   * (absent = 1, never changed), with when.
   */
  rev?: number;
  editedAt?: string;
  /** The device's id for the save; a second save carrying it is the same quotation. */
  clientId?: string;
  /** In lite lists only: whether the full quotation has handwriting to fetch. */
  hasInk?: boolean;
};

/** The rounding steps the shop can pick, in rupees. 0 is no rounding. */
export const ROUND_STEPS = [0, 1, 5, 10] as const;

/** A customer, plus the running figures the shop asked to see for each of them. */
export type Customer = {
  id: string;
  name: string;
  /** The first of `phones`, kept on its own so every older reader still finds a number here. */
  phone: string;
  /**
   * Every number they can be reached on, `phone` first. Absent on records saved before the list
   * existed, which read as `[phone]`.
   */
  phones?: string[];
  /** The number to send WhatsApp receipts to, when it is not their first phone. */
  whatsapp?: string;
  /**
   * The same person's name in Kannada, typed on a Kannada keypad rather than guessed at.
   * Either box may be empty; whichever exists is what shows, so a customer entered before this
   * field existed keeps working untouched.
   */
  nameKn?: string;
  /** Where to deliver. Kept in the app only: a 58mm slip has no room for it. */
  address?: string;
  /** Anything worth remembering about them that is nobody else's business. */
  notes?: string;
  /**
   * Other names the shop knows them by: "Ravi Anna", "Bakery Ravi", "ರವಿ ಅಣ್ಣ". Searched like
   * the name, never printed. Absent on records saved before it existed.
   */
  aliases?: string[];
  /** Their town or area, for finding and sorting them by where they live. Absent on older records. */
  town?: string;
  /**
   * What the shop calls them (build 115): shown while billing, when they are looked for and put on
   * a bill. The full name is still what prints. Absent on older records.
   */
  preferredName?: string;
  /** ISO timestamp of the first bill, or of when the record was created. */
  since: string;
  /** Everything ever billed to them -- the "customer total transaction" figure. */
  totalBilled: number;
  totalPaid: number;
  /** totalBilled - totalPaid. Positive means they owe the shop. */
  balance: number;
  billCount: number;
  /** ISO timestamp of their most recent bill, or null if they have none yet. */
  lastVisit: string | null;
  /** The `lastVisit` whose bill left the old balance out and was paid (build 122): the balance is older than that. */
  balanceOutAt?: string;
  /** The Diwali gifts they were given, one per year (build 106). Absent until the first. */
  gifts?: CustomerGift[];
  /**
   * Build 110: the old balances entered for them (Payment.kind 'oldBalance'), added up, less any
   * cancelled. Not stored: GET /customers, /customers/search and /customers/:id work it out, so
   * the list can say the same total as the profile. Absent from other answers.
   */
  oldBalance?: number;
};

/** A Diwali gift given to a customer: the year it was for, when it was marked, and what it was. */
export type CustomerGift = { year: number; at: string; note?: string };

export type Settings = {
  /** May be empty (build 120): no name on English bills, and the app's own name on its screens. */
  shopName: string;
  /** The last name `shopName` had before it was emptied, set by the server: a backup is known by it. */
  shopNameWas?: string;
  footer: string;
  /** Which roll the shop's printer takes. Decides how wide the receipt is laid out. */
  paper: PaperKey;
  /**
   * How fast slips are fed to a direct (Bluetooth / serial) printer: 'fast' (the default),
   * 'normal', or 'safe' -- the slowest, for a printer that drops data and prints garbage partway
   * down a long bill.
   */
  printSpeed?: 'fast' | 'normal' | 'safe';
  /**
   * 2 once printSpeed has been through the Fast migration (APK 73): a 'safe' saved before then
   * reads as 'fast', once; one chosen after it is kept. Absent on settings from before.
   */
  printSpeedV?: number;
  /** Interface and receipt language. */
  language: Lang;
  /** The shop's GST number. Prints under the shop name when it is filled in. */
  gstin: string;
  /** Whether that number goes on the slip. A shop may hold one and not print it. */
  showGstin: boolean;
  /**
   * The shop name and the footer line in Kannada: shown when the app is in Kannada, printed when the
   * paper is. Empty prints nothing (paperText); on the app's screens the English one stands.
   */
  shopNameKn: string;
  /**
   * The shop's address (and anything else for under the name: a phone number, a landmark), in
   * English and in Kannada, printed under the shop name when filled in. Absent on older settings.
   */
  shopAddress?: string;
  shopAddressKn?: string;
  /** The shop's phone number(s), printed under the address as "Phone: ...". Absent on older settings. */
  shopPhone?: string;
  footerKn: string;
  /** Print the per-unit rate under each item name. The shop's paper slip does not, so this is off by default. */
  showRate: boolean;
  /**
   * Receipt style: 'normal' (a numbered line per item, the default) or 'compact' (one wrapped run
   * "1)110, 2)170, 3)550" and the total) for a bill with its descriptions hidden or with no
   * descriptions at all. See receiptLayout. Absent reads from the old hiddenReceipt, else normal.
   */
  receiptStyle?: ReceiptStyle;
  /**
   * Print the receipt in Kannada, whatever language the app's own screens are in. Absent until
   * the switch is first used, and then the receipt follows `language` as it always did.
   */
  receiptKannada?: boolean;
  /** The setting receiptStyle replaced ('list' = normal). Still read, never written. */
  hiddenReceipt?: HiddenReceipt;
  /** A customer quiet for this many days is flagged as needing a nudge. */
  inactiveAfterDays: number;
  /**
   * Round each bill's total to this many rupees: 0 (none), 1, 5 or 10. Absent until it is set
   * once -- on a server that predates it, the first start copies stock's old setting across --
   * and absent reads as 0. Deliberately not in DEFAULT_SETTINGS, so "never set" stays visible.
   */
  roundTo?: number;
  /**
   * "Haven't come back" notices dismissed: customer id -> when (ISO). On the server so every
   * device agrees; a customer shows again once a newer bill makes them quiet again.
   */
  dismissedInactive?: Record<string, string>;
};

export type HiddenReceipt = 'list' | 'compact';
export type ReceiptStyle = 'normal' | 'compact';

/** The shop's receipt style, reading the old hiddenReceipt field when the new one is absent. */
/** The language the receipt (and the shared PDF) is printed in. See Settings.receiptKannada. */
export function receiptLangOf(s: { language?: string; receiptKannada?: boolean }): Lang {
  if (s.receiptKannada === true) return 'kn';
  if (s.receiptKannada === false) return 'en';
  return s.language === 'kn' ? 'kn' : 'en';
}

/**
 * What the shop typed for the paper: exactly the box of the paper's language, '' when it is empty
 * (build 120). It used to fall back to the other language, so a shop that emptied its Kannada name
 * went on getting the English one on every Kannada bill. The app's own screens still use pickLang.
 */
export function paperText(en: string | undefined, kn: string | undefined, lang: Lang): string {
  return ((lang === 'kn' ? kn : en) ?? '').trim();
}

/** The shop's name on a bill, a payment slip or a message to a customer; '' when none is to show. */
export function shopNameOnPaper(s: { shopName?: string; shopNameKn?: string; language?: string; receiptKannada?: boolean }): string {
  return paperText(s.shopName, s.shopNameKn, receiptLangOf(s));
}

export function receiptStyleOf(s: { receiptStyle?: ReceiptStyle | string; hiddenReceipt?: HiddenReceipt | string }): ReceiptStyle {
  if (s.receiptStyle === 'compact' || s.receiptStyle === 'normal') return s.receiptStyle;
  return s.hiddenReceipt === 'compact' ? 'compact' : 'normal';
}

/**
 * Settings as stored, filled with the defaults and moved onto the current fields: the old
 * hiddenReceipt becomes receiptStyle (list -> normal, compact -> compact) and is dropped.
 */
export function migrateSettings(stored: Partial<Settings> & Record<string, unknown>): Settings {
  const { hiddenReceipt: _old, ...rest } = stored;
  // The shop asked for faster printing: a 'safe' saved before Fast existed moves to Fast once.
  // A speed saved after that (printSpeedV 2) is the shop's own choice and is left alone.
  const printSpeed = stored.printSpeedV == null && (stored.printSpeed == null || stored.printSpeed === 'safe')
    ? 'fast'
    : stored.printSpeed;
  return { ...DEFAULT_SETTINGS, ...rest, printSpeed, printSpeedV: 2, receiptStyle: receiptStyleOf(stored) } as Settings;
}

export const DEFAULT_SETTINGS: Settings = {
  shopName: 'Shridhar Kirani Stores',
  footer: 'Thank you, Visit again!',
  paper: '58mm',
  printSpeed: 'fast',
  language: 'en',
  gstin: '',
  showGstin: true,
  shopNameKn: '',
  footerKn: '',
  showRate: false,
  receiptStyle: 'normal',
  inactiveAfterDays: 30,
};

/**
 * Money received from a customer with no bill: settling their khata in cash. It lowers what they
 * owe exactly as an overpaid bill would. Cancelled rather than deleted, like a bill.
 */
export type Payment = {
  id: string;
  customerId: string;
  amount: number;
  /** How much of `amount` came by UPI or card (build 121); the rest is cash. Absent: not asked. */
  digital?: number;
  /** When the money was received (ISO). The shop may enter one from earlier in the day. */
  at: string;
  note: string;
  /** When it was written down (ISO). */
  createdAt: string;
  cancelled?: boolean;
  cancelledAt?: string | null;
  /**
   * 'oldBalance' (build 101): what the customer already owed before the shop used this book, entered
   * by hand. Stored as a payment of minus that much, so every sum that adds payments up -- their
   * balance, a cancel -- comes out right without knowing about it. Shown as a positive amount.
   */
  kind?: 'oldBalance';
  /**
   * Whose it is, as `GET /payments` lists them (build 117), for History. Never stored: the
   * customer's name now, looked up when the list is read.
   */
  customerName?: string;
};

/** Who signed in on the tablet, as stock's accounts say. */
export type PersonRole = 'admin' | 'worker' | 'godown';
export type Person = { role: PersonRole; name: string };

/**
 * The day so far: how many bills, what they came to, and the money that came in (build 121), on
 * bills and as payments, cash apart from digital. Money nobody said how counts as cash. The last
 * two are absent from a server older than that.
 */
export type TodaySummary = { count: number; total: number; cash?: number; digital?: number };

/*
 * The stock app's answers, as the billing server passes them through.
 *
 * Billing only shows these. Which items match, what each unit costs and what a quantity slab does
 * to the rate are all stock's to decide -- the shop asked for the two codebases to stay apart, so
 * none of that logic lives here.
 */

/** One way an item is sold: by the piece, the pack, the box. */
export type StockUnit = {
  code: string;
  label: string;
  labelKn?: string;
  /** The base rate for this unit, before any quantity slab. */
  price: number;
  /** The range stock considers sensible, for a gentle warning -- never a block. */
  min?: number;
  max?: number;
  /**
   * The unit's own price before slabs, when it has slabs (stock sends `price` as the rate for
   * one, which a slab starting at 1 may already set).
   */
  basePrice?: number;
  /** Quantity slabs, when stock sends them: from `minQty` of this unit, `rate` each. */
  slabs?: { minQty: number; rate: number }[];
  /** What one costs the shop, when stock has it (build 101): shown small under the line. */
  cost?: number;
};

export type StockItem = {
  id: string; nameEn: string; nameKn: string; units: StockUnit[];
  /** The unit code stock sells this item in by default; else its first unit. */
  sellUnit?: string;
  /**
   * The unit of the other name (alias) the search matched through, when that alias carries one:
   * "HG box" finds HG with matchedUnit 'box'. Stock sets it; billing picks that unit first.
   */
  matchedUnit?: string;
  /** The item's group in stock (build 110), as stock names it; the suggestions are grouped by it. */
  category?: string;
};

export type StockQuote = {
  rate: number;
  amount: number;
  unit: string;
  slab: boolean;
  warn: null | 'below' | 'above';
};

/** Stock's fetched state for each draft line, keyed by the billing line's itemId. */
export type StockTicks = Record<string, { fetched: boolean; at: number }>;
