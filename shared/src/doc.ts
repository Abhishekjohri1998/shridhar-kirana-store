import { namelessLines, printedLines } from './link';
import { paperText, receiptLangOf, receiptStyleOf, shopNameOnPaper, type Bill, type BillLine, type Ink, type Quotation, type Settings, type HiddenReceipt, type ReceiptStyle } from './types';
import { lineAmount, lineAmountText, money, qtyText, rateText, round2, roundedRate } from './money';
import { INK_BLEED, INK_GUTTER, INK_STROKE_DOTS, inkBounds, inkRowFit, inkSlipScale } from './ink';
import { inkMaxWidth, paperProfile } from './paper';
import { EN_RECEIPT_LABELS, type ReceiptLabels } from './receiptLabels';
import { lineName, pickLang } from './i18n';
import { paySplit } from './pay';
import { printedUnit } from './stock';
import { QR_QUIET, customerQrText, qrBits, qrDot } from './qr';

/** Kept for the 58mm default; the live width now comes from the shop's paper setting. */
export const PAPER_WIDTH = 384;

/**
 * What marks an item as handed over rather than merely listed.
 *
 * Composed into the item's name here rather than drawn by each renderer. A slip is drawn four
 * ways -- the screen preview, the browser's print stylesheet, the counter PC's canvas and the
 * phone's WebView -- and rastertest exists because the last two must agree dot for dot. One
 * string handed to all four cannot disagree with itself; four separate drawing changes could.
 */
export const GIVEN_MARK = '✓ ';

/**
 * The room a tick takes in front of handwriting, in dots.
 *
 * Fixed rather than measured, so the width left for the writing can be worked out before a
 * single glyph is drawn -- and so the two printers cannot measure it a pixel apart.
 */
export const INK_MARK_W = 30;

/** Gap between the end of an item and its price, in dots. The printers keep the same one. */
export const AMOUNT_GAP = 8;

/** The shortest a hand-written row carrying a number and a price may be: one line of print. */
export const INK_MIN_ROW = 36; // one 24-dot line at the printers' 1.5 leading

/**
 * A generous width for a price, from its characters. Real digits are nearer 0.57 of the font
 * size; 0.6 errs on the side of the writing stopping short, never of it touching the money.
 */
export function amountWidthEstimate(amount: string): number {
  return [...amount].length * RASTER.itemSize * 0.6;
}

/** Dot height a handwritten description is scaled to. Tall enough for Kannada vowel signs to
 *  survive the print head, short enough that a long bill still fits on a sensible length of roll.
 *  Raised from 46 at the shop's asking: their own hand is the point of the slip, and it was
 *  printing smaller than the machine text beside it. */
export const INK_ROW_HEIGHT = 64;

/** What a hand-written row advances by: the writing, plus room for the pen above and below it. */
export const INK_ROW_ADVANCE = INK_ROW_HEIGHT + 2 * INK_BLEED;


// The pen's thickness, its overhang and the gutter before it all live with the rest of the
// handwriting geometry; re-exported here because every renderer already imports them from doc.
export { INK_BLEED, INK_GUTTER, INK_STROKE_DOTS } from './ink';

/**
 * Measurements both rasterisers need. They live here because there are two of them -- the web
 * app draws on a real canvas, the phone app draws in a hidden WebView -- and the two must not
 * disagree about how wide the quantity column is or where a dot turns black.
 */
export const RASTER = {
  /** Left and right margin, in dots. */
  pad: 4,
  /** Font size of an item line, in dots. */
  itemSize: 24,
  /** Width of the quantity column, in dots. */
  // 34, down from 44: it holds a line number, one or two digits, and the ten dots went to the
  // handwriting, which the shop asked to be wider.
  qtyCol: 34,
  /** Below this luminance a canvas pixel becomes a black dot. */
  threshold: 170,
};

/**
 * How far down a hand-written row a line of text starts.
 *
 * The writing fills all 68 dots of the row; a 24-dot glyph drawn at the top of it -- the line
 * number, the price, the given tick -- sat in a band of its own with the handwriting underneath,
 * so one row read as two. This drops them to the middle, level with the writing.
 *
 * It lives here, and not in each renderer, for the reason `GIVEN_MARK` does: four renderers draw
 * this row and rastertest holds two of them to the same dots. One number they all read cannot
 * disagree with itself.
 */
export const INK_TEXT_DY = Math.round((INK_ROW_ADVANCE - RASTER.itemSize) / 2);

/**
 * Every number and glyph the phone's rasteriser needs, in one object.
 *
 * That page holds the algorithm and none of the measurements -- they are handed to it. Three
 * callers were each assembling this list by hand (the app, and two test harnesses), so a constant
 * added here reached the app but not the tests: the parity test went green while the two
 * rasterisers disagreed, and one harness had been missing the tick glyph entirely without anyone
 * noticing. One list, built once, cannot drift from itself.
 */
/**
 * The strips of writing on a line that have anything on them, in order: the first strip, then
 * any added under it. The first keeps the tall-cell height build 42 could save; the rest are
 * always one row.
 */
export function inkStrips(line: BillLine): { ink: Ink; rows: number }[] {
  const out: { ink: Ink; rows: number }[] = [];
  if (line.ink && line.ink.strokes.length > 0) out.push({ ink: line.ink, rows: inkRowsOf(line) });
  for (const ink of line.moreInk ?? []) if (ink.strokes.length > 0) out.push({ ink, rows: 1 });
  return out;
}

/** How many rows tall a line's writing strip was. Absent or odd values read as one. */
export function inkRowsOf(line: BillLine): number {
  return line.inkRows === 2 ? 2 : 1;
}

export function rasterNumbers() {
  return {
    inkMarkW: INK_MARK_W,
    amountGap: AMOUNT_GAP,
    inkRowHeight: INK_ROW_HEIGHT,
    pad: RASTER.pad,
    itemSize: RASTER.itemSize,
    qtyCol: RASTER.qtyCol,
    threshold: RASTER.threshold,
    inkRowAdvance: INK_ROW_ADVANCE,
    inkStrokeDots: INK_STROKE_DOTS,
    inkGutter: INK_GUTTER,
    inkBleed: INK_BLEED,
    givenMark: GIVEN_MARK,
    inkTextDy: INK_TEXT_DY,
  };
}

/**
 * How far right of the item column the word naming it prints.
 *
 * Flush with the names it sat over the given tick rather than over the words, because a ticked
 * line begins with one. A little to the right at the shop's asking, and only the heading moves:
 * indenting the column itself would cost writing room on a 58mm roll.
 */
export const ITEM_HEAD_INDENT = 24;

export type Row =
  | { t: 'center'; text: string; size?: number; bold?: boolean }
  | { t: 'kv'; left: string; right: string; size?: number; bold?: boolean }
  | { t: 'item'; no: string; name: string; amount: string; note?: string; indent?: number }
  /** A handwritten description in the item column, with the price beside it. */
  | {
      t: 'ink'; no: string; ink: Ink; amount: string; note?: string; scale: number; originY: number;
      /** Rows tall: 2 for an item written as two lines in one cell. Absent means 1. */
      rows?: number;
      /**
       * How far the slip advances for this row, in dots: the writing's own printed height and a
       * small margin, never less than a line of print. Absent on hand-built rows, which advance
       * the full INK_ROW_ADVANCE.
       */
      h?: number;
      /**
       * A continuation of a ticked item: no tick of its own, but it starts where the ticked
       * line's writing starts, so the item's lines stay flush with each other.
       */
      markSlot?: boolean;
      /** Marked as handed over. Drawn before the writing, where the typed rows carry it in text. */
      given?: boolean;
    }
  | { t: 'sep' }
  | { t: 'space'; h: number }
  /**
   * A QR code, centred (build 105): `bits` one string per row of modules, '1' dark; each module
   * `dot` dots square, with `quiet` light modules above and below it.
   */
  | {
      t: 'qr'; bits: string[]; dot: number; quiet: number;
      /**
       * Words beside the code (build 107, a label): the code goes to the left and these lines to
       * its right, wrapped, centred on the code's height. Absent: the code alone, centred.
       */
      side?: { text: string; size: number; bold?: boolean }[];
    }
  /** A barcode's bars, centred (build 107): '1' a black module, each `module` dots wide, `h` tall. */
  | { t: 'bars'; modules: string; module: number; h: number };

export type ReceiptDoc = {
  width: number;
  rows: Row[];
  /**
   * A label (build 107): the picture is exactly this many dots tall, whatever the rows come to,
   * and is printed whole with no feed after it, so each one lands on its own sticker.
   */
  height?: number;
};

/** Printer dots in a millimetre (203 dpi). */
export const LABEL_DOTS_PER_MM = 8;
/** The shop's stickers: 2 inch wide, 1 inch tall. */
export const LABEL_DEFAULT_MM = 25;
/** A label's height in dots, from millimetres as typed: 12 to 100 mm, else the usual inch. */
export function labelDots(mm: unknown): number {
  const n = Number(mm);
  const ok = Number.isFinite(n) && n >= 12 && n <= 100 ? n : LABEL_DEFAULT_MM;
  return Math.round(ok * LABEL_DOTS_PER_MM);
}
/**
 * Blank paper after every label (build 113): the gap between stickers on the shop's roll. Printed
 * as part of each label, so ten labels in a row each start on their own sticker instead of creeping.
 * 3 mm since build 121: at 1 mm the shop's roll crept up nearly 2 mm a label.
 */
export const LABEL_GAP_MM = 3;
/** Blank at the top of every label (build 121): the name used to print on the sticker's very edge. */
export const LABEL_TOP_MM = 2;

/** A roll of stickers, in mm: how tall one is, the gap to the next, the space kept at its top. */
export type LabelRoll = { heightMm?: number; gapMm?: number; topMm?: number };

/** The roll as typed or as stock sent it: anything missing or out of reach is the usual figure. */
export function readLabelRoll(raw: { heightMm?: unknown; gapMm?: unknown; topMm?: unknown }): Required<LabelRoll> {
  const within = (v: unknown, max: number, usual: number) => {
    const n = v == null || String(v).trim() === '' ? NaN : Number(v);
    return Number.isFinite(n) && n >= 0 && n <= max ? Math.round(n * 10) / 10 : usual;
  };
  return {
    heightMm: readLabelMm(raw.heightMm),
    gapMm: within(raw.gapMm, 15, LABEL_GAP_MM),
    topMm: within(raw.topMm, 10, LABEL_TOP_MM),
  };
}

/** A label in dots: the sticker, the blank at its top, and the whole length of paper with the gap. */
function labelRollDots(roll: LabelRoll): { height: number; top: number; paper: number } {
  const r = readLabelRoll(roll);
  const height = labelDots(r.heightMm);
  return { height, top: Math.round(r.topMm * LABEL_DOTS_PER_MM), paper: height + Math.round(r.gapMm * LABEL_DOTS_PER_MM) };
}

/** The millimetres box read back: a number 12 to 100, else the usual inch. */
export function readLabelMm(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 12 && n <= 100 ? Math.round(n * 10) / 10 : LABEL_DEFAULT_MM;
}

/** The shop's address for the paper, from the box of its language (paperText), line by line. */
export function shopAddressLines(settings: Pick<Settings, 'shopAddress' | 'shopAddressKn'>, lang: 'en' | 'kn'): string[] {
  return paperText(settings.shopAddress, settings.shopAddressKn, lang)
    .split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 3);
}

/** "Phone: 98860 12345" for under the address, or '' when the shop has entered none. */
export function shopPhoneLine(settings: Pick<Settings, 'shopPhone'>, labels: Pick<ReceiptLabels, 'phone'>): string {
  const phone = (settings.shopPhone ?? '').replace(/\s+/g, ' ').trim();
  return phone ? labels.phone + ': ' + phone : '';
}

/** "03/09/26" -- day-first, and short enough to sit beside a label inside the item column. */
export function dateStamp(iso: string): string {
  const d = new Date(iso);
  const p2 = (n: number) => String(n).padStart(2, '0');
  return p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + String(d.getFullYear()).slice(2);
}

/** "03/09/26 9:06 am" -- day-first, the way it is written everywhere else in India. */
export function stamp(iso: string): string {
  const d = new Date(iso);
  const p2 = (n: number) => String(n).padStart(2, '0');
  const h24 = d.getHours();
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  const ampm = h24 < 12 ? 'am' : 'pm';
  return dateStamp(iso) + ' ' + h12 + ':' + p2(d.getMinutes()) + ' ' + ampm;
}

/**
 * The one description of what a receipt looks like. The screen preview, the browser print sheet
 * and the Bluetooth raster all render from this, so what the shopkeeper sees is what comes out
 * of the paper.
 */
/**
 * What a bill carries in from the customer's old balance.
 *
 * Nothing unless the balance lines are being printed -- without the Paid and Balance lines under
 * it, a larger total has nothing to explain it -- and never a credit, which would make the total
 * smaller than the lines above it and read as a fault.
 *
 * Lives here, beside the receipt, because the bill screen has to show the same figure the paper
 * will. Two copies of this rule is exactly how the screen and the slip come to disagree about
 * what a customer owes.
 */
export function carriedBalance(showBalance: boolean, previousBalance?: number | null): number {
  return showBalance && previousBalance != null && previousBalance > 0 ? round2(previousBalance) : 0;
}

/**
 * How much of a customer's advance (a balance below zero: paid ahead) a bill of `total` uses:
 * all of it, or the whole bill when the advance is bigger. Comes off TOTAL as "Advance -200", so
 * "paid in full" is the rest. Not gated on the balance lines: the line explains itself.
 */
export function advanceFor(previousBalance: number | null | undefined, total: number): number {
  if (previousBalance == null || !(previousBalance < 0) || !(total > 0)) return 0;
  return round2(Math.min(-previousBalance, total));
}

/**
 * "1)110, 2)170, 3)550" broken into lines that fit `dots` of paper, never inside an entry. The
 * width is estimated as amountWidthEstimate does, a little generously, so the rasterisers (which
 * wrap a `center` row again at its spaces) never have to break a line this already broke.
 */
export function compactLines(entries: string[], dots: number): string[] {
  const room = dots - 2 * RASTER.pad;
  const w = (s: string) => [...s].length * RASTER.itemSize * 0.62;
  const out: string[] = [];
  let cur = '';
  entries.forEach((e, i) => {
    const piece = e + (i < entries.length - 1 ? ',' : '');
    const next = cur ? cur + ' ' + piece : piece;
    if (cur && w(next) > room) { out.push(cur); cur = piece; }
    else cur = next;
  });
  if (cur) out.push(cur);
  return out;
}

type LayoutLine = {
  nameEn?: string; nameKn?: string; qty: number; rate: number; hidden?: boolean;
  ink?: Ink; moreInk?: Ink[];
};

/**
 * Given a bill: a price-only bill -- every printed line has an amount above zero, and none has a
 * name or any handwriting. An empty bill is not one.
 * Given a single line: true when it carries no description at all -- a bare price.
 */
export function isPriceOnly(bill: { lines: LayoutLine[] } | LayoutLine): boolean {
  if (!('lines' in bill)) {
    const line = bill;
    return !line.nameKn && !line.nameEn && !(line.ink && line.ink.strokes.length > 0);
  }
  const lines = bill.lines.filter((l) => l.hidden !== true);
  if (lines.length === 0) return false;
  return lines.every((l) =>
    lineAmount(l.qty, l.rate) > 0
    && !(l.nameEn ?? '').trim() && !(l.nameKn ?? '').trim()
    && !(l.ink && l.ink.strokes.length > 0)
    && !(l.moreInk ?? []).some((i) => i.strokes.length > 0));
}

export type ReceiptLayout = 'compact' | 'normal-hidden' | 'normal';

/**
 * How a bill prints, from the shop's receipt style:
 *   Normal  + price-only               -> normal
 *   Normal  + description, hide on     -> normal-hidden (number and price only)
 *   Normal  + description, hide off    -> normal
 *   Compact + price-only (hide auto on)-> compact
 *   Compact + description, hide on     -> compact
 *   Compact + description, hide off    -> normal
 */
export function receiptLayout(
  bill: { hideNames?: boolean; lines: LayoutLine[] },
  settings: { receiptStyle?: ReceiptStyle | string; hiddenReceipt?: HiddenReceipt | string },
): ReceiptLayout {
  const priceOnly = isPriceOnly(bill);
  const hide = bill.hideNames === true;
  if (receiptStyleOf(settings) === 'compact' && (hide || priceOnly)) return 'compact';
  if (hide && !priceOnly) return 'normal-hidden';
  return 'normal';
}

/** Settings for History's on-screen view, which always shows the normal layout. */
export function historyViewSettings<S extends Settings>(settings: S): S {
  return { ...settings, receiptStyle: 'normal', hiddenReceipt: undefined };
}

/**
 * A quotation as a bill-shaped slip, for printing, the preview and sharing: every renderer draws
 * a Bill, and `kind` makes buildReceipt head it QUOTATION and leave the money taken off. Nothing
 * paid, no balance carried -- a quotation is not a sale.
 */
export function quotationAsBill(q: Quotation): Bill {
  return {
    kind: 'quotation',
    no: q.no,
    // A changed quotation carries the day it was changed: its prices are as on that day.
    at: q.editedAt ?? q.at,
    ...(q.rev ? { rev: q.rev } : {}),
    ...(q.customer ? { customer: q.customer } : {}),
    lines: q.lines,
    total: q.total,
    paid: 0,
    balance: 0,
    showBalance: false,
    ...(q.hideNames ? { hideNames: true } : {}),
    note: q.note ?? '',
    ...(q.roundOff ? { roundOff: q.roundOff } : {}),
    ...(q.roundTo != null ? { roundTo: q.roundTo } : {}),
    ...(q.hasInk ? { hasInk: true } : {}),
  };
}

/** The foot of every slip: the shop's own line, or nothing when that box is empty (build 120). */
function footerRows(settings: Settings, lang: 'en' | 'kn'): Row[] {
  const footer = paperText(settings.footer, settings.footerKn, lang);
  return footer
    ? [{ t: 'sep' }, { t: 'space', h: 3 }, { t: 'center', text: footer, size: 22 }, { t: 'space', h: 4 }]
    : [{ t: 'sep' }, { t: 'space', h: 4 }];
}

/** The top of every slip: the shop's name, address, phone and GST number, each only when there is one. */
function shopHeaderRows(settings: Settings, labels: ReceiptLabels, lang: 'en' | 'kn'): Row[] {
  const rows: Row[] = [];
  const shopName = shopNameOnPaper(settings);
  if (shopName) rows.push({ t: 'center', text: shopName, size: 30, bold: true });
  // The address under the name, each line it was written as; the printers wrap a long one.
  for (const line of shopAddressLines(settings, lang)) rows.push({ t: 'center', text: line, size: 20 });
  // And the shop's phone, so a customer can ring with the slip in hand.
  const phone = shopPhoneLine(settings, labels);
  if (phone) rows.push({ t: 'center', text: phone, size: 20 });

  // Under the shop name, where a customer and an inspector both look for it. Only when the shop
  // has entered one -- a slip for a shop with no GST number should not carry an empty label.
  // Both: a number to print, and the shopkeeper wanting it printed. `showGstin` is absent on
  // settings saved before the switch existed, and undefined there means yes -- a shop that had
  // entered its number was already printing it.
  if (settings.gstin && settings.gstin.trim() && settings.showGstin !== false) {
    rows.push({ t: 'center', text: labels.gstin + ' ' + settings.gstin.trim(), size: 20 });
  }
  return rows;
}

/**
 * A payment slip (build 102): money a customer brought in with no bill, for the paper or a chat.
 *
 * The balance is the book's figure when the slip is made -- for a payment just taken, what is
 * left after it -- so the slip says "Balance now" and never claims to be the balance on the day
 * of an older payment.
 */
export type PaymentSlip = {
  amount: number;
  /** How much of it was digital (build 121): the slip then says how the money came. */
  digital?: number;
  /** When the money came in (ISO). */
  at: string;
  note?: string;
  customer?: { name: string; nameKn?: string; phone?: string } | null;
  /**
   * What they owed once this payment was taken (build 107; before that, what they owe now);
   * below zero is money held for them. Left off when unknown.
   */
  balance?: number | null;
  /** What they owed before it: the old balance. Absent means balance + amount. */
  before?: number | null;
};

/**
 * The payment slip, built from the row kinds a bill already uses (centre, kv, sep, space), so
 * all four renderers draw it without knowing it is not a bill.
 */
export function buildPaymentReceipt(
  slip: PaymentSlip,
  settings: Settings,
  labels: ReceiptLabels = EN_RECEIPT_LABELS,
): ReceiptDoc {
  const lang = receiptLangOf(settings);
  const rows: Row[] = shopHeaderRows(settings, labels, lang);
  rows.push(
    { t: 'center', text: labels.payTitle, size: 26, bold: true },
    { t: 'space', h: 2 },
    { t: 'center', text: stamp(slip.at), size: 20 },
  );

  // Who paid, as a bill names them: name and phone on one line, a lone one keeps its label.
  const c = slip.customer;
  const name = c ? pickLang(c.name, c.nameKn, lang) : '';
  const phone = c?.phone ?? '';
  if (name && phone) rows.push({ t: 'kv', left: name, right: phone, size: 20 });
  else if (name) rows.push({ t: 'kv', left: labels.name, right: name, size: 20 });
  else if (phone) rows.push({ t: 'kv', left: labels.phone, right: phone, size: 20 });

  // Old balance, what was received, what is left (build 107): the three figures of the day it
  // was paid, whatever has been billed since.
  const known = slip.balance != null && Number.isFinite(slip.balance);
  const after = known ? round2(slip.balance as number) : 0;
  const before = known ? round2(slip.before != null && Number.isFinite(slip.before) ? slip.before : after + slip.amount) : 0;
  rows.push({ t: 'sep' });
  if (known) {
    rows.push({ t: 'kv', left: before < 0 ? labels.advance : labels.oldBalance, right: money(Math.abs(before)), size: 22 });
  }
  const how = howPaid(slip.amount, slip.digital, labels);
  rows.push({ t: 'kv', left: labels.received + how.beside, right: money(round2(slip.amount)), size: 30, bold: true });
  for (const r of how.under) rows.push({ t: 'kv', left: r.left, right: r.right, size: 20 });
  if (known) {
    rows.push({
      t: 'kv',
      left: after < 0 ? labels.advance : labels.balance,
      right: money(Math.abs(after)),
      size: 22,
      bold: true,
    });
  }
  const note = (slip.note ?? '').trim();
  if (note !== '') {
    rows.push(
      { t: 'space', h: 2 },
      { t: 'center', text: labels.note + ': ' + note, size: 22 },
    );
  }

  rows.push(...footerRows(settings, lang));
  return { width: paperProfile(settings.paper).dots, rows };
}

/**
 * A customer's card (build 105): their QR code, which puts them on a bill when it is scanned at the
 * counter, with their name and phone under it. Printed once and kept, or shared to their phone.
 */
export function buildCustomerCard(
  customer: { id: string; name: string; nameKn?: string; phone?: string },
  settings: Settings,
  roll: LabelRoll = {},
): ReceiptDoc {
  // Build 107: a sticker, 2 inch by 1 inch unless told otherwise. The code, the name, the phone
  // and nothing else -- no shop name, no footer.
  const lang = receiptLangOf(settings);
  const width = Math.min(paperProfile(settings.paper).dots, 400);
  // The sticker with a blank strip at its top, then the gap to the next one (builds 113, 121).
  const { height, top, paper } = labelRollDots(roll);
  const bits = qrBits(customerQrText(customer.id));
  const quiet = 2;
  const dot = Math.max(2, Math.min(8, Math.floor((height - top - 8) / (bits.length + 2 * quiet))));
  const block = (bits.length + 2 * quiet) * dot;
  const side = [{ text: pickLang(customer.name, customer.nameKn, lang) || customer.name, size: 26, bold: true }];
  if (customer.phone) side.push({ text: customer.phone, size: 22, bold: false });
  return {
    width,
    height: paper,
    rows: [
      { t: 'space', h: top + Math.max(0, Math.floor((height - top - block) / 2)) },
      { t: 'qr', bits, dot, quiet, side },
    ],
  };
}

/** One barcode sticker as stock asked for it: the name, the price line, the bars, the digits. */
export function buildBarcodeLabel(
  label: { code: string; modules: string; title: string; price: string },
  settings: Settings,
  roll: LabelRoll = {},
): ReceiptDoc {
  const width = Math.min(paperProfile(settings.paper).dots, 400);
  const { height, top, paper } = labelRollDots(roll);
  // At least a hair, so the name is never cut by the edge even with no space asked for.
  const rows: Row[] = [{ t: 'space', h: Math.max(2, top) }];
  let used = Math.max(2, top);
  // One line each: a second line would push the digits off the sticker.
  const title = label.title.trim().slice(0, 28);
  if (title) { rows.push({ t: 'center', text: title, size: 20, bold: true }); used += 30; }
  const price = label.price.trim().slice(0, 30);
  if (price) { rows.push({ t: 'center', text: price, size: 20, bold: true }); used += 30; }
  const module = Math.max(1, Math.min(4, Math.floor((width - 40) / label.modules.length)));
  // What is left after the digits' line (27) and 1 mm under it goes to the bars.
  rows.push({ t: 'bars', modules: label.modules, module, h: Math.max(24, height - used - 27 - 8) });
  rows.push({ t: 'center', text: label.code, size: 18 });
  // The sticker, then the gap to the next one (build 113).
  return { width, height: paper, rows };
}

/** The file a shared customer card is saved as. */
export function customerCardName(customer: { id: string }): string {
  return 'customer-' + (customer.id.replace(/[^0-9A-Za-z-]+/g, '') || 'card') + '.png';
}

/** The file a shared payment slip is saved as: payment-2026-12-09-500.png. */
export function paymentSlipName(slip: Pick<PaymentSlip, 'amount' | 'at'>): string {
  const d = new Date(slip.at);
  const day = Number.isNaN(d.getTime())
    ? 'slip'
    : d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  return 'payment-' + day + '-' + String(Math.round(slip.amount * 100) / 100).replace('.', '_') + '.png';
}

export function buildReceipt(
  bill: Bill,
  settings: Settings,
  labels: ReceiptLabels = EN_RECEIPT_LABELS,
): ReceiptDoc {
  const quotation = bill.kind === 'quotation';
  /*
   * Which script the slip speaks. The shop's own language setting decides. A customer's name falls
   * through to the other when only one was filled in; the shop's own name, address and footer do
   * not (build 120): they are what was typed for this paper, and an empty box prints nothing.
   */
  // Its own switch (receiptKannada), so the app can be in English and the paper in Kannada.
  const lang = receiptLangOf(settings);
  // A hidden line is still sold and still in the total; it is only left off the paper. Filtered
  // here, once, so all four renderers and the shared picture agree without knowing about it.
  // Descriptions hidden: each line keeps its number, quantity, unit, rate and amount only.
  const lines = namelessLines(bill, printedLines(bill.lines));

  const rows: Row[] = shopHeaderRows(settings, labels, lang);
  // A quotation says so at the top, before anyone reads a figure on it.
  if (quotation) rows.push({ t: 'center', text: labels.quoteTitle, size: 26, bold: true });

  rows.push(
    { t: 'space', h: 2 },
    { t: 'kv', left: (quotation ? labels.quote : labels.bill) + bill.no, right: stamp(bill.at), size: 20 },
  );

  // Customer details sit at the top of the slip, above the item table.
  const customerName = bill.customer
    ? pickLang(bill.customer.name, bill.customer.nameKn, lang)
    : '';
  /*
   * Name and phone on one line, directly under the bill number: the shop asked for a shorter
   * slip, and "Name" / "Phone" labels on two rows of their own were most of a centimetre of paper
   * saying what the text beside them already makes plain. With only one of the two, it keeps its
   * label so a lone number is not mistaken for anything else.
   */
  if (bill.customer && customerName && bill.customer.phone) {
    rows.push({ t: 'kv', left: customerName, right: bill.customer.phone, size: 20 });
  } else if (bill.customer && customerName) {
    rows.push({ t: 'kv', left: labels.name, right: customerName, size: 20 });
  } else if (bill.customer && bill.customer.phone) {
    rows.push({ t: 'kv', left: labels.phone, right: bill.customer.phone, size: 20 });
  }

  /*
   * The shop's compact slip for a bill with its descriptions hidden: no table at all, only
   * "1)110, 2)170, 3)550" wrapped at the paper width, then TOTAL. See receiptLayout.
   */
  const layout = receiptLayout(bill, settings);
  const compact = layout === 'compact';
  const compactEntries: string[] = [];

  if (compact) rows.push({ t: 'sep' });
  else rows.push(
    { t: 'sep' },
    // The columns, named. An `item` row rather than a type of its own: all four renderers
    // already draw one, so the headings cost nothing and cannot fall out of step between the
    // counter PC and the phone.
    { t: 'item', no: labels.no, name: labels.item, amount: labels.price, indent: ITEM_HEAD_INDENT },
  );

  // Each hand-written line is fitted to its own row, so the slip reads as even lines rather
  // than as writing of several different sizes drifting up and down. See inkRowFit.
  /*
   * How wide the writing may be, from what is actually on this slip: less the tick when a line
   * is ticked, and less the widest price among the written lines. It used to be a fixed figure
   * per paper, which is how "✓ 1kg whee powder" ran into its 1000 on the shop's own slip -- the
   * tick pushed the writing right and nothing took that back off. Never more than the old
   * figure, so a bill with short prices and no ticks prints exactly as it did.
   */
  const dots = paperProfile(settings.paper).dots;
  const written = lines.filter((l) => inkStrips(l).length > 0);
  const widestAmount = written.reduce(
    (w, l) => Math.max(w, amountWidthEstimate(lineAmountText(l.qty, l.rate))), 0);
  const tickSlot = written.some((l) => l.given === true) ? INK_MARK_W : 0;
  const nameX = RASTER.pad + RASTER.qtyCol + INK_GUTTER;
  const inkRoom = Math.max(80, Math.min(
    inkMaxWidth(dots),
    dots - RASTER.pad - widestAmount - AMOUNT_GAP - nameX - tickSlot + INK_GUTTER,
  ));
  // One enlargement for the whole slip, so every line of one hand stays one size.
  // Every strip of every item, so the continuation lines are held to the one size too.
  const allStrips = written.flatMap((l) => inkStrips(l));
  const inkK = inkSlipScale(
    allStrips.map((s) => s.ink),
    inkRoom,
    INK_ROW_HEIGHT,
    allStrips.map((s) => s.rows),
  );

  lines.forEach((line, index) => {
    const shared = {
      // The line's place on the slip, not its quantity. Quantity is part of what the shopkeeper
      // writes by hand -- "2 kg rice" -- so a separate column of ones told nobody anything, while
      // a serial number matches the numbering on screen and makes a line easy to point at.
      no: String(index + 1),
      amount: lineAmountText(line.qty, line.rate),
      // The shop's "show item rate under each item": off means nothing at all under an item --
      // not even the rate of a total typed over it (500 for 3). On prints "@ rate" under each.
      note: settings.showRate ? '@ ' + rateText(line.rate) : undefined,
    };
    /*
     * A line picked from the stock app's suggestions carries its unit, and prints its quantity
     * with it -- "2 pack Parle-G" -- the way the shop writes "2 kg rice" by hand. Composed into
     * the name like the given tick, so all four renderers draw it without knowing it is there.
     */
    // Typed with a quantity but no unit: NOS, as the screen shows it (printedUnit).
    const unit = printedUnit(line);
    const nameOf = (text: string) =>
      unit && text.trim() ? qtyText(line.qty) + ' ' + unit + ' ' + text : text;
    const typedAll = nameOf(line.stockItemId ? lineName(line, lang) : line.nameKn || line.nameEn);
    const stripsAll = inkStrips(line);
    /*
     * Written and typed both: whichever was used last is what prints, at the shop's asking. A line
     * from before that was recorded prints both, as it always did.
     */
    const both = stripsAll.length > 0 && typedAll.trim() !== '';
    const strips = both && line.lastMode === 'text' ? [] : stripsAll;
    const typed = both && line.lastMode === 'ink' ? '' : typedAll;
    if (strips.length > 0) {
      /*
       * The item's first line of writing carries its number, tick and price. Lines continued on
       * strips added under it follow with none of those, flush with it. Written and typed both:
       * the typed words come last, again with none of those, so the item is still one line of
       * the bill and its price prints once.
       */
      const last = strips.length - 1;
      strips.forEach((strip, i) => {
        const fit = inkRowFit(strip.ink, inkRoom, INK_ROW_HEIGHT * strip.rows, inkK);
        const tail = i === last && !typed.trim();
        /*
         * As tall as the writing, not a fixed 68 dots. A 35-dot line in a 68-dot row left a band
         * of empty paper above and below it, worst between the lines of one item -- the shop's
         * slip read "space between lines is too much". A line carrying the number and price is
         * never shorter than a line of print; a continued line sits close under the one above.
         */
        const box = inkBounds(strip.ink);
        const drawnH = Math.ceil((box.maxY - box.minY) * fit.scale);
        const raw = i === 0
          ? Math.max(INK_MIN_ROW, drawnH + 2 * INK_BLEED + 4)
          : Math.max(16, drawnH + 2 * INK_BLEED + 4);
        // Even, so the number and price centred on it land on a whole dot, not between two.
        const h = raw + (raw % 2);
        const originY = (box.minY + box.maxY) / 2 - (h - 2 * INK_BLEED) / 2 / fit.scale;
        rows.push({
          t: 'ink', ink: strip.ink, scale: fit.scale, originY, h,
          ...(strip.rows > 1 ? { rows: strip.rows } : {}),
          ...(i === 0
            ? { given: line.given === true, no: shared.no, amount: shared.amount }
            : { given: false, no: '', amount: '', ...(line.given === true ? { markSlot: true } : {}) }),
          ...(tail && shared.note ? { note: shared.note } : {}),
        });
      });
      if (typed.trim()) {
        rows.push({ t: 'item', no: '', amount: '', name: typed, note: shared.note });
      }
    }
    else if (compact) {
      compactEntries.push(shared.no + ')' + shared.amount);
    }
    else if (layout === 'normal-hidden') {
      // Descriptions hidden: the line's number and its price, nothing else -- no name, no
      // quantity or unit, no "@ rate" under it. The shop asked for exactly "1 ... 170".
      rows.push({ t: 'item', no: shared.no, amount: shared.amount, name: '' });
    }
    else {
      const name = typedAll;
      rows.push({ t: 'item', name: line.given ? GIVEN_MARK + name : name, ...shared });
    }
  });

  /*
   * What they already owed. It is part of what is being asked for, so TOTAL counts it -- which is
   * what makes TOTAL - Paid = Balance true on the paper.
   *
   * Gated on showBalance: without the Paid and Balance lines under it, a larger TOTAL has
   * nothing to explain it, and a cash customer would be handed a slip demanding more than they
   * just bought. Never printed when it is negative -- a customer in credit would make TOTAL
   * smaller than the lines above it, which reads as a fault.
   */
  const carried = carriedBalance(bill.showBalance, bill.previousBalance);
  // Only a bill the server marked: older bills with an advance on file print as they always did.
  const advance = round2(bill.advance ?? 0);
  /*
   * Build 117: with the balance printed, the paper ends the way the bill screen's list does --
   * Today's total, Old balance with its date, Advance, TOTAL, Paid, Remaining balance, one to a
   * line under the items (`paymentRows` below). Builds 70-116 printed the old balance as a
   * numbered line of the table and Paid and Balance together on one line.
   */
  const summary = bill.showBalance === true;

  if (compact) {
    const entries = !summary && advance > 0 ? [...compactEntries, labels.advance + ' -' + money(advance)] : compactEntries;
    for (const text of compactLines(entries, dots)) rows.push({ t: 'center', text, size: RASTER.itemSize });
  }
  else if (!summary && advance > 0) {
    rows.push({ t: 'item', no: '', name: labels.advance, amount: '-' + money(advance) });
  }

  rows.push({ t: 'sep' });
  /*
   * What the total was moved by to land on the shop's rounding step, so the lines above still
   * add up to what TOTAL says. Only when something was rounded: a "Round off 0" line on every
   * slip would be paper spent saying nothing.
   */
  const roundOff = round2(bill.roundOff ?? 0);
  if (roundOff !== 0) {
    rows.push({
      t: 'kv', left: labels.roundOff, right: (roundOff > 0 ? '+' : '') + money(roundOff), size: 22,
    });
  }
  const pay = paymentRows(bill, labels);
  if (summary) {
    rows.push({ t: 'kv', left: pay.today.left, right: pay.today.right, size: 22 });
    if (pay.old) rows.push({ t: 'kv', left: pay.old.left, right: pay.old.right, size: 22 });
    if (pay.advance) rows.push({ t: 'kv', left: pay.advance.left, right: pay.advance.right, size: 22 });
  }
  // bill.total is the shop's own figure and is left alone; only what the paper says changes.
  rows.push({ t: 'kv', left: pay.total.left, right: pay.total.right, size: 30, bold: true });
  if (summary) {
    rows.push(
      { t: 'kv', left: pay.paid.left, right: pay.paid.right, size: 22 },
      ...pay.split.map((r): Row => ({ t: 'kv', left: r.left, right: r.right, size: 20 })),
      { t: 'kv', left: pay.left.left, right: pay.left.right, size: 26, bold: true },
    );
  } else if (bill.balanceOut === true) {
    // The old balance was left out: what was paid for this bill, and what is left of this bill alone.
    rows.push(
      { t: 'kv', left: pay.paid.left, right: pay.paid.right, size: 22 },
      ...pay.split.map((r): Row => ({ t: 'kv', left: r.left, right: r.right, size: 20 })),
      ...(pay.own ? [{ t: 'kv', left: pay.own.left, right: pay.own.right, size: 26, bold: true } as Row] : []),
    );
  }

  /**
   * The bill's own note, under the totals and above the shop's footer line.
   *
   * A plain `center` row rather than a row kind of its own, on purpose: four renderers draw a
   * slip and none of them handles an unknown kind, so a fifth kind is a fifth chance for one of
   * them to draw nothing. `center` is also the only row the rasterisers already word-wrap by
   * measurement, which is what a free-text note on a 58mm roll needs.
   */
  const note = (bill.note ?? '').trim();
  if (note !== '') {
    rows.push(
      { t: 'space', h: 2 },
      { t: 'center', text: labels.note + ': ' + note, size: 22 },
    );
  }

  rows.push(...footerRows(settings, lang));

  return { width: paperProfile(settings.paper).dots, rows };
}

/** One row of a bill's payment block: its words and its figure. */
export interface PayRow { left: string; right: string }

/**
 * How money came, for the paper (build 121): one way is said beside its figure ("Paid (Cash)"),
 * both ways get a row each under it. Nothing for money nobody was asked about, or for none.
 */
export function howPaid(
  taken: number, digital: number | null | undefined, labels: Pick<ReceiptLabels, 'cash' | 'digital'>,
): { beside: string; under: PayRow[] } {
  const s = paySplit(taken, digital);
  if (!s || !(taken > 0)) return { beside: '', under: [] };
  if (s.digital === 0 || s.cash === 0) return { beside: ' (' + (s.cash > 0 ? labels.cash : labels.digital) + ')', under: [] };
  return { beside: '', under: [{ left: labels.cash, right: money(s.cash) }, { left: labels.digital, right: money(s.digital) }] };
}

/**
 * A bill's payment block as the slip and the shared PDF print it (build 117), in the order the
 * bill screen's list shows it: Today's total, Old balance with its date (when they owed
 * something and it is printed), Advance (money they had paid ahead, taken off), TOTAL, Paid,
 * Remaining balance. TOTAL is there whether or not the rest is printed.
 */
export function paymentRows(bill: Bill, labels: ReceiptLabels): {
  today: PayRow; old: PayRow | null; advance: PayRow | null; total: PayRow; paid: PayRow;
  /** Cash and Digital under Paid, when it came both ways. */
  split: PayRow[];
  left: PayRow;
  /** Left of this bill alone, on one the old balance was left out of (build 122); null when it is paid. */
  own: PayRow | null;
} {
  const how = howPaid(bill.paid, bill.digital, labels);
  const carried = carriedBalance(bill.showBalance, bill.previousBalance);
  const advance = round2(bill.advance ?? 0);
  return {
    today: { left: labels.today, right: money(round2(bill.total)) },
    old: carried > 0
      ? { left: bill.previousBalanceAt ? labels.oldBalance + ' ' + dateStamp(bill.previousBalanceAt) : labels.oldBalance, right: money(carried) }
      : null,
    advance: advance > 0 ? { left: labels.advance, right: '-' + money(advance) } : null,
    total: { left: labels.total, right: money(round2(bill.total + carried - advance)) },
    paid: { left: labels.paid + how.beside, right: money(bill.paid) },
    split: how.under,
    left: { left: labels.left, right: money(bill.balance) },
    own: bill.balanceOut === true && round2(bill.total - bill.paid) > 0
      ? { left: labels.billLeft, right: money(round2(bill.total - bill.paid)) }
      : null,
  };
}

/**
 * The lines with each one's rate set so it comes to its amount rounded on `step` (see
 * roundedRate). A step of 0 changes nothing. Used by the server when a bill is saved and by the
 * preview, so the two agree on every figure.
 */
export function roundLines<L extends BillLine>(lines: L[], step: number): L[] {
  if (!(step > 0)) return lines;
  return lines.map((l) => {
    const rate = roundedRate(l.qty, l.rate, step);
    return rate === l.rate ? l : { ...l, rate };
  });
}

export function billTotal(lines: BillLine[]): number {
  return round2(lines.reduce((sum, l) => sum + lineAmount(l.qty, l.rate), 0));
}

