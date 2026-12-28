import { billTotal, isPriceOnly, roundLines } from './doc';
import { groupLinesByCategory } from './stock';
import { receiptStyleOf } from './types';
import type { Bill, BillLine, Customer, Ink, StockTicks } from './types';

/**
 * A bill being written, whole enough to put down and pick up again.
 *
 * A second customer arriving while the first bill is half-written used to mean either making them
 * wait or throwing away what was on the slip. So the app holds several of these and the shopkeeper
 * moves between them.
 *
 * Every field is one the bill screen used to keep on its own. Nothing here is derived: the total
 * is worked out from the lines, and the payment and the print-balance flags travel with the bill
 * because a part payment typed against one customer must not follow the shopkeeper to another.
 */
export type Draft = {
  id: string;
  lines: BillLine[];
  customer: Customer | null;
  /** When the attached customer's balance was last added to, for the dated line on the slip. */
  customerBalanceAt: string | null;
  /** What has been typed into the customer boxes but not yet attached to anybody. */
  typed: { name: string; nameKn: string; phone: string };
  /** What was paid in all, as typed; blank is nothing for a customer, in full for a walk-in. */
  paidInput: string;
  /** How much of that was digital, as typed (build 121): see readPay. Absent or blank is none. */
  digitalInput?: string;
  /** The balance lines print: set by itself, whenever the customer owes or is left owing something. */
  printBalance: boolean;
  /** The old balance is left out of this bill, by the button on its row (Bill.balanceOut). Absent: it is in. */
  balanceOut?: boolean;
  /** The bill's own note, which prints under the totals. Travels with the bill like the payment. */
  note: string;
  /** Item descriptions left off the customer's copy (Bill.hideNames). Absent on older drafts. */
  hideNames?: boolean;
  /**
   * This bill is being written on the calculator keypad (build 105). It belongs to the bill, not
   * the device: other tabs, and the next bill once this one is saved or cleared, start without it.
   */
  calc?: boolean;
  /**
   * What the stock app knows this bill by while it is being written.
   *
   * Not `id`: that names the tab, and a tab that is cleared or printed keeps its id and starts a
   * new bill. Stock has to see a new bill then, or the next customer's lines would land under
   * the last one's draft on the worker screen. So every emptyDraft draws a fresh one, and the
   * saved bill carries it so stock can swap the draft for the bill.
   */
  draftId: string;
  /**
   * When each line's given tick last changed on this device, by the line's itemId, in epoch
   * milliseconds. Stock's workers tick lines too; when the two disagree the later one wins, and
   * this is billing's half of that comparison.
   */
  givenAt: Record<string, number>;
  /**
   * 'quotation' while this tab is being written as a quotation (an estimate, not a sale): Save
   * and Print then save a quotation, and the stock app's worker screen is not sent it. Absent is
   * a bill, as every draft was before quotations existed.
   */
  kind?: 'quotation';
  /** The quotation this bill was opened from ("Make bill"); marked billed once it is saved. */
  fromQuotation?: number;
  /** The saved quotation this tab is changing (History -> Quotations -> Edit): Save keeps its number. */
  editsQuotation?: number;
  /** The saved bill this tab is editing (History -> Edit): Save updates it instead of a new one. */
  editsBill?: EditTarget;
  /**
   * While Group by has moved this bill's lines: their ids in the order they were written, so that
   * switching it off puts every line back where it was (build 118). Absent when nothing was moved.
   */
  order?: string[];
};

/**
 * A saved bill open for editing: its number and date, and what its customer owed walking in --
 * the figure the screen works the advance and the balance from, not what they owe now (which
 * already has this bill in it).
 */
export type EditTarget = {
  no: number;
  at: string;
  customerId?: string;
  previousBalance: number;
  previousBalanceAt: string | null;
  /** What the date box says, when it has been typed in (editedBillDate reads it). */
  dateText?: string;
};

/**
 * How many bills may be waiting at once.
 *
 * A guess at a kirana counter, not a technical limit -- two or three is the realistic case. The
 * cost of a large number is handwriting: a written line is a few kilobytes of stroke coordinates,
 * so a stack of long bills is real storage. If the shop wants more, this is the only line to
 * change.
 */
export const MAX_PARKED = 6;

export function emptyDraft(id: string): Draft {
  return {
    id,
    lines: [],
    customer: null,
    customerBalanceAt: null,
    typed: { name: '', nameKn: '', phone: '' },
    paidInput: '',
    printBalance: false,
    note: '',
    draftId: newDraftId(),
    givenAt: {},
  };
}

/** A draft id no other device will draw: the clock, and randomness after it. */
export function newDraftId(): string {
  return 'd_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/**
 * A draft read back from storage, with anything it predates filled in.
 *
 * A parked bill is written to the device as JSON and read back on the next start, which means a
 * bill parked by yesterday's app is read by today's. Casting it and trusting the shape is how a
 * field added here becomes `undefined` on somebody's tablet -- and `isDraftEmpty` would then call
 * `.trim()` on it and take the bill screen down on launch, with the shopkeeper's half-written
 * bill inside. Everything added after the first release belongs in here.
 */
export function reviveDraft(raw: Draft): Draft {
  return {
    ...raw,
    note: typeof raw.note === 'string' ? raw.note : '',
    draftId: typeof raw.draftId === 'string' && raw.draftId ? raw.draftId : newDraftId(),
    givenAt: raw.givenAt && typeof raw.givenAt === 'object' ? raw.givenAt : {},
    kind: raw.kind === 'quotation' ? 'quotation' : undefined,
    calc: raw.calc === true ? true : undefined,
    balanceOut: raw.balanceOut === true ? true : undefined,
    fromQuotation: typeof raw.fromQuotation === 'number' && raw.fromQuotation > 0 ? raw.fromQuotation : undefined,
    editsQuotation: raw.kind === 'quotation' && typeof raw.editsQuotation === 'number' && raw.editsQuotation > 0 ? raw.editsQuotation : undefined,
    editsBill: raw.editsBill && typeof raw.editsBill.no === 'number' && raw.editsBill.no > 0 ? raw.editsBill : undefined,
    order: Array.isArray(raw.order) && raw.order.every((id) => typeof id === 'string') ? raw.order : undefined,
  };
}

/** The bill's lines, by id, in the order they were written: what was known, then the lines added since. */
function writtenOrder(d: Draft): string[] {
  // A blank line is where the next item goes: it takes its place in the order once it is filled.
  const used = d.lines.filter((l) => lineHasSomething(l) || l.stockItemId || l.nameEn.trim()).map((l) => l.itemId);
  const here = new Set(used);
  const known = (d.order ?? []).filter((id) => here.has(id));
  const had = new Set(known);
  return [...known, ...used.filter((id) => !had.has(id))];
}

/**
 * Group by, on: the bill's lines sorted by category, with the order they were written in kept
 * beside them (build 118). The same draft when nothing moves. `held` lines stay put (GroupWait).
 */
export function groupDraft(d: Draft, held?: ReadonlySet<string>): Draft {
  const lines = groupLinesByCategory(d.lines, held);
  return lines === d.lines ? d : { ...d, order: writtenOrder(d), lines };
}

/**
 * Group by, off: every line back where it was written, lines added since after them, blank lines
 * last (build 118, the shop's asking: "if it is deselected it should return to its original
 * state"). The same draft when Group by never moved anything on it.
 */
export function ungroupDraft(d: Draft): Draft {
  if (!d.order) return d;
  const { order: _done, ...rest } = d;
  const at = new Map(writtenOrder(d).map((id, i) => [id, i]));
  const place = (l: BillLine) => at.get(l.itemId) ?? Number.MAX_SAFE_INTEGER;
  // Sorting is stable, so blank lines keep their own order at the foot.
  return { ...rest, lines: [...d.lines].sort((a, b) => Math.sign(place(a) - place(b))) };
}

/** How big a draft sent to stock may get, handwriting and all. */
export const STOCK_DRAFT_MAX_BYTES = 40_000;

/** How often a bill waiting in another tab is mentioned to stock again, so its worker screen keeps it. */
export const STOCK_PARKED_MS = 60_000;
/**
 * The bills in the other tabs that stock is due to hear of (build 118): changed since it was last
 * told, or not mentioned for a minute. The worker screen shows the bills open at the counter and no
 * others, and until now only the bill showing was sent: one waiting in a tab dropped off the list.
 */
export function parkedToTell(list: readonly Draft[], showing: string, told: ReadonlyMap<string, { d: Draft; at: number }>, now = Date.now()): Draft[] {
  return list.filter((d) => {
    if (d.draftId === showing || !d.lines.some(lineHasSomething)) return false;
    const last = told.get(d.draftId);
    return !last || last.d !== d || now - last.at >= STOCK_PARKED_MS;
  });
}

/** Ink with its points rounded to whole units and every `step`th point kept. */
function slimInk(ink: Ink, step: number): Ink {
  return {
    w: Math.round(ink.w),
    h: Math.round(ink.h),
    strokes: ink.strokes.map((s) => {
      const out: number[] = [];
      const n = s.length / 2;
      for (let i = 0; i < n; i += 1) {
        // Keep the last point of every stroke so a thinned word still ends where it was written.
        if (i % step === 0 || i === n - 1) out.push(Math.round(s[2 * i]!), Math.round(s[2 * i + 1]!));
      }
      return out;
    }).filter((s) => s.length > 0),
  };
}

/**
 * The bill being written, as the stock app's worker screen is sent it.
 *
 * Names, quantities, units, ticks -- and the handwriting itself, so a worker can read a written
 * line straight away instead of waiting for it to be digitised. The strokes are rounded to whole
 * units and, if the whole draft would pass STOCK_DRAFT_MAX_BYTES, thinned; as a last resort the
 * writing is left off and only `ink: true` says it is there. Blank scaffolding lines are left out
 * like on paper.
 */
export function draftForStock(d: Draft, closed = false) {
  const kept = closed ? [] : d.lines.filter(lineHasSomething);
  const build = (step: number) => kept.map((l) => {
    const strips = [l.ink, ...(l.moreInk ?? [])].filter((i): i is Ink => i != null && i.strokes.length > 0);
    const inkOut: Ink | boolean = step > 0 && l.ink && l.ink.strokes.length > 0 ? slimInk(l.ink, step) : strips.length > 0;
    const more = step > 0 ? (l.moreInk ?? []).filter((i) => i.strokes.length > 0).map((i) => slimInk(i, step)) : [];
    return {
      key: l.itemId,
      nameEn: l.nameEn,
      nameKn: l.nameKn,
      qty: l.qty,
      ...(l.unit ? { unit: l.unit } : {}),
      rate: l.rate,
      ...(l.stockItemId ? { stockItemId: l.stockItemId } : {}),
      given: l.given === true,
      ...(d.givenAt[l.itemId] ? { givenAt: d.givenAt[l.itemId] } : {}),
      ink: inkOut,
      ...(more.length > 0 ? { moreInk: more } : {}),
    };
  });
  const customerName = (d.customer?.name || d.customer?.nameKn || d.typed.name || d.typed.nameKn).trim();
  const wrap = (lines: ReturnType<typeof build>) => ({
    draftId: d.draftId,
    ...(customerName ? { customerName: customerName.slice(0, 80) } : {}),
    ...(closed ? { closed: true } : {}),
    lines,
  });
  // Full detail first, then every 2nd, 4th, 8th point; then no strokes at all.
  for (const step of [1, 2, 4, 8, 0]) {
    const body = wrap(build(step));
    if (step === 0 || JSON.stringify(body).length <= STOCK_DRAFT_MAX_BYTES) return body;
  }
  return wrap(build(0));
}

/** How big a bill in progress sent to the shop's other devices may get (build 111). */
export const LIVE_DRAFT_MAX_BYTES = 150_000;
/** How often a device sends its open bills and looks at the other devices' (build 111). */
export const LIVE_POLL_MS = 4_000;
/** An open bill nobody changed is sent again this often anyway, so it stays listed elsewhere. */
export const LIVE_HEARTBEAT_MS = 30_000;

/**
 * A bill being written on one device, as the shop's other devices see it (build 111): enough to
 * look at it and to carry on with it there. Writing is thinned, like stock's copy, if the whole
 * would pass LIVE_DRAFT_MAX_BYTES, and left off as a last resort.
 */
export type LiveDraft = {
  draftId: string;
  kind?: 'quotation';
  customer: { id: string; name: string; nameKn?: string; phone?: string } | null;
  typed: { name: string; nameKn: string; phone: string };
  paidInput: string;
  digitalInput?: string;
  balanceOut?: boolean;
  note: string;
  hideNames?: boolean;
  lines: BillLine[];
};

/** One open bill on another device, as the server lists it. */
export type LiveDraftEntry = { draftId: string; deviceName: string; at: number; total: number; draft: LiveDraft };

export function draftForDevices(d: Draft): LiveDraft {
  const kept = d.lines.filter(lineHasSomething);
  const build = (step: number): BillLine[] => kept.map((l) => {
    if (step === 1) return l;
    const { ink, moreInk, ...rest } = l;
    if (step === 0) return rest as BillLine;
    return {
      ...rest,
      ...(ink && ink.strokes.length ? { ink: slimInk(ink, step) } : {}),
      ...(moreInk && moreInk.length ? { moreInk: moreInk.filter((i) => i.strokes.length).map((i) => slimInk(i, step)) } : {}),
    } as BillLine;
  });
  const c = d.customer;
  const wrap = (lines: BillLine[]): LiveDraft => ({
    draftId: d.draftId,
    ...(d.kind === 'quotation' ? { kind: 'quotation' as const } : {}),
    customer: c ? { id: c.id, name: c.name, ...(c.nameKn ? { nameKn: c.nameKn } : {}), ...(c.phone ? { phone: c.phone } : {}) } : null,
    typed: d.typed,
    paidInput: d.paidInput,
    ...(d.digitalInput ? { digitalInput: d.digitalInput } : {}),
    ...(d.balanceOut ? { balanceOut: true } : {}),
    note: d.note,
    ...(d.hideNames ? { hideNames: true } : {}),
    lines,
  });
  for (const step of [1, 2, 4, 8]) {
    const body = wrap(build(step));
    if (JSON.stringify(body).length <= LIVE_DRAFT_MAX_BYTES) return body;
  }
  return wrap(build(0));
}

/**
 * Another device's open bill as a bill, for its preview: who, the lines, the total, nothing paid yet.
 * `no` is the number it would most likely get, as a bill's own preview shows (provisional).
 */
export function liveDraftBill(e: LiveDraftEntry, no = 0): Bill {
  const d = e.draft;
  const who = d.customer
    ? { id: d.customer.id, name: d.customer.name, nameKn: d.customer.nameKn, phone: d.customer.phone ?? '' }
    : d.typed.name.trim() || d.typed.nameKn.trim() || d.typed.phone.trim()
      ? { id: 'pending', name: d.typed.name.trim(), nameKn: d.typed.nameKn.trim(), phone: d.typed.phone.trim() }
      : null;
  return {
    no,
    at: new Date(e.at).toISOString(),
    ...(d.kind === 'quotation' ? { kind: 'quotation' as const } : {}),
    ...(who ? { customer: who } : {}),
    lines: d.lines,
    total: e.total,
    paid: e.total,
    balance: 0,
    showBalance: false,
    ...(d.hideNames ? { hideNames: true } : {}),
    note: d.note,
  } as Bill;
}

/**
 * Stock's ticks folded into a draft: per line, whichever side changed it last wins.
 *
 * A worker ticking an item fetched turns on `given` here, unless the counter changed that line's
 * tick after the worker did. Returns the draft untouched when nothing moved, so React can bail
 * out the way patchActive needs it to.
 */
export function mergeStockTicks(d: Draft, ticks: StockTicks): Draft {
  let lines = d.lines;
  let givenAt = d.givenAt;
  d.lines.forEach((l, i) => {
    const tick = ticks[l.itemId];
    if (!tick || typeof tick.at !== 'number') return;
    if (tick.at <= (givenAt[l.itemId] ?? 0)) return;
    if ((l.given === true) === (tick.fetched === true)) return;
    if (lines === d.lines) lines = [...d.lines];
    lines[i] = { ...l, given: tick.fetched === true };
    givenAt = { ...givenAt, [l.itemId]: tick.at };
  });
  return lines === d.lines ? d : { ...d, lines, givenAt };
}

/**
 * Whether a line carries anything at all.
 *
 * Written, priced, or typed -- any one of the three. The slip always keeps a spare line at the
 * foot, so "is there anything here" is asked constantly: to decide what prints, what to keep when
 * a bill is parked, when to add the next blank line, and whether a line can be cleared.
 *
 * It lives here because it was being written out by hand in nine places, and two of them still
 * said `!ink && rate === 0` -- the rule from before items could be typed. On those two the cross
 * that clears a line was greyed out for every typed item that had not been priced yet, so the
 * shopkeeper could cancel a hand-written line but not a typed one.
 */
/** Whether anything is written by hand on a line, on its first strip or an added one. */
/** How a line on the bill is written: with the pen, or typed. */
export type LineMode = 'ink' | 'text';
/** Where the device keeps the shopkeeper's choice for new lines (Bill screen, beside the printer). */
export const LINE_MODE_KEY = 'shridhar.lineMode';

/**
 * Whether a line shows its writing strip (else its typing boxes): the shopkeeper's switch for this
 * line if they used it, else the way it was last written, else what is on it, else the device's
 * choice for new lines -- writing, unless it has been set to typing.
 */
export function lineIsWriting(line: BillLine, chosen: boolean | undefined, newLines: LineMode): boolean {
  if (chosen != null) return chosen;
  if (line.lastMode) return line.lastMode !== 'text';
  if (lineHasInk(line)) return true;
  if (line.nameKn.trim() || line.nameEn.trim()) return false;
  return newLines !== 'text';
}

/** A stored choice read back: typing only when it says so. */
export function readLineMode(raw: unknown): LineMode {
  return raw === 'text' ? 'text' : 'ink';
}

export function lineHasInk(l: BillLine): boolean {
  return (l.ink != null && l.ink.strokes.length > 0) || (l.moreInk ?? []).some((i) => i.strokes.length > 0);
}

/**
 * Where the action key on a typed item goes: the next line with no handwriting on it.
 *
 * Written lines in between are stepped over, never turned into typing lines -- which is what
 * happened, and it hid the writing the shopkeeper had just done. -1 when there is none below,
 * and the caller goes to the fresh blank line the slip always keeps.
 */
export function nextTypingLine(lines: readonly BillLine[], from: number): number {
  for (let i = from + 1; i < lines.length; i += 1) if (!lineHasInk(lines[i]!)) return i;
  return -1;
}

export function lineHasSomething(l: BillLine): boolean {
  return (l.ink != null && l.ink.strokes.length > 0)
    || (l.moreInk ?? []).some((i) => i.strokes.length > 0)
    || l.rate > 0 || l.nameKn.trim() !== '';
}

/**
 * Nothing on it worth keeping.
 *
 * The slip always carries one blank line so there is somewhere to write next, so "empty" cannot
 * mean "no lines". It means nothing written, nothing priced, nobody attached and nothing typed --
 * which is what lets a spare bill be closed without asking, and lets the tab row hide a bill the
 * shopkeeper only opened by accident.
 */
export function isDraftEmpty(d: Draft): boolean {
  if (d.customer) return false;
  if (d.typed.name.trim() || d.typed.nameKn.trim() || d.typed.phone.trim()) return false;
  // A bill carrying nothing but a note is still something the shopkeeper wrote down on purpose.
  if (d.note.trim()) return false;
  return !d.lines.some(lineHasSomething);
}

/**
 * What the bill comes to so far, for the tab that names it: each line rounded on the shop's
 * `roundTo` step, exactly as the bill's own total and the receipt show it (110, not 110.04).
 */
export function draftTotal(d: Draft, step = 0): number {
  return billTotal(roundLines(d.lines, step));
}

/**
 * Take one out of the stack.
 *
 * Never returns an empty stack: closing the last bill leaves a fresh blank one, because the bill
 * screen has to have something to write on. The caller supplies the id for that replacement so
 * this stays pure and testable.
 */
export function closeDraft(list: Draft[], id: string, freshId: string): Draft[] {
  const left = list.filter((d) => d.id !== id);
  return left.length > 0 ? left : [emptyDraft(freshId)];
}

/** Which bill should be showing once `id` has gone -- the one before it, or the first one left. */
export function afterClosing(list: Draft[], id: string, activeId: string): string {
  if (id !== activeId) return activeId;
  const at = list.findIndex((d) => d.id === id);
  const left = list.filter((d) => d.id !== id);
  if (left.length === 0) return '';
  return (left[Math.max(0, at - 1)] ?? left[0])!.id;
}

/**
 * The stack once a bill has been saved: its tab gone, or cleared when it was the only one. By the
 * tab and the bill in it, not by whichever is showing (build 121): saving can take seconds on a
 * slow line, and a shopkeeper who had moved to another bill meanwhile lost THAT one, while the saved
 * bill stayed open to be saved again.
 */
export function closeSaved(
  parked: { list: Draft[]; activeId: string }, saved: { id: string; draftId: string }, freshId: string,
): { list: Draft[]; activeId: string } {
  if (!parked.list.some((d) => d.id === saved.id && d.draftId === saved.draftId)) return parked;
  if (parked.list.length <= 1) return { ...parked, list: [emptyDraft(saved.id)], activeId: saved.id };
  const next = afterClosing(parked.list, saved.id, parked.activeId);
  const list = closeDraft(parked.list, saved.id, freshId);
  return { list, activeId: list.some((d) => d.id === next) ? next : list[0]!.id };
}

/**
 * The day a customer's old balance is dated by, from what is already in hand: their newest bill or
 * payment, the same day the server gives as `balanceAt`. Null when nothing is owed, and when their
 * last bill left the old balance out (build 122): it keeps an earlier date, which only the server knows.
 */
export function owedSince(c: Pick<Customer, 'balance' | 'lastVisit' | 'balanceOutAt'> | null | undefined): string | null {
  if (!c || !(c.balance > 0) || !c.lastVisit) return null;
  return c.balanceOutAt && c.balanceOutAt >= c.lastVisit ? null : c.lastVisit;
}

/** A bill whose customer owes something and which does not know since when. A bill being edited keeps its own. */
const undated = (d: Draft): boolean => !d.editsBill && d.customer != null && d.customer.balance > 0 && !d.customerBalanceAt;

/** The customers whose old balance has no date yet on some open bill, as ids with commas between. */
export function undatedCustomers(list: Draft[]): string {
  return [...new Set(list.filter(undated).map((d) => d.customer!.id))].join(',');
}

/**
 * The date the server gave for one customer's old balance, put on every open bill of theirs. Not
 * only on the bill showing (build 121): the answer comes a moment later, by when another tab may be
 * up, and the bill it was for was left without its date for good.
 */
export function dateBalances(list: Draft[], customerId: string, at: string | null): Draft[] {
  if (!at) return list;
  let moved = false;
  const next = list.map((d) => {
    if (d.editsBill || d.customer?.id !== customerId || d.customerBalanceAt === at) return d;
    moved = true;
    return { ...d, customerBalanceAt: at };
  });
  return moved ? next : list;
}

let counter = 0;

/**
 * An id no other line will share.
 *
 * The old form was `'line-' + Date.now() + '-' + cart.length`, which is unique only while there
 * is one bill: two bills whose lines are made in the same millisecond at the same length collide.
 * The writing strips are keyed by this id, so a collision makes React reuse a mounted pad and one
 * bill's handwriting appears on another's line -- and undo then commits it there. The counter is
 * what makes that impossible.
 */
export function nextLineId(prefix = 'line'): string {
  counter += 1;
  return prefix + '-' + Date.now().toString(36) + '-' + counter.toString(36);
}

/**
 * Whether the bill screen should turn "hide descriptions" on by itself: the shop's receipt style
 * is Compact and the bill being written is price-only (blank rows ignored). Used on a change of
 * either, so the switch stays the shop's to turn off once a description is added.
 */
export function shouldAutoHide(
  lines: BillLine[],
  settings: { receiptStyle?: string; hiddenReceipt?: string },
): boolean {
  return receiptStyleOf(settings) === 'compact' && isPriceOnly({ lines: lines.filter(lineHasSomething) });
}
