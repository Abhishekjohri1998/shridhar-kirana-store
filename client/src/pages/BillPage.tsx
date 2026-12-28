import { Fragment, useEffect, useRef, useState } from 'react';
import {
  FALLBACK_UNIT, unitText, lineHasSomething, nextTypingLine,
  buildReceipt,
  checkCustomer,
  customerName,
  draftTotal,
  isDraftEmpty,
  MAX_PARKED,
  evaluateAmount,
  looksLikeSum,
  money,
  pageFlip,
  readPay, typePay, payInFull, payWithoutOld, type PayBox,
  parsePrice,
  round2,
  roundedLineAmount, roundLines,
  lineName,
  slipTailPadding,
  carriedBalance, advanceFor, dayInput, editedBillDate, localInput, parseDayInput, customerIdFromScan, unitTone, liveDraftBill, type LiveDraftEntry, lineIsWriting, readLineMode, LINE_MODE_KEY, type LineMode,
  dateStamp,
  type Bill,
  type Customer, inkStripAspect, INK_MARK_W, INK_ROW_HEIGHT, paperProfile, lineHasInk,
  SHORTCUTS, adjacentBill, customerFieldFor, lineMoveFor, moveInColumn, shortcutFor, shortcutLine, nameShortcutLine,
  type BillLine, type LineColumn, type ShortcutAction,
  rateText, unitMenuStart, unitMenuStep, matchedLabel, calcBus,
  calcTerm, calcTermText, calcTyping, nextLineId,
} from '@shridhar/shared';
import { CalcPad } from '../components/CalcPad';
import { useNavigate } from 'react-router-dom';
import { CustomerBar, type CustomerFocus } from '../components/CustomerBar';
import { Dialog } from '../components/Dialog';
import { InkPad, type InkPadHandle } from '../components/InkPad';
import { ReceiptView } from '../components/ReceiptView';
import { useLiveDrafts } from '../lib/useLiveDrafts';
import { usePrint } from '../lib/usePrint';
import { useKeepFresh, useShop } from '../lib/useShop';
import { useStockSuggest } from '../lib/useStockSuggest';
import { useScanner } from '../lib/useScanner';
import { api } from '../lib/api';

/**
 * The slip.
 *
 * This is the shop's paper receipt, on glass. Each line is written by hand -- the quantity and
 * the item, in Kannada, the way the shopkeeper already writes them -- and the price is typed
 * beside it in digits. Typed, because a total can only be added up from numbers the machine can
 * read; handwriting a price would mean guessing at it.
 *
 * There is no product catalogue and no search. The shop does not keep one, and asking it to
 * maintain one was the software's idea rather than the shop's.
 */
/** The writing strip's height. Shorter than the old 80 at the shop's asking; its shape still
 *  follows the paper, so the printed size is unchanged. */
const STRIP_H = 64;
/** Longer than the paper's shape, for more room to write; the tablet uses the same. */
const STRIP_LONG = 1.3;
/** More room for a typed line than the writing strip has: it carries a rate box too. */
const TYPED_EXTRA = 200;

/**
 * A strip down the side of the bill for scrolling it with the pen or a finger: every line is a
 * writing strip, so dragging on one writes. Moves the list as far as the pen moves.
 */
function ScrollPad({ target }: { target: React.RefObject<HTMLOListElement | null> }) {
  const start = useRef<{ y: number; top: number } | null>(null);
  return (
    <div
      className="scroll-pad"
      role="scrollbar"
      aria-orientation="vertical"
      aria-valuenow={0}
      aria-label="Scroll the bill"
      onPointerDown={(e) => {
        try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* fine */ }
        start.current = { y: e.clientY, top: target.current?.scrollTop ?? 0 };
      }}
      onPointerMove={(e) => {
        if (!start.current || !target.current) return;
        target.current.scrollTop = start.current.top - (e.clientY - start.current.y);
      }}
      onPointerUp={() => { start.current = null; }}
      onPointerCancel={() => { start.current = null; }}
    >
      <span /><span /><span /><span /><span />
    </div>
  );
}

/** A unit in its colour (build 117): the default unit yellow, smaller lighter, bigger brighter. */
function toneCss(units: readonly { code: string; price: number }[], code: string | undefined, sell?: string) {
  const tone = unitTone(units, code, sell);
  return { background: tone.bg, borderColor: tone.border, color: tone.ink };
}

export function BillPage() {
  const shop = useShop();
  useKeepFresh();
  const printer = usePrint();
  const t = shop.t;
  const [error, setError] = useState<string | null>(null);
  /** The bill just saved, so a copy can go to the customer while they are still standing here. */
  const [justSaved, setJustSaved] = useState<Bill | null>(null);
  // Cleared when the shopkeeper moves to another bill: "Bill #14 saved" offering to share a
  // different bill's slip is worse than not offering at all. Not when the save itself closed the
  // tab (build 98): saved from a second tab, the note -- Share, WhatsApp -- went before it was seen.
  const savedAt = useRef(0);
  useEffect(() => {
    if (Date.now() - savedAt.current < 2000) return;
    setJustSaved(null);
  }, [shop.activeDraftId]);
  const [preview, setPreview] = useState<Bill | null>(null);
  /*
   * Calculator billing (build 102): a keypad, each + one item. On for the bill it was turned on for
   * (build 105), not the computer. Its items are found on the bill by their ids (build 112), so C
   * takes the last one back and AC all of them, however long ago they went on.
   */
  const calcOn = shop.calcOn;
  const setCalcOn = shop.setCalcOn;
  /*
   * The keypad's items (build 112): read off the bill itself -- the lines whose ids it gave them,
   * 'calc-...' -- not kept in a list beside it. That list was emptied by a switch to another tab and
   * by a restart, and AC and C then found nothing to take off while the items stayed on the bill.
   */
  const calcLines = shop.cart.filter((l) => l.itemId.startsWith('calc-'));
  /*
   * The item the keypad is typing (build 103): on the bill from the first key, the number in its
   * rate box and what comes after × in its quantity box; + leaves it there and starts the next.
   */
  const calcLive = useRef<{ id: string; text: string } | null>(null);
  /** A redraw whenever the item being typed changes (build 112): the keypad's top line and C read it. */
  const [, setCalcBeat] = useState(0);
  const setLive = (v: { id: string; text: string } | null) => {
    calcLive.current = v;
    setCalcBeat((n) => n + 1);
  };
  /** Bumped to give the keypad an empty box: a new bill, or the item being typed gone from this one. */
  const [calcPadKey, setCalcPadKey] = useState(0);
  useEffect(() => {
    // Saved, cleared or taken off by hand while it was being typed: the keypad starts afresh.
    const live = calcLive.current;
    if (live && !shop.cart.some((l) => l.itemId === live.id)) {
      setLive(null);
      setCalcPadKey((n) => n + 1);
    }
  }, [shop.cart]);
  useEffect(() => {
    setLive(null);
    setCalcPadKey((n) => n + 1);
  }, [shop.activeDraftId]);
  /** The items already added, as the keypad's top line shows them: its lines but the one being typed. */
  const calcDone = calcLines.filter((l) => l.itemId !== calcLive.current?.id);
  const calcTermOf = (l: BillLine) => calcTermText({ rate: l.rate, qty: l.qty > 0 ? l.qty : 1 });
  /*
   * Bills open on the shop's other devices (build 111): listed under a button in the tab row, each
   * to look at or take over. One taken from here closes, and the notice says where it went.
   */
  const live = useLiveDrafts();
  const [liveOpen, setLiveOpen] = useState(false);
  const [liveView, setLiveView] = useState<LiveDraftEntry | null>(null);
  useEffect(() => {
    if (!live.moved) return;
    setScanNote({ text: t('live.movedAway', { name: live.moved }), bad: true });
    live.clearMoved();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [live.moved]);
  const liveWho = (e: LiveDraftEntry) =>
    e.draft.customer?.name || e.draft.customer?.nameKn || e.draft.typed.name.trim() || e.draft.typed.phone.trim() || t('live.walkIn');
  const liveAgo = (e: LiveDraftEntry) => t('live.ago', { n: Math.max(0, Math.round((Date.now() - e.at) / 1000)) });
  const takeLive = async (e: LiveDraftEntry) => {
    const ok = await live.take(e);
    setLiveOpen(false);
    setLiveView(null);
    setScanNote({ text: ok ? t('live.taken') : t('live.takeFailed'), bad: !ok });
  };
  /* The keypad's item stays in sight (build 105), after the render that has its row. */
  const calcFollow = useRef<string | null>(null);
  useEffect(() => {
    const id = calcFollow.current;
    if (!id) return;
    calcFollow.current = null;
    rows.current[id]?.scrollIntoView({ block: 'nearest' });
  });
  /** Every key: the line shows the price so far; a sign at the end is not counted until its number comes. */
  const calcType = (text: string) => {
    const got = calcTyping(text);
    const live = calcLive.current;
    if (!got) {
      if (live) shop.dropCalcLine(live.id);
      setLive(null);
      return;
    }
    const id = live?.id ?? nextLineId('calc');
    setLive({ id, text: calcTermText(got) });
    shop.addCalcLine({ id, rate: got.rate, qty: got.qty });
    calcFollow.current = id;
  };
  const calcAdd = (text: string): boolean => {
    const got = calcTerm(text);
    if (!got) return false;
    const id = calcLive.current?.id ?? nextLineId('calc');
    setLive(null);
    shop.addCalcLine({ id, rate: got.rate, qty: got.qty });
    calcFollow.current = id;
    return true;
  };
  /** The keypad put away with an item half typed: it stays on the bill as it is. */
  const calcLeave = () => {
    setLive(null);
  };
  /**
   * AC (build 111, 112): every item the keypad put on this bill comes off -- each line with a keypad
   * id, so also those added before a tab switch or a restart -- and its sum starts again.
   */
  const calcClearAll = () => {
    setLive(null);
    for (const l of calcLines) shop.dropCalcLine(l.itemId);
  };
  /** C on an empty box: the last item added goes back to being typed; AC takes it off. */
  const calcUndo = (): string | null => {
    // Read off the bill as it is now, not as the last redraw saw it.
    const done = shop.cart.filter((l) => l.itemId.startsWith('calc-') && l.itemId !== calcLive.current?.id);
    const last = done[done.length - 1];
    if (!last) return null;
    const text = calcTermOf(last);
    setLive({ id: last.itemId, text });
    return text;
  };
  /** Price text per line, so half-typed values like "12." survive keystrokes. */
  const [priceText, setPriceText] = useState<Record<string, string>>({});
  /** The same for the quantity of a typed line: '' while the box is entered, until typed in. */
  const [qtyText, setQtyText] = useState<Record<string, string>>({});
  /** And for the rate of a typed line, while its box is being typed in. */
  const [rateBox, setRateBox] = useState<Record<string, string>>({});
  /** Stock's suggestions and re-quoting, which hide themselves when the link is off. */
  const stock = useStockSuggest();

  /*
   * The counter's barcode scanner. Stock knows every code; billing only asks (shared/src/scan.ts,
   * lib/useScanner.ts). A scan goes on the open bill: one more of a product already on it, else
   * the blank line at the foot. The notice under the customer bar says what happened.
   */
  const [scanNote, setScanNote] = useState<{ text: string; bad?: boolean } | null>(null);
  useEffect(() => {
    if (!scanNote) return undefined;
    const timer = setTimeout(() => setScanNote(null), scanNote.bad ? 6000 : 3000);
    return () => clearTimeout(timer);
  }, [scanNote]);
  const onScan = async (code: string) => {
    // A customer's QR card (build 105): them on this bill, not an item.
    const who = customerIdFromScan(code);
    if (who) {
      try {
        const got = await api.getCustomer(who);
        shop.setCustomer(got.customer);
        setScanNote({ text: t('bill.scanCustomer', { name: customerName(got.customer, shop.lang) || got.customer.phone }) });
      } catch {
        setScanNote({ text: t('bill.scanNoCustomer'), bad: true });
      }
      return;
    }
    const got = shop.stockOn ? await api.stockBarcode(code) : ({ kind: 'off' } as const);
    if (got.kind === 'unknown') {
      setScanNote({ text: t('bill.scanUnknown', { code }), bad: true });
      return;
    }
    if (got.kind === 'off') {
      setScanNote({ text: t('bill.scanOff'), bad: true });
      return;
    }
    const item = got.item;
    const name = (shop.lang === 'kn' ? item.nameKn || item.nameEn : item.nameEn || item.nameKn) || code;
    const done = await stock.addScanned(item);
    if (!done) {
      setScanNote({ text: t('bill.scanNoRoom'), bad: true });
      return;
    }
    setPriceText((prev) => { const { [done.key]: _p, ...rest } = prev; return rest; });
    setQtyText((prev) => { const { [done.key]: _q, ...rest } = prev; return rest; });
    setRateBox((prev) => { const { [done.key]: _r, ...rest } = prev; return rest; });
    const unit = item.units.find((u) => u.code === (item.matchedUnit ?? item.sellUnit)) ?? item.units[0];
    setScanNote({
      text: done.more
        ? t('bill.scanMore', { name, qty: String(done.qty) })
        : t('bill.scanAdded', { name, rate: unit ? '₹' + money(unit.price) : '' }),
    });
  };
  useScanner((code) => { void onScan(code); });
  /** The line whose unit menu is open, if any; a click elsewhere or Escape shuts it. */
  const [unitMenu, setUnitMenu] = useState<string | null>(null);
  // Nothing on the bill moves to its group while a unit is being chosen, either.
  const { lineBox } = shop;
  useEffect(() => { lineBox(unitMenu != null); }, [unitMenu, lineBox]);
  const unitMenuRef = useRef<HTMLUListElement>(null);
  useEffect(() => {
    if (!unitMenu) return;
    const away = (e: MouseEvent) => {
      const el = e.target as Element | null;
      if (unitMenuRef.current?.contains(el) || el?.closest?.('.stock-unit')) return;
      setUnitMenu(null);
    };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [unitMenu]);
  /**
   * The unit chip Left and Right are on while the list is open (build 67): it starts on the
   * line's current unit; Enter picks it as a click would, Escape closes. Taken at the window,
   * before the focused unit button or the bill's own Enter can act on the key.
   */
  const [unitHi, setUnitHi] = useState(-1);
  const unitKeys = useRef<(e: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    if (!unitMenu) return;
    const keys = (e: KeyboardEvent) => unitKeys.current(e);
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  }, [unitMenu]);
  /** A pick or a unit change sets the line's own price and quantity, so half-typed text goes. */
  const clearTyped = (key: string) => {
    setPriceText((prev) => { const { [key]: _d, ...rest } = prev; return rest; });
    setQtyText((prev) => { const { [key]: _d, ...rest } = prev; return rest; });
    setRateBox((prev) => { const { [key]: _d, ...rest } = prev; return rest; });
  };
  /** The open unit list's chips in the order shown -- stock's units, then NOS. */
  const unitCodes = (line: BillLine) => [...stock.unitsFor(line).map((u) => u.code), FALLBACK_UNIT];
  const unitMenuAt = unitMenu ? shop.cart.findIndex((l) => l.itemId === unitMenu) : -1;
  const unitMenuLine = unitMenuAt >= 0 ? shop.cart[unitMenuAt] : undefined;
  // Stock's units can arrive after the list opens (loadUnits): start again on the current unit.
  const unitMenuKey = unitMenuLine ? unitMenuLine.itemId + '|' + unitCodes(unitMenuLine).join(',') : '';
  useEffect(() => {
    if (!unitMenuLine) { setUnitHi(-1); return; }
    setUnitHi(unitMenuStart(unitCodes(unitMenuLine), unitMenuLine.unit || FALLBACK_UNIT));
  }, [unitMenuKey]);
  /** A chip of the open list, by its place: the same as a click on it. */
  const pickUnitAt = (index: number, line: BillLine, at: number) => {
    const list = stock.unitsFor(line);
    const u = at >= 0 && at < list.length ? list[at] : undefined;
    if (u) {
      clearTyped(line.itemId);
      stock.changeUnit(index, line, u);
    } else if (at === list.length) {
      stock.chooseNos(index, line);
    }
    setUnitMenu(null);
  };
  unitKeys.current = (e: KeyboardEvent) => {
    const take = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') { take(); setUnitMenu(null); return; }
    if (!unitMenuLine) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      take();
      const n = unitCodes(unitMenuLine).length;
      setUnitHi((h) => unitMenuStep(h, e.key === 'ArrowLeft' ? -1 : 1, n));
    } else if (e.key === 'Enter') {
      take();
      pickUnitAt(unitMenuAt, unitMenuLine, unitHi);
    }
  };
  /** One writing strip per line, so a row's undo button can reach its own strokes. */
  const pads = useRef<Record<string, InkPadHandle | null>>({});
  /** The scrolling slip and its rows, for turning the page -- see `pageFlip`. */
  const sheet = useRef<HTMLOListElement>(null);
  const rows = useRef<Record<string, HTMLLIElement | null>>({});
  /** The item boxes, so a list can be typed straight down without reaching for the mouse. */
  const names = useRef<Record<string, HTMLInputElement | null>>({});
  /** The quantity and price boxes, which Enter hands on through: name, quantity, price. */
  const qtys = useRef<Record<string, HTMLInputElement | null>>({});
  const prices = useRef<Record<string, HTMLInputElement | null>>({});
  /** The rate boxes of typed lines, between the quantity and the price. */
  const rates = useRef<Record<string, HTMLInputElement | null>>({});
  /** The tick boxes and unit buttons, so Up and Down can walk those columns too. */
  const ticks = useRef<Record<string, HTMLInputElement | null>>({});
  const units = useRef<Record<string, HTMLButtonElement | null>>({});
  const customerFocus: CustomerFocus = useRef<CustomerFocus['current']>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  const navigate = useNavigate();
  const [tail, setTail] = useState(0);
  /** Which lines are being written rather than typed, by line id. See the mobile copy. */
  const [writing, setWriting] = useState<Record<string, boolean>>({});
  /** How new lines start on this computer: writing or typing (the switch beside the printer). */
  const [newLines, setNewLinesState] = useState<LineMode>(() => {
    try { return readLineMode(localStorage.getItem(LINE_MODE_KEY)); } catch { return 'ink'; }
  });
  const setNewLines = (mode: LineMode) => {
    setNewLinesState(mode);
    try { localStorage.setItem(LINE_MODE_KEY, mode); } catch { /* kept for this visit only */ }
  };
  /** The line whose pen is rubbing out rather than writing, if any. */
  const [erasing, setErasing] = useState<string | null>(null);

  /*
   * Rubbing out the last stroke of a line puts the pen back to writing. The eraser was left on
   * with its button greyed out -- nothing left to erase -- so the line could not be written on
   * again until the bill was cleared.
   */
  useEffect(() => {
    if (!erasing) return;
    const line = shop.cart.find((l) => l.itemId === erasing);
    if (!line || !lineHasInk(line)) setErasing(null);
  }, [erasing, shop.cart]);
  /** The strip has the printed item column's shape. See inkStripAspect. */
  const stripAspect = inkStripAspect(paperProfile(shop.settings.paper).dots, INK_MARK_W, INK_ROW_HEIGHT);

  /*
   * A page of blank slip under the last line, so the newest row can reach the top.
   *
   * Measured rather than assumed: the row is one height on a wide screen and another where it
   * has stacked into two lines.
   */
  useEffect(() => {
    const list = sheet.current;
    const last = shop.cart[shop.cart.length - 1];
    const row = last ? rows.current[last.itemId] : null;
    if (!list || !row) return;
    setTail(slipTailPadding(list.clientHeight, row.offsetHeight));
  }, [shop.cart, shop.activeDraftId]);

  /**
   * Turn the page when the newest line has fallen out of sight.
   *
   * Leaving the price box is the moment: it means "done with this one" and can never land
   * mid-stroke, which is what makes it safe to move the page at all.
   */
  const goToNewestLine = () => {
    const list = sheet.current;
    const last = shop.cart[shop.cart.length - 1];
    const row = last ? rows.current[last.itemId] : null;
    if (!list || !row) return;
    const y = pageFlip({
      rowTop: row.offsetTop,
      rowHeight: row.offsetHeight,
      offset: list.scrollTop,
      viewport: list.clientHeight,
    });
    if (y != null) list.scrollTo({ top: y, behavior: 'smooth' });
  };

  /*
   * Asked for on leaving the price box, done once the row it is about exists.
   *
   * Pricing the last line appends a fresh blank one, and that happens after the blur -- so
   * measuring straight away asks about the wrong row and finds it comfortably in view. The flag
   * is read after the render that added it.
   */
  const wantFlip = useRef(false);
  useEffect(() => {
    if (!wantFlip.current) return;
    wantFlip.current = false;
    goToNewestLine();
  });

  /**
   * Enter in an item box goes to the next item box -- never across to the price beside it.
   *
   * The shop writes the whole list first and prices it afterwards. On the last line there is no
   * next row yet: typing a name is what makes the blank one appear, and that lands after this,
   * so the wanted row is remembered and focused once it exists -- the same shape as wantFlip.
   */
  const wantName = useRef<string | null>(null);
  useEffect(() => {
    const wanted = wantName.current;
    if (wanted == null) return;
    // '' means "whichever line is newest", which is the one this typing brought into being.
    const newest = shop.cart[shop.cart.length - 1];
    // The newest line is the blank one only once it is there: a pick can move its line up beside
    // its category (groupLineByCategory), leaving a filled line last for a render. Wait for the blank.
    if (wanted === '' && newest && lineHasSomething(newest)) return;
    const target = wanted === '' ? newest?.itemId : wanted;
    const field = target ? names.current[target] : null;
    if (!field) return;
    wantName.current = null;
    field.focus();
  });

  /**
   * The quantity box to put the cursor in once it is there to take it.
   *
   * Picking a name re-renders the row, and the pick lands after a network round trip; focusing
   * straight away could find the box not mounted yet (or about to be replaced), and the cursor
   * stayed put or went elsewhere. So the wish is kept and this effect honours it after the
   * render. The tick makes sure there is a render to run it.
   */
  const wantQty = useRef<string | null>(null);
  const [, setFocusTick] = useState(0);
  const goToQty = (id: string) => {
    wantQty.current = id;
    setFocusTick((n) => n + 1);
  };
  useEffect(() => {
    const id = wantQty.current;
    if (id == null) return;
    const field = qtys.current[id];
    if (!field) return;
    wantQty.current = null;
    field.focus();
  });

  /**
   * Enter in a name box. A typed name is matched -- the highlighted or best suggestion with its
   * default unit, else the name as typed in NOS -- and the cursor goes on to the NEXT line's item
   * name, in typing mode, stepping over handwritten lines (a new line if there is none). A line
   * already matched, or an empty one, goes on down the same way.
   */
  const submitName = (index: number, typed: string) => {
    const line = shop.cart[index];
    if (!line || !typed.trim()) { stock.close(); goToNextName(index); return; }
    if (line.unit && stock.openFor !== line.itemId) { stock.close(); goToNextName(index); return; }
    clearTyped(line.itemId);
    void stock.pickBest(index, line, typed).then(() => goToNextName(index));
  };

  const goToNextName = (index: number) => {
    // The next line with nothing written on it, turned to typing -- written lines are stepped
    // over. Focused once it has re-rendered as a text box.
    const at = nextTypingLine(shop.cart, index);
    const next = at >= 0 ? shop.cart[at] : undefined;
    if (next) {
      const field = names.current[next.itemId];
      if (field) {
        field.focus();
        return;
      }
      setWriting((w) => ({ ...w, [next.itemId]: false }));
      wantName.current = next.itemId;
      return;
    }
    wantName.current = '';
    wantFlip.current = true;
  };

  /**
   * Keep one empty line at the foot, always. The shopkeeper should never have to ask for
   * somewhere to write -- on paper the next line is simply there.
   */
  useEffect(() => {
    const last = shop.cart[shop.cart.length - 1];
    // A typed name makes the line non-blank too, so typing an item brings the next one up the
    // same way a first pen stroke always has.
    const lastIsBlank = last != null && !lineHasSomething(last);
    if (!lastIsBlank) shop.addBlankLine();
  }, [shop]);

  /*
   * What the customer owed walking in. Editing a saved bill, that is what they owed before that
   * bill (theirs now already has it in), as long as it is still their bill.
   */
  const walkIn = shop.editing && shop.customer?.id === shop.editing.customerId
    ? shop.editing.previousBalance
    : shop.customer?.balance ?? 0;
  // Paid ahead: that much comes off today's lines, so "paid in full" is the rest (advanceFor).
  const advance = shop.customer && !shop.quotationMode ? advanceFor(walkIn, shop.cartTotal) : 0;
  const toPay = round2(shop.cartTotal - advance);
  // A regular customer's bill goes on their balance unless something is typed (build 105): blank is
  // nothing paid. A walk-in pays in full. Either way, how much of it was digital (build 121).
  const isRegular = shop.customer != null && !shop.quotationMode;
  /*
   * The old balance taken off this bill, or put back, by the button on its row (build 122, the shop's
   * asking). Off, the bill asks for its own lines alone; what they owe in all is worked out as ever.
   */
  const oldOut = isRegular && walkIn > 0 && shop.balanceOut;
  const showBalance = shop.printBalance && !oldOut;
  const dueWith = (out: boolean) => (isRegular ? round2((out ? 0 : walkIn) + shop.cartTotal) : toPay);
  const due = dueWith(oldOut);
  const payHeld = { paidInput: shop.paidInput, digitalInput: shop.digitalInput };
  const pay = readPay(payHeld, due, isRegular);
  const paidAmount = pay.paid;
  // Deliberately unchanged: customer.balance + cartTotal is already carried + today, so this is
  // (carried + today) - paid. Rewriting it in terms of grandTotal would count the old balance
  // twice.
  const balanceAfter = shop.customer
    ? round2(walkIn + shop.cartTotal - paidAmount)
    : 0;

  /*
   * The summary under the items (build 115): the grand total as the customer owes it -- old balance
   * in whether or not it prints -- and Paid / Remaining, which change each other while ✏️ is on.
   */
  const sumGrand = round2(shop.cartTotal + (oldOut ? 0 : Math.max(walkIn, 0)) - advance);
  const [sumEdit, setSumEdit] = useState(false);
  /** The payment box being typed in: its text as typed, and what the boxes held before it. */
  const [payText, setPayText] = useState<{ box: PayBox; text: string; bad: boolean; from: typeof payHeld } | null>(null);
  // Another bill, another customer, or this one saved and cleared (the only tab keeps its id): start again.
  const anyLine = shop.cart.some(lineHasSomething);
  useEffect(() => { setSumEdit(false); setPayText(null); }, [shop.activeDraftId, shop.customer?.id, anyLine]);
  /** Leaving a box: the figure as it stands, unless what was typed is no amount; that stays, in red, until it is put right. */
  const onPayLeft = (box: PayBox) => setPayText((p) => (p?.box === box && !p.bad ? null : p));
  // Cash, Digital and Remaining change one another (build 121): typePay has the rules. Remaining
  // typed as 0 is the rest paid in cash.
  const onPayTyped = (box: PayBox, text: string) => {
    const from = payText?.box === box ? payText.from : payHeld;
    const next = typePay(box, text, from, due, isRegular);
    setPayText({ box, text, bad: next == null && text.trim() !== '', from });
    if (next) shop.setPay(next);
  };
  const onPayFull = (box: 'cash' | 'digital') => { setPayText(null); shop.setPay(payInFull(box, due, isRegular)); };
  /** Add or Remove on the old balance's row. A bill paid in full stays paid in full without it. */
  const onOldBalance = () => {
    setPayText(null);
    if (!oldOut) shop.setPay(payWithoutOld(payHeld, due, dueWith(true)));
    shop.setBalanceOut(!oldOut);
  };
  const payShown = (box: PayBox): string => {
    if (payText?.box === box) return payText.text;
    if (box === 'left') return String(pay.left);
    const n = box === 'cash' ? pay.cash : pay.digital;
    return n === 0 ? '' : String(n);
  };

  /*
   * What the customer is actually being asked for: today's lines plus whatever they already
   * owed. cartTotal stays the lines alone -- it is what the server stores as the bill's own
   * total and what buildReceipt is handed, and buildReceipt adds the carried balance itself.
   * The same carriedBalance() decides both, so the footer and the paper cannot disagree.
   */
  const carried = carriedBalance(showBalance, shop.customer ? walkIn : 0);
  const grandTotal = round2(shop.cartTotal + carried - advance);

  useEffect(() => {
    /*
     * Always by itself (build 118: the box with its switch is gone, at the shop's asking). On when there is anything to say about a balance at all -- what they walked in owing, or
     * what they leave owing. It used to look only at what was left, so paying an old debt off in
     * full switched the balance lines back off: the slip lost the line explaining the larger
     * total and printed TOTAL 150 against Paid 600. The bill that settles an account is exactly
     * the one the customer most needs the arithmetic on.
     */
    const anyBalance = walkIn !== 0 || balanceAfter !== 0;
    shop.setPrintBalance(shop.customer != null && anyBalance);
  }, [shop, balanceAfter]);

  /** Lines that carry something. The trailing blank is scaffolding, not a purchase. */
  // A typed name counts as much as a written one now that most lines are typed: a line with a
  // description and no price yet is still a line the shopkeeper has started.
  const written = shop.cart.filter(lineHasSomething);
  /** Every started line is ticked, so the control offers to undo rather than redo. */
  const givenCount = written.filter((l) => l.given === true).length;
  const allGiven = written.length > 0 && givenCount === written.length;
  const hasSomething = written.length > 0;

  const onPrice = (index: number, key: string, text: string) => {
    setPriceText((prev) => ({ ...prev, [key]: text }));
    const line = shop.cart[index];
    if (!line) return;
    // The box holds the line total (qty x rate). On a written line typing one sets the rate from it;
    // on a typed one with its rate known it says how many come for it (build 97).
    const empty = text.trim() === '';
    const parsed = parsePrice(text);
    if (!empty && !parsed.ok) return;
    if (isTyping(line)) stock.onPriceTyped(index, line, parsed.ok && !empty ? parsed.value : null);
    else if (parsed.ok && !empty) shop.setLineTotal(index, parsed.value);
    else shop.setLineRate(index, 0);
  };

  /** "₹110 at ₹10 = 11 pc", under a line whose price has said its quantity (build 97). */
  const priceNote = (line: BillLine): string => {
    const n = stock.noteFor(line);
    if (!n) return '';
    const u = line.unit || FALLBACK_UNIT;
    // "3 x 500g", never "3 500g".
    const unit = u >= '0' && u < ':' ? '× ' + u : u;
    const said = t('bill.qtyForPrice', { total: money(n.total), rate: rateText(n.at), qty: String(n.qty), unit });
    return n.over > 0 ? said + ' · ' + t('bill.qtyOver', { over: money(n.over) }) : said;
  };

  /** The rate box of a typed line: the price box then shows quantity x rate. */
  const onRate = (index: number, key: string, text: string) => {
    setRateBox((prev) => ({ ...prev, [key]: text }));
    const line = shop.cart[index];
    if (!line) return;
    if (text.trim() === '') {
      stock.onLineRate(index, line, null);
      return;
    }
    const parsed = parsePrice(text);
    if (parsed.ok) stock.onLineRate(index, line, parsed.value);
  };

  /**
   * Who the preview should show. The attached customer if there is one; otherwise whatever has
   * been typed and is valid, because that is who the printed slip will name once Print attaches
   * them. A preview that differs from the paper is worse than no preview.
   */
  const previewCustomer = (): Bill['customer'] | undefined => {
    if (shop.customer) {
      return {
        id: shop.customer.id,
        name: shop.customer.name,
        nameKn: shop.customer.nameKn ?? '',
        phone: shop.customer.phone,
      };
    }
    const { name, nameKn, phone } = shop.customerDraft;
    if (!name.trim() && !nameKn.trim() && !phone.trim()) return undefined;
    const checked = checkCustomer(name, phone, nameKn);
    return checked.ok
      ? { id: 'pending', name: checked.name, nameKn: checked.nameKn, phone: checked.phone }
      : undefined;
  };

  /** The number the next quotation will most likely get, for its preview (bills count apart). */
  const [nextQuoteNo, setNextQuoteNo] = useState(1);
  useEffect(() => {
    if (!shop.quotationMode) return;
    let alive = true;
    api.listQuotations(1)
      .then((list) => { if (alive) setNextQuoteNo((list[0]?.no ?? 0) + 1); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, [shop.quotationMode]);

  const draft = (): Bill => ({
    // Editing: the bill's own number and date, as the paper will keep them.
    no: shop.editing ? shop.editing.no : (shop.bills[0]?.no ?? 0) + 1,
    at: shop.editing ? (editedBillDate(shop.editing.at, shop.editing.dateText).at ?? shop.editing.at) : new Date().toISOString(),
    ...(previewCustomer() ? { customer: previewCustomer() } : {}),
    // Each line on the rounding step, as the server will save it.
    // And in its group, as it will print, even if it is still waiting to move there.
    lines: roundLines(shop.linesForPaper(written), shop.settings.roundTo ?? 0),
    total: shop.cartTotal,
    paid: paidAmount,
    ...(shop.quotationMode ? {} : { digital: pay.digital }),
    balance: balanceAfter,
    // What they owed walking in. `balanceAfter` above is already this plus today's lines less
    // what is paid, so the preview and the printed slip cannot disagree on any figure.
    previousBalance: shop.customer ? walkIn : 0,
    previousBalanceAt: shop.editing && shop.customer?.id === shop.editing.customerId
      ? shop.editing.previousBalanceAt
      : shop.customerBalanceAt,
    ...(advance > 0 ? { advance } : {}),
    showBalance: showBalance && shop.customer != null,
    ...(oldOut ? { balanceOut: true } : {}),
    ...(shop.hideNames ? { hideNames: true } : {}),
    note: shop.note,
    roundTo: shop.settings.roundTo ?? 0,
    // A quotation previews as it will print: headed QUOTATION, its own next number, nothing
    // paid, no balance.
    ...(shop.quotationMode
      ? { kind: 'quotation' as const, no: shop.editingQuotation ?? nextQuoteNo, paid: 0, balance: 0, previousBalance: 0, showBalance: false }
      : {}),
  });


  /**
   * A customer typed in but never attached.
   *
   * The fields sit right above the slip, so filling them in and pressing Print is an entirely
   * reasonable thing to do -- and it used to print a receipt with no customer on it and no word
   * of explanation. If what was typed is valid, attach it; if it is not, say so rather than
   * printing something that quietly omits them.
   */
  const attachTypedCustomer = async (): Promise<{ ok: boolean; customer?: Customer }> => {
    const { name, nameKn, phone } = shop.customerDraft;
    if (shop.customer || (!name.trim() && !nameKn.trim() && !phone.trim())) return { ok: true };
    const checked = checkCustomer(name, phone, nameKn);
    if (!checked.ok) {
      setError(checked.error);
      return { ok: false };
    }
    try {
      // Returned rather than only stored: commitBill closed over the customer as it was a moment
      // ago, so a customer attached in this very click is invisible to it unless handed over.
      const saved = await shop.saveCustomer({
        name: checked.name, nameKn: checked.nameKn, phone: checked.phone,
      });
      return { ok: true, customer: saved };
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return { ok: false };
    }
  };

  /**
   * Record the bill. Everything both buttons do before they part company. See the phone's copy.
   */
  const commitCurrentBill = async (): Promise<Bill | null> => {
    setError(null);
    // Only what is really an amount: a box left half typed says so rather than saving the figure before it.
    if (!shop.quotationMode && (payText?.bad || !pay.ok)) {
      setError(t('sum.bad'));
      return null;
    }
    const attached = await attachTypedCustomer();
    if (!attached.ok) return null;
    let bill: Bill;
    try {
      bill = await shop.commitBill({
        paid: paidAmount,
        ...(shop.quotationMode ? {} : { digital: pay.digital }),
        showBalance,
        ...(oldOut ? { balanceOut: true } : {}),
        ...(attached.customer ? { customer: attached.customer } : {}),
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return null;
    }
    const saved = bill;
    // Only this bill's lines: the map is keyed by line id and shared with the bills still
    // parked, so wiping it wholesale would blank their half-typed prices too.
    setPriceText((prev) => {
      const gone = new Set(saved.lines.map((l) => l.itemId));
      const left: Record<string, string> = {};
      for (const [id, text] of Object.entries(prev)) if (!gone.has(id)) left[id] = text;
      return left;
    });
    savedAt.current = Date.now();
    setJustSaved(bill);
    return bill;
  };

  /* Saving touches no printer, so it waits on nothing but itself. */
  const [saving, setSaving] = useState(false);

  const onSave = async () => {
    if (saving) return;
    setSaving(true);
    try {
      await commitCurrentBill();
    } finally {
      setSaving(false);
    }
  };

  const onPrint = async () => {
    // The same guard as Save: a second click while the first is still saving must not save twice.
    if (saving) return;
    setSaving(true);
    let bill: Bill | null;
    try {
      bill = await commitCurrentBill();
    } finally {
      setSaving(false);
    }
    if (!bill) return;
    try {
      await printer.printBill(bill, shop.settings);
    } catch (e) {
      const reason = e instanceof Error ? e.message : String(e);
      // One banner, not two -- the phone learned this in build 31 and the browser never did.
      setJustSaved(null);
      setError(t('bill.savedNotPrinted', { no: bill.no, reason }));
    }
  };

  /*
   * The keypad's 🖨 (build 103): Print, once the item it has just put on the bill is in the cart.
   * Asked for here and done after the next render, which is the one that has that line.
   */
  const [calcPrintAsk, setCalcPrintAsk] = useState(0);
  useEffect(() => {
    if (calcPrintAsk === 0 || !hasSomething || printer.busy || saving) return;
    // The bill on screen first, Print at its foot (build 111).
    setPreview(draft());
    // Only the ask starts it; everything else is read as it stands on that render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [calcPrintAsk]);

  /*
   * Keyboard shortcuts (the list is shared/src/shortcuts.ts). One handler for the page; a box's
   * own handler (Enter, the suggestion list's arrows) runs first and wins by preventDefault.
   * F1 is the tablet's Billing/Stock switch: the web app has no stock screen, so it does nothing
   * here beyond keeping the browser's help page shut.
   */
  const isTyping = (line: BillLine) => !lineIsWriting(line, writing[line.itemId], newLines);
  const cursorAt = (): { index: number; column: LineColumn } | null => {
    const el = document.activeElement;
    if (!el) return null;
    const cols: [LineColumn, Record<string, HTMLElement | null>][] = [
      ['name', names.current], ['qty', qtys.current], ['unit', units.current],
      ['price', prices.current], ['tick', ticks.current],
    ];
    for (const [column, boxes] of cols) {
      const id = Object.keys(boxes).find((k) => boxes[k] === el);
      if (id == null) continue;
      const index = shop.cart.findIndex((l) => l.itemId === id);
      if (index >= 0) return { index, column };
    }
    return null;
  };
  /** The cursor into one column of one line; name, quantity and unit need a typed line. */
  const focusLineBox = (index: number, column: LineColumn) => {
    const line = shop.cart[index];
    if (!line) return;
    const needsTyping = column === 'name' || column === 'qty' || column === 'unit';
    if (needsTyping && !isTyping(line)) {
      setWriting((w) => ({ ...w, [line.itemId]: false }));
      if (column === 'name') { wantName.current = line.itemId; setFocusTick((n) => n + 1); }
      else if (column === 'qty') goToQty(line.itemId);
      return;
    }
    const boxes: Record<LineColumn, Record<string, HTMLElement | null>> = {
      name: names.current, qty: qtys.current, unit: units.current, price: prices.current, tick: ticks.current,
    };
    const field = boxes[column][line.itemId];
    field?.focus();
    field?.scrollIntoView({ block: 'nearest' });
  };
  const runShortcut = (action: ShortcutAction) => {
    const cart = shop.cart;
    const rowBoxes = () => cart.map((l) => {
      const row = rows.current[l.itemId];
      return { top: row?.offsetTop ?? 0, height: row?.offsetHeight ?? 0 };
    });
    // F5-F8: always the top line showing, not the cursor's line.
    const lineIndex = () => shortcutLine(rowBoxes(), sheet.current?.scrollTop ?? 0);
    switch (action) {
      case 'prevBill':
      case 'nextBill': {
        const id = adjacentBill(shop.drafts.map((d) => d.id), shop.activeDraftId, action === 'prevBill' ? -1 : 1);
        // Ctrl+PageDown on the last bill starts a new one, as "+ New bill"; no wrapping round.
        if (id === 'new') shop.newBill();
        else if (id) shop.switchBill(id);
        return;
      }
      case 'hideNames': shop.setHideNames(!shop.hideNames); return;
      case 'history': navigate('/history'); return;
      case 'customerName':
      case 'customerNameKn':
      case 'customerPhone': {
        const field = customerFieldFor(action);
        if (field) customerFocus.current?.(field);
        return;
      }
      case 'lineName': case 'lineQty': case 'lineUnit': case 'linePrice': case 'lineTick': {
        if (action === 'lineName') {
          // F4: the top typed line showing, handwritten ones stepped over; none -- a new line.
          const at = nameShortcutLine(rowBoxes(), sheet.current?.scrollTop ?? 0, (i) => lineHasInk(cart[i]!));
          if (at >= 0) focusLineBox(at, 'name');
          else goToNextName(cart.length - 1);
          return;
        }
        const index = lineIndex();
        const line = cart[index];
        if (!line) return;
        if (action === 'lineTick') { shop.setLineGiven(index, !line.given); return; }
        if (action === 'linePrice') { focusLineBox(index, 'price'); return; }
        // Quantity and unit live on a typed line; one already written on is left as it is.
        if (!isTyping(line) && lineHasInk(line)) return;
        if (action === 'lineQty') { focusLineBox(index, 'qty'); return; }
        if (!isTyping(line)) setWriting((w) => ({ ...w, [line.itemId]: false }));
        else units.current[line.itemId]?.focus();
        stock.loadUnits(line);
        setUnitMenu(line.itemId);
        return;
      }
      case 'tickAll': if (written.length > 0) shop.setAllGiven(!allGiven); return;
      case 'preview': if (hasSomething) setPreview(draft()); return;
      case 'save': if (hasSomething && !saving) void onSave(); return;
      case 'print': if (hasSomething && !saving && !printer.busy) setPreview(draft()); return;
      case 'calculator': calcBus.open(); return;
      default: return; // toggleApp: nothing to switch to on the web; bill and settings: App.tsx.
    }
  };
  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => undefined);
  keyHandler.current = (e) => {
    // A letter by its key position, so Alt+H is H on every layout (on a Mac Alt+H types a symbol).
    const key = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : e.key;
    const press = { key, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, alt: e.altKey };
    // Ctrl+H is the browser's History panel; on the bill screen it is ours, even under a dialog.
    if (shortcutFor(press) === 'hideNames') e.preventDefault();
    if (e.isComposing || preview || keysOpen) return;
    if (e.defaultPrevented && shortcutFor(press) !== 'hideNames') return;
    const move = lineMoveFor(press);
    if (move) {
      const at = cursorAt();
      if (!at) return;
      e.preventDefault();
      const cart = shop.cart;
      const typedCol = at.column === 'name' || at.column === 'qty' || at.column === 'unit';
      const next = moveInColumn(at.index, move, cart.length, (i) =>
        !typedCol || isTyping(cart[i]!) || !lineHasInk(cart[i]!));
      if (next != null) focusLineBox(next, at.column);
      return;
    }
    const action = shortcutFor(press);
    // Alt+B, Alt+S / F9 and Alt+C are the app shell's (App.tsx), on every page.
    if (!action || action === 'bill' || action === 'settings' || action === 'customers') return;
    e.preventDefault();
    runShortcut(action);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandler.current(e);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className={'bill-layout' + (calcOn ? ' calc-on' : '')}>
      {/* One tab per bill in progress. A second customer in a hurry no longer means making them
          wait or throwing the slip away -- park this one, serve them, come back. */}
      <div className="bill-tabs" role="tablist">
        {shop.drafts.map((d, i) => {
          const total = draftTotal(d, shop.settings.roundTo ?? 0);
          const label = d.customer
            ? customerName(d.customer, shop.lang) || d.customer.phone
            : d.typed.name.trim() || d.typed.nameKn.trim() || t('bill.billN', { n: i + 1 });
          const on = d.id === shop.activeDraftId;
          return (
            <span key={d.id} className={'bill-tab' + (on ? ' on' : '')}>
              <button type="button" role="tab" aria-selected={on} onClick={() => shop.switchBill(d.id)}>
                <span className="ellipsis">{(d.kind === 'quotation' ? '📝 ' + (d.editsQuotation ? '#' + d.editsQuotation + ' ' : '') : '') + label}</span>
                {total > 0 ? <span className="bill-tab-total">{money(total)}</span> : null}
              </button>
              {shop.drafts.length > 1 ? (
                <button
                  type="button"
                  className="bill-tab-close"
                  aria-label={t('bill.closeBill')}
                  onClick={() => {
                    if (isDraftEmpty(d) || window.confirm(t('bill.closeBillAsk'))) shop.closeBill(d.id);
                  }}
                >
                  ×
                </button>
              ) : null}
            </span>
          );
        })}
        {shop.drafts.length < MAX_PARKED ? (
          <button type="button" className="bill-tab-new" onClick={shop.newBill}>
            {t('bill.newBill')}
          </button>
        ) : null}
        {/* The keyboard shortcuts, listed. */}
        <button
          type="button"
          className="bill-tab-new"
          aria-label={t('keys.open')}
          title={t('keys.open')}
          onClick={() => setKeysOpen(true)}
        >
          ⌨
        </button>
        {/* Calculator billing: a keypad beside the bill, each + one item (build 102). */}
        <button type="button" className={'btn plain calc-bill-toggle' + (calcOn ? ' on' : '')} aria-pressed={calcOn} onClick={() => setCalcOn(!calcOn)}>
          🧮 {t('calc.bill')}
        </button>
        {/* On: the lines sorted by category, and kept so as items are picked. Off: back in the order they
            were written (build 118). */}
        <button type="button" className={'btn plain calc-bill-toggle' + (shop.groupOn ? ' on' : '')} aria-pressed={shop.groupOn} onClick={() => shop.setGroupOn(!shop.groupOn)}>
          🗂 {t('bill.groupOn')}
        </button>
        {/* Bills open on the shop's other devices (build 111): only when there are some. */}
        {live.others.length > 0 ? (
          <button type="button" className="btn plain calc-bill-toggle on" onClick={() => { setLiveView(null); setLiveOpen(true); }}>
            {t('live.chip', { n: live.others.length })}
          </button>
        ) : null}
        {/* How new lines start on this computer: writing or typing. Kept on the device. */}
        <span className="mode-switch" role="group" aria-label={t('bill.newLines')} title={t('bill.newLines')}>
          <button type="button" className={newLines === 'ink' ? 'on' : ''} aria-pressed={newLines === 'ink'} onClick={() => setNewLines('ink')}>{t('bill.modeWrite')}</button>
          <button type="button" className={newLines === 'text' ? 'on' : ''} aria-pressed={newLines === 'text'} onClick={() => setNewLines('text')}>{t('bill.modeType')}</button>
        </span>
        {/* Is the printer there? The computer's own printer always is; a Bluetooth or USB one shows
            green when connected, red when not, and a click connects it. */}
        {(() => {
          const direct = printer.mode === 'bluetooth' ? printer.bluetoothPrinter : printer.mode === 'serial' ? printer.serialPrinter : null;
          const ok = printer.mode === 'system' || direct != null;
          const words = printer.mode === 'system' ? t('prn.system') : direct ? t('prn.connected') + ': ' + direct : t('prn.notConnected');
          return (
            <button
              type="button"
              className="bill-tab-new printer-chip"
              title={words}
              onClick={() => {
                if (printer.mode === 'bluetooth' && !direct) void printer.connectBluetooth().catch((e) => setError(e instanceof Error ? e.message : String(e)));
                if (printer.mode === 'serial' && !direct) void printer.connectSerial().catch((e) => setError(e instanceof Error ? e.message : String(e)));
              }}
            >
              <span className="printer-dot" style={{ background: ok ? '#2e7d32' : '#c62828' }} />
              🖨 {words}
            </button>
          );
        })()}
      </div>

      {/* Pinned at the top, above the writing. Forty lines into a bill these fields used to be
          off-screen, so attaching somebody meant scrolling back and losing your place. */}
      {/* Keyed by bill: its open/typing state belongs to one bill. Unkeyed, "Change" on one tab left
            the shared bar open, and every other tab lost its chip to an empty entry row. */}
        <CustomerBar key={shop.activeDraftId} focusRef={customerFocus} />

      <div className="slip-pane">
        {error ? <p className="error" role="alert">{error}</p> : null}
        {scanNote ? <p className={scanNote.bad ? 'error' : 'notice'} role="status">{scanNote.text}</p> : null}

        {/* Offered here rather than only from History: the moment a customer asks for a copy is
            the moment they are still at the counter. */}
        {justSaved ? (
          <div className="saved-row">
            <span className="grow">
              {justSaved.kind !== 'quotation' ? t('bill.savedBill', { no: justSaved.no })
                : (justSaved.rev ?? 1) > 1 ? t('bill.savedQuoteEdit', { no: justSaved.no }) : t('bill.savedQuote', { no: justSaved.no })}
            </span>
            <button
              className="btn plain slim"
              disabled={printer.busy}
              onClick={() => {
                void printer.shareBill(justSaved, shop.settings).catch((e: unknown) => {
                  setError(t('hist.couldNotShare') + ': ' + (e instanceof Error ? e.message : String(e)));
                });
              }}
            >
              {printer.busy ? t('hist.sharing') : t('hist.share')}
            </button>
            <button
              className="saved-dismiss"
              onClick={() => setJustSaved(null)}
              aria-label={t('common.close')}
            >
              ×
            </button>
          </div>
        ) : null}
        {shop.offline ? <p className="notice">{t('bill.offline')}</p> : null}

        <div className="slip">
          <div className="slip-head">
            <span className="slip-head-no">{t('bill.no')}</span>
            {/* Select all, in the tick column's header: no row of its own under the list. */}
            {written.length > 0 ? (
              <input
                type="checkbox"
                className="slip-head-given"
                checked={allGiven}
                aria-label={allGiven ? t('bill.selectNone') : t('bill.selectAll')}
                title={allGiven ? t('bill.selectNone') : t('bill.selectAll')}
                onChange={() => shop.setAllGiven(!allGiven)}
              />
            ) : null}
            <span className="slip-head-desc">
              {/* How many are ticked, in the corner beside the tick box (the shop's asking, build 121).
                  Laid over the cell, so the row is the same with it and without it (build 122). */}
              {written.length > 0 ? (
                <span className={'tick-count' + (allGiven ? ' all' : '')} aria-label={t('bill.ticked', { n: givenCount, of: written.length })}
                  title={t('bill.ticked', { n: givenCount, of: written.length })}>
                  {givenCount} / {written.length}
                </span>
              ) : null}
              {t('bill.item')}
            </span>
            <span className="slip-head-price">{t('bill.price')}</span>
          </div>

          <div className="slip-body">
          <ScrollPad target={sheet} />
          <ol className="slip-lines" ref={sheet} style={{ paddingBottom: tail }}>
            {shop.cart.map((line, index) => {
              const blank = !lineHasSomething(line);
              // Written by default, typed when asked for -- see the mobile copy.
              const isWriting = lineIsWriting(line, writing[line.itemId], newLines);
              return (
                <li
                  className={line.hidden ? 'slip-line slip-hidden' : 'slip-line'}
                  key={line.itemId}
                  ref={(el) => { rows.current[line.itemId] = el; }}
                >
                  <span className="slip-no">{index + 1}</span>

                  {/* Handed over, as against merely listed. Before the description, where the
                      shop's own drawing put it. */}
                  <input
                    ref={(el) => { ticks.current[line.itemId] = el; }}
                    type="checkbox"
                    className="slip-given"
                    checked={line.given === true}
                    aria-label={t('bill.givenLine', { n: index + 1 })}
                    onChange={(e) => shop.setLineGiven(index, e.target.checked)}
                  />

                  <div className="slip-write" style={{ maxWidth: STRIP_H * stripAspect * STRIP_LONG + (isWriting ? 0 : TYPED_EXTRA) }}>
                    {/* Typed by default, written when asked for: handwriting is one click away
                        and a line that already holds strokes opens as writing. */}
                    {isWriting ? (
                      <>
                        <InkPad
                          ref={(handle) => { pads.current[line.itemId] = handle; }}
                          variant="line"
                          height={STRIP_H * (line.inkRows === 2 ? 2 : 1)}
                          value={line.ink ?? null}
                          onChange={(ink) => shop.setLineInk(index, ink)}
                          erasing={erasing === line.itemId}
                          label={t('bill.writeLine', { n: index + 1 })}
                          penNotice=""
                          undoLabel=""
                          clearLabel=""
                          hint=""
                          strokeCount={() => ''}
                        />
                        {/* A long item carried on to the next line, the same height as the first. */}
                        {(line.moreInk ?? []).map((extra, s) => (
                          <div key={s} className="slip-more">
                            <InkPad
                              variant="line"
                              height={STRIP_H}
                              value={extra.strokes.length ? extra : null}
                              onChange={(ink) => shop.setLineMoreInk(index, s, ink)}
                              erasing={erasing === line.itemId}
                              label={t('bill.writeLine', { n: index + 1 })}
                              penNotice=""
                              undoLabel=""
                              clearLabel=""
                              hint=""
                              strokeCount={() => ''}
                            />
                            <button
                              className="slip-remove"
                              aria-label={t('bill.removeStrip', { n: index + 1 })}
                              title={t('bill.removeStrip', { n: index + 1 })}
                              onClick={() => shop.removeLineStrip(index, s)}
                            >
                              ×
                            </button>
                          </div>
                        ))}
                      </>
                    ) : (
                      <>
                      <div className="stock-row">
                      <input
                        ref={(el) => { names.current[line.itemId] = el; }}
                        className="slip-name"
                        // Picked from stock: the name in the app's language. Typing over it lets go
                        // of the pick (setLineName); a typed line shows just what was typed.
                        value={line.stockItemId ? lineName(line, shop.lang) : line.nameKn}
                        placeholder={t('bill.typeHint')}
                        aria-label={t('bill.writeLine', { n: index + 1 })}
                        onChange={(e) => {
                          shop.setLineName(index, e.target.value);
                          stock.onNameTyped(line.itemId, e.target.value);
                        }}
                        // A line with something on it already is not moved from under the cursor either.
                        onFocus={() => { if (!blank) shop.lineBox(true); }}
                        // A beat late, so a click on a unit below lands before the list goes.
                        onBlur={() => { shop.lineBox(false); window.setTimeout(stock.close, 300); }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') stock.close();
                          // Up and Down walk the suggestions, when there are some to walk.
                          if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && stock.openFor === line.itemId) {
                            e.preventDefault();
                            stock.moveHighlight(e.key === 'ArrowDown' ? 1 : -1);
                            return;
                          }
                          if (e.key !== 'Enter') return;
                          // Or the form around the slip takes it as "print this bill".
                          e.preventDefault();
                          // A held key repeats; one press is one pick, or the repeat lands in
                          // the quantity box and walks on to the price.
                          if (e.repeat || e.nativeEvent.isComposing) return;
                          submitName(index, e.currentTarget.value);
                        }}
                      />
                      {/* Every typed line counts in a unit -- stock's, or NOS -- so its quantity
                          always shows. On a picked line, changing it asks stock for the rate again. */}
                        <>
                          <input
                            ref={(el) => { qtys.current[line.itemId] = el; }}
                            className="slip-price stock-qty"
                            inputMode="decimal"
                            aria-label={t('stock.qtyOf', { n: index + 1 })}
                            // Empty on the way in, the old figure showing faintly, so a fresh one
                            // is typed rather than deleted first. Left empty, the old one stays.
                            // Shown whenever it is not the plain 1 (build 115): 5 typed with no rate yet stays 5.
                            value={qtyText[line.itemId] ?? (line.rate > 0 || line.qty !== 1 ? String(line.qty) : '')}
                            placeholder="1"
                            onFocus={() => {
                              shop.lineBox(true);
                              setQtyText((prev) => ({ ...prev, [line.itemId]: '' }));
                              // The calculator's "Put in box" lands here until another box is focused.
                              calcBus.setTarget((text) => {
                                setQtyText((prev) => ({ ...prev, [line.itemId]: text }));
                                const qty = Number(text);
                                if (Number.isFinite(qty)) stock.onQty(index, line, qty);
                              });
                            }}
                            onKeyDown={(e) => {
                              if (e.key !== 'Enter') return;
                              e.preventDefault();
                              (rates.current[line.itemId] ?? prices.current[line.itemId])?.focus();
                            }}
                            onChange={(e) => {
                              const text = e.target.value;
                              setQtyText((prev) => ({ ...prev, [line.itemId]: text }));
                              const qty = Number(text.replace(',', '.'));
                              if (text.trim() !== '' && Number.isFinite(qty)) stock.onQty(index, line, qty);
                            }}
                            onBlur={() => {
                              shop.lineBox(false);
                              setQtyText((prev) => { const { [line.itemId]: _d, ...rest } = prev; return rest; });
                            }}
                          />
                          <span className="stock-unit-wrap">
                            <button
                              ref={(el) => { units.current[line.itemId] = el; }}
                              type="button"
                              className="stock-unit unit-big"
                              style={toneCss(stock.unitsFor(line), line.unit)}
                              aria-label={t('stock.unitOf', { n: index + 1 })}
                              aria-expanded={unitMenu === line.itemId}
                              onClick={() => {
                                if (unitMenu === line.itemId) { setUnitMenu(null); return; }
                                stock.loadUnits(line);
                                setUnitMenu(line.itemId);
                              }}
                            >
                              {unitText(line.unit) || FALLBACK_UNIT} ▾
                            </button>
                            {unitMenu === line.itemId ? (
                              <ul className="stock-list stock-unit-menu" ref={unitMenuRef}>
                                {stock.unitsFor(line).map((u, at) => {
                                  const label = (shop.lang === 'kn' && u.labelKn) || u.label || u.code;
                                  return (
                                    <li key={u.code}>
                                      <button
                                        type="button"
                                        className={'stock-unit-opt' + (at === unitHi ? ' on' : '')}
                                        style={toneCss(stock.unitsFor(line), u.code)}
                                        aria-current={u.code === line.unit}
                                        onClick={() => {
                                          clearTyped(line.itemId);
                                          stock.changeUnit(index, line, u);
                                          setUnitMenu(null);
                                        }}
                                      >
                                        {label + ' ₹' + money(u.price)}
                                      </button>
                                    </li>
                                  );
                                })}
                                {/* Always there: a count of anything, for an item stock does not know. */}
                                <li>
                                  <button
                                    type="button"
                                    className={'stock-unit-opt' + (unitHi === stock.unitsFor(line).length ? ' on' : '')}
                                    style={toneCss([], FALLBACK_UNIT)}
                                    aria-current={(line.unit || FALLBACK_UNIT) === FALLBACK_UNIT}
                                    onClick={() => {
                                      stock.chooseNos(index, line);
                                      setUnitMenu(null);
                                    }}
                                  >
                                    {FALLBACK_UNIT}
                                  </button>
                                </li>
                              </ul>
                            ) : null}
                          </span>
                          {/* The rate: quantity x rate is the price box's total. Typing a total
                              there instead still works, and sets this from it. */}
                          <input
                            ref={(el) => { rates.current[line.itemId] = el; }}
                            className="slip-price stock-qty stock-rate"
                            inputMode="decimal"
                            aria-label={t('bill.rateOfLine', { n: index + 1 })}
                            title={t('bill.rate')}
                            placeholder={t('bill.rate')}
                            value={rateBox[line.itemId] ?? (line.rate > 0 ? rateText(line.rate) : '')}
                            onChange={(e) => onRate(index, line.itemId, e.target.value)}
                            onFocus={() => { shop.lineBox(true); calcBus.setTarget((text) => onRate(index, line.itemId, text)); }}
                            onKeyDown={(e) => {
                              if (e.key !== 'Enter') return;
                              e.preventDefault();
                              // The price is qty x rate already: on to the next line, typing, at its item box.
                              if (e.repeat) return;
                              goToNextName(index);
                            }}
                            onBlur={() => {
                              shop.lineBox(false);
                              setRateBox((prev) => { const { [line.itemId]: _d, ...rest } = prev; return rest; });
                            }}
                          />
                        </>
                      </div>
                      {stock.openFor === line.itemId ? (
                        <ul className="stock-list" aria-label={t('stock.matches')}>
                          {stock.items.map((item, at) => (
                            <Fragment key={item.id}>
                            <li
                              className={'stock-item' + (at === stock.highlight ? ' on' : '')}
                              ref={at === stock.highlight ? (el) => { el?.scrollIntoView({ block: 'nearest' }); } : undefined}
                            >
                              {/* The item itself: a tap puts it on in stock's selling unit. */}
                              <button
                                type="button"
                                className="stock-name"
                                aria-label={t('stock.pickItem', { name: lineName(item, shop.lang) })}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                  clearTyped(line.itemId);
                                  stock.pickItem(index, line, item);
                                }}
                              >
                                {item.nameKn && item.nameEn && item.nameKn !== item.nameEn
                                  ? lineName(item, shop.lang) + ' · ' + lineName(item, shop.lang === 'kn' ? 'en' : 'kn')
                                  : item.nameKn || item.nameEn}
                                {matchedLabel(item, shop.lang) ? ' · ' + matchedLabel(item, shop.lang) : ''}
                              </button>
                              <span className="stock-chips">
                                {item.units.map((u) => {
                                  const label = (shop.lang === 'kn' && u.labelKn) || u.label || u.code;
                                  return (
                                    <button
                                      key={u.code}
                                      type="button"
                                      className="pay-all stock-chip"
                                      style={toneCss(item.units, u.code, item.sellUnit)}
                                      aria-label={t('stock.pick', {
                                        name: lineName(item, shop.lang), unit: label, price: money(u.price),
                                      })}
                                      // Before the name box loses focus, so the list is still there.
                                      onMouseDown={(e) => e.preventDefault()}
                                      onClick={() => {
                                        clearTyped(line.itemId);
                                        stock.pick(index, line, item, u);
                                      }}
                                    >
                                      {label + ' ₹' + money(u.price)}
                                    </button>
                                  );
                                })}
                              </span>
                            </li>
                            </Fragment>
                          ))}
                        </ul>
                      ) : null}
                      {stock.noteFor(line) ? <span className="price-note">{priceNote(line)}</span> : null}
                      {/* What the line's quantity costs the shop: 10 kg of rava at 40.40 is 404 (build 102). */}
                      {stock.costFor(line) != null ? <span className="cost-note">{t('bill.cost', { cost: money(round2(stock.costFor(line)! * (line.qty > 0 ? line.qty : 1))) })}</span> : null}
                      {stock.warnFor(line) ? (
                        <span className="stock-warn">
                          {stock.warnFor(line) === 'below' ? t('stock.warnBelow') : t('stock.warnAbove')}
                        </span>
                      ) : null}
                      </>
                    )}
                  </div>

                  {/* Names the column in the stacked layout, where the price box has dropped
                      below the writing strip and the header above cannot point at it. */}
                  {/* The eraser, right beside the writing it rubs out. */}
                  <button
                    className={'slip-erase' + (erasing === line.itemId ? ' on' : '')}
                    aria-label={t('bill.eraseLine', { n: index + 1 })}
                    aria-pressed={erasing === line.itemId}
                    title={t('bill.eraseLine', { n: index + 1 })}
                    disabled={!isWriting || (!lineHasInk(line) && erasing !== line.itemId)}
                    onClick={() => setErasing((e) => (e === line.itemId ? null : line.itemId))}
                  >
                    🧽
                  </button>
                  {/* A new line to write on for this same item, under the one there. Up to two. */}
                  <button
                    className="slip-rows"
                    disabled={!isWriting || (line.moreInk ?? []).length >= 2}
                    aria-label={t('bill.addStrip', { n: index + 1 })}
                    title={t('bill.addStrip', { n: index + 1 })}
                    onClick={() => shop.addLineStrip(index)}
                  >
                    ↵
                  </button>

                  <span className="slip-price-tag" aria-hidden="true">{t('bill.price')}</span>
                  <div className="slip-price-cell">
                  <input
                    ref={(el) => { prices.current[line.itemId] = el; }}
                    className={'slip-price' + (lineHasSomething(line) && !(line.rate > 0) && !(priceText[line.itemId] ?? '').trim() ? ' price-missing' : '')}
                    inputMode="decimal"
                    aria-label={t('bill.priceOfLine', { n: index + 1 })}
                    placeholder={t('bill.price')}
                    value={priceText[line.itemId] ?? (line.rate > 0 ? money(roundedLineAmount(line.qty, line.rate, shop.settings.roundTo ?? 0)) : '')}
                    onChange={(e) => onPrice(index, line.itemId, e.target.value)}
                    onFocus={() => { shop.lineBox(true); calcBus.setTarget((text) => onPrice(index, line.itemId, text)); }}
                    onBlur={() => {
                      shop.lineBox(false);
                      wantFlip.current = true;
                      // Show the total worked out from the rate again once the box is left.
                      setPriceText((prev) => { const { [line.itemId]: _d, ...rest } = prev; return rest; });
                    }}
                  />
                  {/* The box is the line total; the rate it comes from sits small underneath. */}
                  {isWriting && line.rate > 0 && line.qty !== 1 ? (
                    <span className="line-amount">{t('bill.each', { rate: rateText(line.rate) })}</span>
                  ) : null}
                  </div>
                  {/* Two kilos at 44 is typed as 44*2 and priced at 88. The counter PC has a
                      real keyboard, so the operators need no keys of their own here -- only the
                      answer, shown before it is committed so a wrong sum is caught on the screen
                      rather than on the paper. */}
                  {looksLikeSum(priceText[line.itemId] ?? '')
                    && evaluateAmount(priceText[line.itemId] ?? '') != null ? (
                    <span className="calc-result">
                      = {money(evaluateAmount(priceText[line.itemId] ?? '') as number)}
                    </span>
                  ) : null}

                  {/* Swaps this one line between writing and typing. */}
                  <button
                    className="slip-undo"
                    aria-label={isWriting ? t('bill.typeLine', { n: index + 1 })
                      : t('bill.handwriteLine', { n: index + 1 })}
                    title={isWriting ? t('bill.typeLine', { n: index + 1 })
                      : t('bill.handwriteLine', { n: index + 1 })}
                    onClick={() => setWriting((w) => ({ ...w, [line.itemId]: !isWriting }))}
                  >
                    {isWriting ? '⌨' : '✎'}
                  </button>

                  <button
                    className="slip-remove"
                    aria-label={t('bill.clearLine', { n: index + 1 })}
                    disabled={blank}
                    onClick={() => shop.removeLine(index)}
                  >
                    &times;
                  </button>
                </li>
              );
            })}
            {!shop.quotationMode && shop.cart.some(lineHasSomething) ? (
              /* The payment details as rows of the list itself (build 117), figures under PRICE;
                 after the blank line, so the line being written never moves. A walk-in bill is paid
                 in full, so only how it was paid is asked (build 121). */
              <li className="slip-sum" aria-label={t('sum.grand')}>
                {isRegular ? (
                  <div className="sum-line"><span className="sum-name">{t('sum.today')}</span><strong className="sum-fig">{money(shop.cartTotal)}</strong></div>
                ) : null}
                {isRegular && walkIn > 0 ? (
                  <div className={'sum-line' + (oldOut ? ' out' : '')}>
                    <span className="sum-name sum-old">
                      <span className="sum-old-text">{t('sum.old') + (shop.customerBalanceAt ? ' · ' + dateStamp(shop.customerBalanceAt) : '')}</span>
                      {/* In this bill or out of it (build 122). Out, the old balance keeps its date. */}
                      <button type="button" className="btn plain sum-full" onClick={onOldBalance}
                        aria-label={oldOut ? t('sum.putOldSay') : t('sum.takeOldSay')} title={oldOut ? t('sum.putOldSay') : t('sum.takeOldSay')}>
                        {oldOut ? t('sum.putOld') : t('sum.takeOld')}
                      </button>
                    </span>
                    <strong className="sum-fig">{money(walkIn)}</strong>
                  </div>
                ) : null}
                {advance > 0 ? (
                  <div className="sum-line"><span className="sum-name">{t('sum.advance')}</span><strong className="sum-fig">-{money(advance)}</strong></div>
                ) : null}
                <div className="sum-line strong"><span className="sum-name">{t('sum.grand')}</span><strong className="sum-fig sum-grand">{money(sumGrand)}</strong></div>
                {([['cash', t('sum.cash')], ['digital', t('sum.digital')]] as const).map(([box, name]) => (
                  <div className="sum-line" key={box}>
                    <span className="sum-name">
                      {name}
                      {/* Cash is counted out in notes, so it can be typed as one: 100+50+20. */}
                      {payText?.box === box && looksLikeSum(payText.text) && evaluateAmount(payText.text) != null ? (
                        <span className="calc-result">= {money(evaluateAmount(payText.text) as number)}</span>
                      ) : null}
                      {sumEdit ? (
                        <button type="button" className="btn plain sum-full" onClick={() => onPayFull(box)}
                          aria-label={name + ': ' + t('sum.full')}>
                          {t('sum.full')}
                        </button>
                      ) : null}
                    </span>
                    {sumEdit ? (
                      <input className={'input sum-input sum-fig' + (payText?.box === box && payText.bad ? ' bad' : '')} inputMode="decimal"
                        aria-label={name} value={payShown(box)} placeholder="0"
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => onPayTyped(box, e.target.value)} onBlur={() => onPayLeft(box)} />
                    ) : <strong className="sum-fig">{money(box === 'cash' ? pay.cash : pay.digital)}</strong>}
                    {box === 'cash' ? (
                      <button type="button" className={'btn plain sum-edit' + (sumEdit ? ' on' : '')} aria-pressed={sumEdit}
                        aria-label={sumEdit ? t('sum.done') : t('sum.edit')} title={sumEdit ? t('sum.done') : t('sum.edit')}
                        onClick={() => { setSumEdit(!sumEdit); setPayText(null); }}>
                        {sumEdit ? '✓' : '✏️'}
                      </button>
                    ) : null}
                  </div>
                ))}
                {isRegular ? (
                  <div className="sum-line strong">
                    {/* The old balance left out: what is left of this bill alone. */}
                    <span className="sum-name">{oldOut ? t('sum.billLeft') : t('sum.left')}</span>
                    {sumEdit ? (
                      <input className={'input sum-input sum-fig' + (payText?.box === 'left' && payText.bad ? ' bad' : '')} inputMode="decimal" aria-label={oldOut ? t('sum.billLeft') : t('sum.left')}
                        value={payShown('left')}
                        title={payText?.box === 'left' && payText.bad ? t('sum.tooMuch') : undefined}
                        onFocus={(e) => e.target.select()}
                        onChange={(e) => onPayTyped('left', e.target.value)} onBlur={() => onPayLeft('left')} />
                    ) : <strong className="sum-fig sum-left">{money(oldOut ? pay.left : balanceAfter)}</strong>}
                  </div>
                ) : null}
              </li>
            ) : null}
          </ol>
          <ScrollPad target={sheet} />
          </div>
        </div>
      </div>

      {calcOn ? <CalcPad
        key={calcPadKey}
        terms={calcDone.map(calcTermOf)} total={shop.cartTotal} onAdd={calcAdd} onUndo={calcUndo} onClearAll={calcClearAll}
        onType={calcType} onLeave={calcLeave}
        onPrint={() => setCalcPrintAsk((n) => n + 1)} printing={printer.busy || saving} t={t}
      /> : null}

      <div className="cart">
        <div className="cart-head">
          <span className="cart-title">
            {t('bill.currentBill')}
            {written.length > 0 ? <span className="cart-count">{written.length}</span> : null}
          </span>
          {hasSomething ? (
            <button className="btn plain slim" onClick={shop.clearCart}>{t('bill.clear')}</button>
          ) : null}
        </div>

        {/* Without this line a TOTAL larger than the lines above has nothing explaining it. */}
        {carried > 0 ? (
          <div className="carried-row">
            <span className="muted small">
              {t('bill.oldBalance')}
              {shop.customerBalanceAt ? '  ' + dateStamp(shop.customerBalanceAt) : ''}
            </span>
            <strong>{money(carried)}</strong>
          </div>
        ) : null}
        {/* Paid ahead: it comes off, so TOTAL is what is left to pay. */}
        {advance > 0 ? (
          <div className="carried-row">
            <span className="muted small">{t('bill.advance')}</span>
            <strong>-{money(advance)}</strong>
          </div>
        ) : null}

        {/* What rounding moved the lines by, so the TOTAL under it still adds up. */}
        {shop.cartRoundOff !== 0 ? (
          <div className="carried-row">
            <span className="muted small">{t('bill.roundOff')}</span>
            <strong>{(shop.cartRoundOff > 0 ? '+' : '') + money(shop.cartRoundOff)}</strong>
          </div>
        ) : null}

        <div className="total-row">
          <span className="label">{t('bill.total')}</span>
          {/* Keyed on the amount so React replaces the node whenever the number moves, which is
              what restarts the CSS pop. Cheaper than a counter animation and it never lands on a
              value that was not real. */}
          <span className="value" key={grandTotal}>{money(grandTotal)}</span>
        </div>

        {shop.quotationMode ? (
          <p className="notice small" style={{ margin: '10px 0 0' }}>
            {shop.editingQuotation != null ? t('bill.editingQuote', { no: shop.editingQuotation }) : t('bill.quotationOn')}
          </p>
        ) : null}
        {shop.editing ? (
          <div className="notice small" style={{ margin: '10px 0 0' }}>
            {t('bill.editing', { no: shop.editing.no })}
            {/* The bill's date, for one written on the wrong day or entered late. */}
            <label className="row" style={{ marginTop: 8, gap: 8, alignItems: 'center' }}>
              <span style={{ fontWeight: 700 }}>{t('bill.editDate')}</span>
              {/* The browser's own calendar and clock (build 105). */}
              <input
                className="input"
                type="datetime-local"
                style={{ maxWidth: 240 }}
                value={localInput(new Date(parseDayInput(shop.editing.dateText ?? '', shop.editing.at) ?? shop.editing.at)).replace(' ', 'T')}
                max={localInput(new Date(Date.now() + 5 * 60_000)).replace(' ', 'T')}
                title={dayInput(new Date(shop.editing.at))}
                onChange={(e) => shop.setEditDate(e.target.value)}
              />
            </label>
            {!editedBillDate(shop.editing.at, shop.editing.dateText).ok ? (
              <span className="error small" style={{ display: 'block', marginTop: 4 }}>{t('bill.editDateBad')}</span>
            ) : null}
          </div>
        ) : null}
        {shop.fromQuotation != null && !shop.quotationMode ? (
          <p className="notice small" style={{ margin: '10px 0 0' }}>{t('bill.fromQuotation', { no: shop.fromQuotation })}</p>
        ) : null}
        {/* The bill's own note, for a walk-in too: a cash sale is exactly the one
            that needs "to be collected Friday" written on it. */}
        <label className="field" style={{ marginTop: 10, marginBottom: 0 }}>
          <span className="pay-label">{t('bill.note')}</span>
          <input
            className="input"
            value={shop.note}
            maxLength={200}
            onChange={(e) => shop.setNote(e.target.value)}
            placeholder={t('bill.notePlaceholder')}
          />
        </label>
        {/* Only the customer's copy loses the names; this screen keeps showing them. */}
        {/* 👁️ in the buttons below hides them (build 115). */}
        {shop.hideNames ? <p className="muted small" style={{ margin: '4px 0 0' }}>{t('bill.namesHidden')}</p> : null}

        <div className="cart-actions">
          {/* Build 115: no Preview button -- Print shows the bill first. Its room holds 📄 quotation
              and 👁️ item descriptions on the paper. */}
          {shop.quoteOnly ? null : (
            <button
              type="button"
              className={'btn plain icon-toggle' + (shop.quotationMode ? ' on' : '')}
              aria-pressed={shop.quotationMode}
              aria-label={t('bill.quotation')}
              title={t('bill.quotation')}
              onClick={() => shop.setQuotationMode(!shop.quotationMode)}
            >
              📄
            </button>
          )}
          <button
            type="button"
            className={'btn plain icon-toggle' + (shop.hideNames ? ' on struck' : '')}
            aria-pressed={shop.hideNames}
            aria-label={t('bill.hideNames')}
            title={t('bill.hideNames')}
            onClick={() => shop.setHideNames(!shop.hideNames)}
          >
            👁️
          </button>
          {/* The bill written down without going to paper. */}
          <button className="btn plain" disabled={!hasSomething || saving} onClick={onSave}>
            📂 {t('common.save')}
          </button>
          {/* Print shows the bill first; Print bill at the foot of it sends it (build 111). */}
          <button
            className={printer.busy ? 'btn busy' : 'btn'}
            disabled={!hasSomething || printer.busy || saving}
            onClick={() => setPreview(draft())}
          >
            🖨️ {printer.busy ? t('bill.printing') : t('bill.print')}
          </button>
        </div>
      </div>

      {preview ? (
        <Dialog
          title={t('bill.receiptPreview')}
          onClose={() => setPreview(null)}
          footer={
            <>
              <button className="btn plain" onClick={() => setPreview(null)}>
                {t('common.close')}
              </button>
              {/* Enter prints: the button has the focus as the preview opens. */}
              <button
                className="btn"
                autoFocus
                disabled={!hasSomething || printer.busy || saving}
                onClick={() => { setPreview(null); void onPrint(); }}
              >
                🖨️ {printer.busy ? t('bill.printing') : t('bill.printBill')}
              </button>
            </>
          }
        >
          <ReceiptView doc={buildReceipt(preview, shop.settings, shop.receiptLabels)} />
          <p className="muted small center" style={{ marginBottom: 0 }}>
            {t('bill.provisional')}
          </p>
        </Dialog>
      ) : null}

      {liveOpen ? (
        <Dialog
          title={t('live.title')}
          onClose={() => { setLiveOpen(false); setLiveView(null); }}
          footer={liveView ? (
            <>
              <button className="btn plain" onClick={() => setLiveView(null)}>{t('live.back')}</button>
              <button className="btn" onClick={() => void takeLive(liveView)}>{t('live.take')}</button>
            </>
          ) : (
            <button className="btn plain" style={{ gridColumn: '1 / -1' }} onClick={() => setLiveOpen(false)}>{t('common.close')}</button>
          )}
        >
          {liveView ? (
            <>
              <p className="muted small" style={{ marginTop: 0 }}>{liveView.deviceName + ' · ' + liveWho(liveView) + ' · ' + liveAgo(liveView)}</p>
              <ReceiptView doc={buildReceipt(liveDraftBill(liveView, (shop.bills[0]?.no ?? 0) + 1), shop.settings, shop.receiptLabels)} />
            </>
          ) : (
            <>
              <p className="muted small" style={{ marginTop: 0 }}>{t('live.hint')}</p>
              {live.others.length === 0 ? <p className="muted">{t('live.none')}</p> : null}
              <div className="list">
                {live.others.map((e) => (
                  <div key={e.draftId} className="list-row live-row">
                    <span className="grow">
                      <span style={{ display: 'block', fontWeight: 700 }}>{e.deviceName + ' · ' + liveWho(e)}</span>
                      <span className="muted small">{t('live.items', { n: e.draft.lines.length }) + ' · ' + money(e.total) + ' · ' + liveAgo(e)}</span>
                    </span>
                    <button className="btn plain slim" onClick={() => setLiveView(e)}>{t('live.view')}</button>
                    <button className="btn slim" onClick={() => void takeLive(e)}>{t('live.take')}</button>
                  </div>
                ))}
              </div>
            </>
          )}
        </Dialog>
      ) : null}

      {keysOpen ? (
        <Dialog
          title={t('keys.title')}
          onClose={() => setKeysOpen(false)}
          footer={
            <button className="btn plain" style={{ gridColumn: '1 / -1' }} onClick={() => setKeysOpen(false)}>
              {t('common.close')}
            </button>
          }
        >
          {/* F1 swaps to Stock on the tablet; the web app has no stock screen to swap to. */}
          {SHORTCUTS.filter((k) => k.action !== 'toggleApp').map((k) => (
            <p key={k.chord} className="small" style={{ margin: '4px 0' }}>
              <strong>{k.chord}</strong> {'  '}{t(k.labelKey)}
            </p>
          ))}
          <p className="small" style={{ margin: '4px 0' }}>
            <strong>↑ ↓</strong> {'  '}{t('keys.arrows')}
          </p>
          <p className="muted small" style={{ marginBottom: 0 }}>{t('keys.lineNote')}</p>
        </Dialog>
      ) : null}
    </div>
  );
}
