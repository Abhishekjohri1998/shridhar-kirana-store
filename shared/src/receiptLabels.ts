/**
 * The words the receipt itself prints.
 *
 * These live here rather than with the interface strings because `buildReceipt` is shared code and
 * the slip is the part the customer reads -- if the shopkeeper switches the app to Kannada, the
 * paper has to follow, not just the buttons.
 */
export type ReceiptLabels = {
  bill: string;
  name: string;
  phone: string;
  /** Printed under the shop name, when the shop has entered one. */
  gstin: string;
  /** The three column headings above the item table. */
  no: string;
  item: string;
  price: string;
  /**
   * What the customer owed before this bill. Abbreviated on purpose: it prints inside the item
   * column beside a date, and the full phrase came within a few dots of wrapping onto a second
   * line on a 58mm roll.
   */
  oldBalance: string;
  /** What the total was moved by to land on the shop's rounding step. */
  roundOff: string;
  total: string;
  paid: string;
  balance: string;
  /** Build 117, the bill's payment rows: the day's lines added up, and what is left after Paid. */
  today: string;
  left: string;
  /** Prefixes the bill's own note, under the totals. */
  note: string;
  /** A quotation's number, where a bill has `bill`: "Quote #3". */
  quote: string;
  /** The heading under the shop name on a quotation. */
  quoteTitle: string;
  /** Above the footer of a quotation, so nobody takes it for a bill. */
  quoteNote: string;
  /** A customer's money paid ahead, taken off this bill. */
  advance: string;
  /** The shared PDF's extra column headings, and its "Page 2 / 3". */
  qty: string;
  rate: string;
  amount: string;
  page: string;
  /** A payment slip (build 102): its heading, the money brought in, and what is left after. */
  payTitle: string;
  received: string;
  balanceNow: string;
  /** A customer's QR card (build 105): its heading. */
  custCard: string;
};

export const EN_RECEIPT_LABELS: ReceiptLabels = {
  bill: 'Bill #',
  name: 'Name',
  phone: 'Phone',
  gstin: 'GSTIN',
  no: 'No.',
  item: 'Item',
  price: 'Price',
  oldBalance: 'Old bal.',
  roundOff: 'Round off',
  total: 'TOTAL',
  paid: 'Paid',
  balance: 'Balance',
  today: "Today's total",
  left: 'Remaining balance',
  note: 'Note',
  quote: 'Quote #',
  quoteTitle: 'QUOTATION',
  quoteNote: 'Not a bill',
  advance: 'Advance',
  qty: 'Qty',
  rate: 'Rate',
  amount: 'Amount',
  page: 'Page',
  payTitle: 'PAYMENT RECEIPT',
  received: 'Received',
  balanceNow: 'Balance now',
  custCard: 'CUSTOMER CARD',
};
