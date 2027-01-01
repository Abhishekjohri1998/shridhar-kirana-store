import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View, useWindowDimensions,
} from 'react-native';
import {
  FALLBACK_UNIT, unitText, lineHasSomething, nextTypingLine, roundedLineAmount, roundLines, lineName,
  MAX_PARKED, buildReceipt, carriedBalance, advanceFor, dayInput, editedBillDate, lineIsWriting, readLineMode, LINE_MODE_KEY, type LineMode, checkCustomer, customerName, dateStamp, draftTotal, keepInView, customerIdFromScan, unitTone, liveDraftBill, type LiveDraftEntry,
  isDraftEmpty, money, pageFlip, parsePrice, round2, readPay, typePay, payInFull, payWithoutOld, type PayBox, slipTailPadding,
  type Bill, type Customer, inkStripAspect, INK_MARK_W, INK_ROW_HEIGHT, paperProfile, lineHasInk,
  SHORTCUTS, adjacentBill, customerFieldFor, moveInColumn, shortcutFor, shortcutLine, nameShortcutLine,
  type BillLine, type LineColumn, type ShortcutAction,
  rateText, unitMenuStart, unitMenuStep, matchedLabel, calcBus, scanInBox,
  calcTerm, calcTermText, calcTyping, nextLineId,
} from '@shridhar/shared';
import { CalcPad } from '../components/CalcPad';
import { CustomerBar, type CustomerFocus } from '../components/CustomerBar';
import { Dialog } from '../components/Dialog';
import { ScrollPad } from '../components/ScrollPad';
import { InkPad } from '../components/InkPad';
import { ReceiptView } from '../components/ReceiptView';
import { Button, ErrorText } from '../components/ui';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { usePrint } from '../lib/usePrint';
import { useShop } from '../lib/useShop';
import { useStockSuggest } from '../lib/useStockSuggest';
import { onHardwareKey, onHardwareScan, onHardwareShortcut, setBillStrips, setBillWriting, setSuggestOpen, setTakeEnter, setUnitMenuOpen } from '../lib/native';
import { api } from '../lib/api';
import { DateTimeField } from '../components/DateTimeField';
import { CameraScan } from '../components/CameraScan';
import { useLiveDrafts } from '../lib/useLiveDrafts';
import { C, R, TYPE, shadow } from '../theme';

/**
 * The slip.
 *
 * The shop's paper receipt, on glass. Each line is written by hand -- the quantity and the item,
 * in Kannada, the way the shopkeeper already writes them -- and the price is typed beside it in
 * digits, because a total can only be added up from numbers the machine can read.
 *
 * There is no product catalogue and no search. The shop does not keep one.
 */
export function BillScreen() {
  const shop = useShop();
  const printer = usePrint();
  const t = shop.t;
  /** The printer chip's words: connected, checking, Bluetooth off, none chosen, or not connected. */
  const printerWords = printer.printerState === 'connected' ? t('prn.connected')
    : printer.printerState === 'ready' ? t('prn.ready')
    : printer.printerState === 'checking' ? t('prn.checking')
    : printer.printerState === 'off' ? t('prn.btOff')
    : printer.printerState === 'none' ? t('prn.none')
    : t('prn.notConnected');
  /**
   * The totals stay at the foot at every width.
   *
   * They were put beside the slip on wide screens, which cost the writing a third of its length
   * and bought a column that holds one number and two buttons. Length is what a line of Kannada
   * needs; the total is read once at the end.
   */
  const { width, height } = useWindowDimensions();
  const roomy = width >= 820;
  /**
   * A phone in portrait cannot spare the width for a single row.
   *
   * The number, price box and two icons are all fixed, and on a 360-point screen they and their
   * gaps take 214 of the 316 available -- leaving about a hundred points to write a Kannada item
   * name in. Below 600 the row becomes two: writing across the full width, and the price and
   * buttons underneath.
   */
  const compact = width < 600;
  const [error, setError] = useState<string | null>(null);
  /** The bill just saved, so a copy can go to the customer while they are still standing here. */
  /*
   * The line being worked on, and while there is one the slip shows only that line.
   *
   * The keyboard takes half the glass, and on the shop's own tablet that left the bill with
   * nowhere to be: first the rows were squeezed to nothing, then an attempt to argue with the
   * window made it worse. The shopkeeper's own answer was the simple one -- while a price or an
   * item is being entered, the only line that matters is that one. So the rest step aside, the
   * foot gives up the pay and note boxes, and what is left is the line being written, large and
   * alone, well clear of the keyboard.
   *
   * Everything comes back the moment the field is left.
   */
  const [focusedId, setFocusedId] = useState<string | null>(null);
  /*
   * Writing the items, or finishing the bill.
   *
   * The screen used to guess from which text field had focus, and the guess stuck: save while
   * a price box had focus, or close the keyboard with Android's back button, and it stayed
   * convinced someone was typing -- hiding the payment box with the customer attached and the
   * keyboard down. And handwriting never focuses a field at all, so while the shopkeeper wrote,
   * Save and Print sat live seventy pixels under their palm, and a resting hand printed bills.
   *
   * So it is said out loud. The items view has the list and a total, and nothing that commits
   * anything. The details view -- payment, note, Save, Print -- is reached by its own button,
   * never by a stray touch, and touching the bill to write goes straight back.
   */
  const [view, setView] = useState<'items' | 'details'>('items');
  /*
   * Moving from one field to the next blurs before it focuses, and letting that blur through
   * would flash the whole bill back for a frame between every line. So a blur only counts if
   * nothing else has taken focus by the next tick.
   */
  const blurring = useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusRow = useCallback((itemId: string) => {
    if (blurring.current) clearTimeout(blurring.current);
    setFocusedId(itemId);
  }, []);
  const blurRow = useCallback(() => {
    if (blurring.current) clearTimeout(blurring.current);
    blurring.current = setTimeout(() => setFocusedId(null), 80);
  }, []);
  useEffect(() => () => { if (blurring.current) clearTimeout(blurring.current); }, []);

  const [justSaved, setJustSaved] = useState<Bill | null>(null);
  /*
   * The green "saved" note goes by itself; the red one does not.
   *
   * Neither used to. A bill that saved but failed to print left two banners stacked on the
   * screen, about 150px of the item list, and nothing cleared either until the next print was
   * attempted. A confirmation has done its job in a few seconds; a failure is telling the
   * shopkeeper the paper never came out, so that one waits to be tapped away.
   */
  const savedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** When a save last showed its note: the tab it closes is not the shopkeeper moving on. */
  const savedAt = useRef(0);
  const showSaved = useCallback((bill: Bill | null) => {
    if (savedTimer.current) clearTimeout(savedTimer.current);
    if (bill) savedAt.current = Date.now();
    setJustSaved(bill);
    if (bill) savedTimer.current = setTimeout(() => setJustSaved(null), 4000);
  }, []);
  useEffect(() => () => { if (savedTimer.current) clearTimeout(savedTimer.current); }, []);
  /** Which parked bill is being thrown away, once it has something on it worth asking about. */
  const [closing, setClosing] = useState<string | null>(null);
  // Cleared when the shopkeeper moves to another bill: "Bill #14 saved" offering to share a
  // different bill's slip is worse than not offering at all. Not when the save itself closed the
  // tab (build 98): saved from a second tab, the note -- Share, WhatsApp -- went before it was seen.
  useEffect(() => {
    setView('items');
    if (Date.now() - savedAt.current < 2000) return;
    showSaved(null);
  }, [shop.activeDraftId, showSaved]);
  const [preview, setPreview] = useState<Bill | null>(null);
  /** Price text per line, so half-typed values like "12." survive keystrokes. */
  const [priceText, setPriceText] = useState<Record<string, string>>({});
  /** The rate of a typed line, while its box is being typed in. */
  const [rateBox, setRateBox] = useState<Record<string, string>>({});
  /** The same for the quantity of a typed line: '' while the box is entered, until typed in. */
  const [qtyText, setQtyText] = useState<Record<string, string>>({});
  /** Stock's suggestions and re-quoting, which hide themselves when the link is off. */
  const stock = useStockSuggest();
  /** The line whose unit list is open under it, if any. */
  const [unitMenu, setUnitMenu] = useState<string | null>(null);
  // Nothing on the bill moves to its group while a unit is being chosen, either.
  const { lineBox } = shop;
  useEffect(() => { lineBox(unitMenu != null); }, [unitMenu, lineBox]);
  /** A pick or a unit change sets the line's own price and quantity, so half-typed text goes. */
  const clearTyped = (key: string) => {
    setPriceText((prev) => { const { [key]: _d, ...rest } = prev; return rest; });
    setQtyText((prev) => { const { [key]: _d, ...rest } = prev; return rest; });
    setRateBox((prev) => { const { [key]: _d, ...rest } = prev; return rest; });
  };

  /*
   * The counter's barcode scanner (build 87). The native side reads the scanner's burst while this
   * screen shows and sends the code (hwScan); stock knows every code, billing only asks. A scan
   * goes on the open bill: one more of a product already on it, else the blank line at the foot.
   */
  /** What the last scan did; an item scanned names its line and quantity, for the camera's box (build 111). */
  const [scanNote, setScanNote] = useState<{ text: string; bad?: boolean; key?: string; qty?: number } | null>(null);
  /** The camera as a scanner (build 105), open over the Bill screen. */
  const [camOpen, setCamOpen] = useState(false);
  useEffect(() => {
    if (!scanNote) return undefined;
    // In the camera an item's note stays, with its quantity box, until the next scan.
    if (camOpen && scanNote.key) return undefined;
    const timer = setTimeout(() => setScanNote(null), scanNote.bad ? 6000 : 3000);
    return () => clearTimeout(timer);
  }, [scanNote, camOpen]);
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
  /** The line the camera last put an item on (build 115), for its unit chips. */
  const camLine = scanNote?.key ? shop.cart.find((l) => l.itemId === scanNote.key) : undefined;
  /** A unit chosen in the camera: as if chosen from the line's own unit menu. */
  const camUnit = (key: string, code: string) => {
    const index = shop.cart.findIndex((l) => l.itemId === key);
    const line = index >= 0 ? shop.cart[index] : undefined;
    const u = line ? stock.unitsFor(line).find((x) => x.code === code) : undefined;
    if (!line || !u) return;
    clearTyped(key);
    stock.changeUnit(index, line, u);
  };
  /** The camera's quantity box (build 111): the scanned line takes it as if typed in its own box. */
  const camQty = (key: string, qty: number) => {
    if (!(qty > 0)) return;
    const index = shop.cart.findIndex((l) => l.itemId === key);
    const line = index >= 0 ? shop.cart[index] : undefined;
    if (!line) return;
    stock.onQty(index, line, qty);
    clearTyped(key);
    setScanNote((n) => (n && n.key === key ? { ...n, qty } : n));
  };
  const onScan = useRef<(code: string) => void>(() => undefined);
  onScan.current = (code: string) => {
    void (async () => {
      // A customer's QR card (build 105): them on this bill, not an item; the camera has done its job.
      const who = customerIdFromScan(code);
      if (who) {
        try {
          const got = await api.getCustomer(who);
          shop.setCustomer(got.customer);
          setScanNote({ text: t('bill.scanCustomer', { name: customerName(got.customer, shop.lang) || got.customer.phone }) });
          setCamOpen(false);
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
      setView('items');
      const done = await stock.addScanned(item);
      if (!done) {
        setScanNote({ text: t('bill.scanNoRoom'), bad: true });
        return;
      }
      clearTyped(done.key);
      const unit = item.units.find((u) => u.code === (item.matchedUnit ?? item.sellUnit)) ?? item.units[0];
      setScanNote({
        text: done.more
          ? t('bill.scanMore', { name, qty: String(done.qty) })
          : t('bill.scanAdded', { name, rate: unit ? '₹' + money(unit.price) : '' }),
        key: done.key,
        qty: done.qty,
      });
    })();
  };
  useEffect(() => onHardwareScan((code) => onScan.current(code)), []);
  /**
   * The unit chip Left and Right are on while the list is open (build 67): it starts on the
   * line's current unit; Enter picks it as a tap would, Escape closes. Native code keeps those
   * four keys for the list while it is open (setUnitMenuOpen).
   */
  const [unitHi, setUnitHi] = useState(-1);
  /** The open list's chips in the order shown -- stock's units, then NOS. */
  const unitCodes = (line: BillLine) => [...stock.unitsFor(line).map((u) => u.code), FALLBACK_UNIT];
  const unitMenuAt = unitMenu ? shop.cart.findIndex((l) => l.itemId === unitMenu) : -1;
  const unitMenuLine = unitMenuAt >= 0 ? shop.cart[unitMenuAt] : undefined;
  // Stock's units can arrive after the list opens (loadUnits): start again on the current unit.
  const unitMenuKey = unitMenuLine ? unitMenuLine.itemId + '|' + unitCodes(unitMenuLine).join(',') : '';
  useEffect(() => {
    if (!unitMenuLine) { setUnitHi(-1); return; }
    setUnitHi(unitMenuStart(unitCodes(unitMenuLine), unitMenuLine.unit || FALLBACK_UNIT));
  }, [unitMenuKey]);
  useEffect(() => { setUnitMenuOpen(unitMenu != null); }, [unitMenu]);
  useEffect(() => () => setUnitMenuOpen(false), []);
  /** A chip of the open list, by its place: the same as a tap on it. */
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
  /** Read by the hardware-key listener, which is set up once. */
  const unitKeys = useRef<(key: 'left' | 'right' | 'enter' | 'escape') => void>(() => undefined);
  const unitOpen = useRef(false);
  unitOpen.current = unitMenu != null;
  unitKeys.current = (key) => {
    if (key === 'escape') { setUnitMenu(null); return; }
    if (!unitMenuLine) return;
    if (key === 'left' || key === 'right') {
      const n = unitCodes(unitMenuLine).length;
      setUnitHi((h) => unitMenuStep(h, key === 'left' ? -1 : 1, n));
    } else {
      pickUnitAt(unitMenuAt, unitMenuLine, unitHi);
    }
  };
  /** The same, for the price boxes, so one line's price can hand on to the next one's. */
  const prices = useRef<Record<string, TextInput | null>>({});
  /** And for the item boxes, so a list can be typed straight down without touching the glass. */
  const names = useRef<Record<string, TextInput | null>>({});
  /** And the quantity boxes, which Enter in a name box hands on to. */
  const qtys = useRef<Record<string, TextInput | null>>({});
  /** The rate boxes of typed lines, between the quantity and the price. */
  const rates = useRef<Record<string, TextInput | null>>({});

  /*
   * A keyboard plugged into the tablet: Up and Down move through the suggestions under the name
   * being typed. Native code holds the arrows back from the text box while a list is showing.
   *
   * Enter, while a bill box has the cursor, is used up natively (build 62) and arrives here
   * once; `hwEnter` does what that box's submit does. Up to build 61 it also went on to the
   * box, where Android submitted it on the way down and again on the way up and, for a
   * single-line box, moved the cursor down by itself -- landing on the price.
   */
  const hwEnter = useRef<() => void>(() => undefined);
  useEffect(() => () => setTakeEnter(false), []);
  const stockOpen = stock.openFor;
  /* The stock suggestions scroll inside a box about a third of the screen tall; the keyboard's
     Up and Down keep the highlighted one in view. */
  const stockListRef = useRef<ScrollView>(null);
  const stockItemY = useRef<number[]>([]);
  /** Where the category header above an item sits (build 110), by the item's index, so it shows too. */
  const stockListMax = Math.max(200, Math.round(height * 0.36));
  useEffect(() => {
    const y = stockItemY.current[stock.highlight];
    if (stock.highlight >= 0 && y != null) stockListRef.current?.scrollTo({ y: Math.max(0, y - 8), animated: true });
  }, [stock.highlight]);
  useEffect(() => { stockItemY.current = []; }, [stock.items]);
  const stockRef = useRef(stock);
  stockRef.current = stock;
  useEffect(() => { setSuggestOpen(stockOpen != null); }, [stockOpen]);
  /** Up or Down with no suggestion list open: the same box on the line above or below. */
  const hwArrow = useRef<(delta: -1 | 1) => void>(() => undefined);
  useEffect(() => onHardwareKey((key) => {
    // The unit list F6 opened has Left, Right, Enter and Escape to itself (build 67).
    if (unitOpen.current) {
      if (key === 'left' || key === 'right' || key === 'enter' || key === 'escape') unitKeys.current(key);
      return;
    }
    const s = stockRef.current;
    if (key !== 'up' && key !== 'down') return;
    if (!s.openFor) { hwArrow.current(key === 'up' ? -1 : 1); return; }
    if (key === 'up') s.moveHighlight(-1);
    else if (key === 'down') s.moveHighlight(1);
  }), []);
  useEffect(() => onHardwareKey((key) => { if (key === 'enter' && !unitOpen.current) hwEnter.current(); }), []);
  const sheet = useRef<ScrollView>(null);
  /*
   * What the slip actually measures, so the page can be turned rather than guessed at.
   *
   * A row is not a fixed height -- the compact and wide layouts differ, and so does the writing
   * strip on a roomy screen -- so every one of these is taken from a layout event.
   */
  const rowY = useRef<Record<string, number>>({});
  /** Each row's own height, for finding the top line showing (F4-F8). */
  const rowHt = useRef<Record<string, number>>({});
  const rowH = useRef(0);
  const offset = useRef(0);
  const [viewport, setViewport] = useState(0);
  /**
   * Which lines are being written rather than typed, by line id.
   *
   * Not on the line itself: it is how the shopkeeper is entering this one row right now, not
   * anything the bill should carry to the printer or remember tomorrow. A line that already has
   * strokes opens as writing without needing an entry here.
   */
  const [writing, setWriting] = useState<Record<string, boolean>>({});
  /** How new lines start on this tablet: writing or typing (the switch beside the printer). */
  const [newLines, setNewLinesState] = useState<LineMode>('ink');
  useEffect(() => {
    void AsyncStorage.getItem(LINE_MODE_KEY).then((v) => setNewLinesState(readLineMode(v))).catch(() => undefined);
  }, []);
  const setNewLines = (mode: LineMode) => {
    setNewLinesState(mode);
    void AsyncStorage.setItem(LINE_MODE_KEY, mode).catch(() => undefined);
  };
  // Write mode keeps the pen out of the text boxes until Type is pressed (build 117, native.ts).
  useEffect(() => { setBillWriting(newLines === 'ink'); }, [newLines]);
  // Type mode with a line turned to writing: the pen types only right on a box (build 119, native.ts).
  const hasStrips = shop.cart.some((l) => lineIsWriting(l, writing[l.itemId], newLines));
  useEffect(() => { setBillStrips(hasStrips); }, [hasStrips]);
  useEffect(() => () => { setBillWriting(false); setBillStrips(false); }, []);
  /*
   * Calculator billing (build 102): a keypad under the bill, each + one item. On for the bill it was
   * turned on for (build 105), not the device. Its items are found on the bill by their ids
   * (build 112), so C takes the last one back and AC all of them, however long ago they went on.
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
   * The keypad's item stays in sight (build 105): the eighth item was below the fold with the keys
   * open. Done after the render that has the row, and again once it has been measured.
   */
  const calcFollow = useRef<string | null>(null);
  useEffect(() => {
    const id = calcFollow.current;
    if (!id) return undefined;
    calcFollow.current = null;
    let tries = 0;
    let timer: ReturnType<typeof setTimeout>;
    const go = () => {
      const top = rowY.current[id];
      if (top == null) {
        if ((tries += 1) < 4) timer = setTimeout(go, 80);
        return;
      }
      const y = keepInView({ rowTop: top, rowHeight: rowHt.current[id] ?? rowH.current, offset: offset.current, viewport });
      if (y != null) sheet.current?.scrollTo({ y, animated: true });
    };
    timer = setTimeout(go, 60);
    return () => clearTimeout(timer);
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
  /*
   * The strip has the printed item column's shape, so it maps onto the paper one to one: what
   * fits the strip fits the slip, at the size it was written. See inkStripAspect.
   */
  const stripAspect = inkStripAspect(paperProfile(shop.settings.paper).dots, INK_MARK_W, INK_ROW_HEIGHT);

  /** Keep one empty line at the foot, always: on paper the next line is simply there. */
  useEffect(() => {
    const last = shop.cart[shop.cart.length - 1];
    // A typed name makes the line non-blank too, so typing an item brings the next one up the
    // same way a first pen stroke always has.
    const lastIsBlank = last != null && !lineHasSomething(last);
    if (!lastIsBlank) shop.addBlankLine();
  }, [shop]);

  /**
   * Follow the writing down the page, but only once a line is finished.
   *
   * After forty entries the empty line is forty rows below the fold, and reaching it by hand
   * between every item is what sends a counter back to paper. The first attempt scrolled
   * whenever a line was added -- which happens on the very first stroke, so the row slid upward
   * from under the pen mid-word. Leaving the price field is the unambiguous "done with this one"
   * moment, and it can never land mid-stroke.
   */
  /** Set when a line is finished; read after the render that adds the next blank one. */
  const wantFlip = useRef(false);

  const goToNewestLine = useCallback(() => {
    // Asked for here, done once the row it is about exists: pricing the last line appends a
    // fresh blank one, and that lands after this. Measuring straight away asks about the wrong
    // row and finds it comfortably in view.
    wantFlip.current = true;
  }, []);

  const turnPage = useCallback(() => {
    requestAnimationFrame(() => {
      const cart = shop.cart;
      const newest = cart[cart.length - 1];
      if (!newest) return;
      // Scrolling to the very end pinned the line being written to the bottom edge, so every
      // item was written at the foot of the glass. This turns the page instead: the newest line
      // goes to the top, with a page of room under it, and only once it has fallen out of view.
      const y = pageFlip({
        rowTop: rowY.current[newest.itemId] ?? 0,
        rowHeight: rowH.current,
        offset: offset.current,
        viewport,
      });
      if (y != null) sheet.current?.scrollTo({ y, animated: true });
    });
  }, [shop.cart, viewport]);

  useEffect(() => {
    if (!wantFlip.current) return;
    wantFlip.current = false;
    turnPage();
  });

  /*
   * Arriving at a line brings it into view; leaving one never moves the page.
   *
   * That division is the whole of being able to read the bill again. Scrolling used to be
   * driven from the price box's onBlur, so tapping out at line 27 and dragging up towards line
   * 2 was undone a moment later. Now the only thing that scrolls is a row taking focus -- by
   * tap, or by the action key walking down the column -- and a row already in view is left
   * where it is, because pageFlip answers null for one that does not need moving.
   *
   * Deferred, so the measurement is taken after the layout the keyboard caused rather than
   * before it.
   */
  useEffect(() => {
    if (!focusedId) return undefined;
    const id = setTimeout(() => {
      const y = pageFlip({
        rowTop: rowY.current[focusedId] ?? 0,
        rowHeight: rowH.current,
        offset: offset.current,
        viewport,
      });
      if (y != null) sheet.current?.scrollTo({ y, animated: true });
    }, 120);
    return () => clearTimeout(id);
  }, [focusedId, viewport]);

  /**
   * The field to put the cursor in once the row holding it exists.
   *
   * Only one thing still needs this: typing on the last line is what brings the next blank one
   * into being, and that lands after the key has been pressed. `from` is the line that asked --
   * without it, a last line with nothing on it appends nothing, `the newest line` resolves to
   * the asker itself, and the cursor jumps back into the box it came from.
   *
   * The wish is a ref, so every path that sets one must also change some state, or nothing
   * renders and the effect below never runs. That was the whole of "the action key does
   * nothing": `blurOnSubmit` is false, so pressing it does not even blur.
   */
  const wantFocus = useRef<{ id: string; from: string; kind: 'name' | 'price' | 'qty' } | null>(null);
  /** A render to run the focus effect in, for a wish made outside one (after a pick). */
  const [, setFocusTick] = useState(0);

  /**
   * Price entered, on to the next one.
   *
   * A bill is written-then-priced, written-then-priced, and reaching across the row for each
   * price box in turn is the friction that makes forty items feel like forty tasks.
   */
  const goToNextPrice = useCallback((index: number) => {
    const here = shop.cart[index];
    const next = shop.cart[index + 1];
    if (next) {
      const field = prices.current[next.itemId];
      focusRow(next.itemId);
      if (field) field.focus();
      else wantFocus.current = { id: next.itemId, from: here?.itemId ?? '', kind: 'price' };
      return;
    }
    // The last line. Pricing it is what earns the next blank one, and that arrives after this.
    wantFocus.current = { id: '', from: here?.itemId ?? '', kind: 'price' };
    goToNewestLine();
  }, [shop.cart, goToNewestLine, focusRow]);

  /**
   * Item entered, on to the next item -- never across to the price beside it.
   *
   * The shop writes the whole list first and prices it afterwards, so the two columns stay
   * separate. Handwriting is the default, so the line below is usually a writing strip with no
   * box to type in: a shopkeeper who is typing means to carry on typing, so the line being
   * moved to is switched to typing as the cursor arrives. A line nobody hops into still opens
   * as handwriting.
   */
  const goToNextName = useCallback((index: number) => {
    const here = shop.cart[index];
    // The next line with nothing written on it -- written lines are stepped over, not turned
    // into typing lines, which hid the writing.
    const at = nextTypingLine(shop.cart, index);
    const next = at >= 0 ? shop.cart[at] : undefined;
    if (next) {
      setWriting((w) => (w[next.itemId] === false ? w : { ...w, [next.itemId]: false }));
      focusRow(next.itemId);
      const field = names.current[next.itemId];
      if (field) field.focus();
      else wantFocus.current = { id: next.itemId, from: here?.itemId ?? '', kind: 'name' };
      return;
    }
    wantFocus.current = { id: '', from: here?.itemId ?? '', kind: 'name' };
    goToNewestLine();
  }, [shop.cart, goToNewestLine, focusRow]);

  /**
   * One press, one submit. A box's submit can be reached twice for one Enter (an older build's
   * key path, or a key repeat); a second within a moment for the same box is the same press.
   */
  const lastSubmit = useRef({ key: '', at: 0 });
  const firstSubmit = (key: string): boolean => {
    const now = Date.now();
    const same = lastSubmit.current.key === key && now - lastSubmit.current.at < 300;
    lastSubmit.current = { key, at: now };
    return !same;
  };

  /**
   * Enter in a name box. A typed name is matched -- the highlighted or best suggestion with its
   * default unit, else the name as typed in NOS -- and the cursor goes on to the NEXT line's item
   * name, in typing mode, stepping over handwritten lines (a new line if there is none). A line
   * already matched, or an empty one, goes on down the same way.
   */
  const submitName = (index: number, typed: string) => {
    const line = shop.cart[index];
    if (line && !firstSubmit('name:' + line.itemId)) return;
    if (!line || !typed.trim()) { stock.close(); goToNextName(index); return; }
    if (line.unit && stock.openFor !== line.itemId) { stock.close(); goToNextName(index); return; }
    clearTyped(line.itemId);
    void stock.pickBest(index, line, typed).then(() => goToNextName(index));
  };

  /** Each number box's line as it was when the box got the cursor, for undoing a scan typed into it. */
  const atFocus = useRef<Record<string, { qty: number; rate: number }>>({});
  const snapLine = (line: BillLine) => { atFocus.current[line.itemId] = { qty: line.qty, rate: line.rate }; };
  /**
   * Build 101: a barcode the scanner typed into a quantity, rate or price box (a scanner too slow to
   * be caught natively, or an older build). Enter ends it: the line goes back to how it was when the
   * box got the cursor, and the code is scanned as it should have been. A price is never 8 digits.
   */
  const scanFromBox = (id: string, text: string | undefined): boolean => {
    const hit = text ? scanInBox(text) : null;
    if (!hit) return false;
    const index = shop.cart.findIndex((l) => l.itemId === id);
    const was = atFocus.current[id];
    if (index >= 0 && was) shop.setLineSale(index, was.qty > 0 ? was.qty : 1, was.rate);
    clearTyped(id);
    onScan.current(hit.code);
    return true;
  };

  /** Enter in a quantity box: across to that line's price. */
  const submitQty = (id: string) => {
    if (!firstSubmit('qty:' + id)) return;
    if (scanFromBox(id, qtyText[id])) return;
    focusRow(id);
    (rates.current[id] ?? prices.current[id])?.focus();
  };
  /** Enter in a rate box: the price is qty x rate already, so on to the next line, typing. */
  const submitRate = (id: string) => {
    if (!firstSubmit('rate:' + id)) return;
    if (scanFromBox(id, rateBox[id])) return;
    const index = shop.cart.findIndex((l) => l.itemId === id);
    if (index >= 0) goToNextName(index);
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
  /** Enter in a price box: down to the next price. */
  const submitPrice = (index: number) => {
    const line = shop.cart[index];
    if (line && !firstSubmit('price:' + line.itemId)) return;
    if (line && scanFromBox(line.itemId, priceText[line.itemId])) return;
    goToNextPrice(index);
  };

  /** A hardware Enter: whichever bill box has the cursor, its own submit, once. */
  hwEnter.current = () => {
    const owner = (boxes: Record<string, TextInput | null>) =>
      Object.keys(boxes).find((id) => boxes[id]?.isFocused() === true);
    let id = owner(names.current);
    if (id != null) {
      const index = shop.cart.findIndex((l) => l.itemId === id);
      const line = shop.cart[index];
      if (line) submitName(index, line.stockItemId ? lineName(line, shop.lang) : line.nameKn);
      return;
    }
    id = owner(qtys.current);
    if (id != null) { submitQty(id); return; }
    id = owner(rates.current);
    if (id != null) { submitRate(id); return; }
    id = owner(prices.current);
    if (id != null) {
      const index = shop.cart.findIndex((l) => l.itemId === id);
      if (index >= 0) submitPrice(index);
    }
  };

  useEffect(() => {
    const wanted = wantFocus.current;
    if (!wanted) return;
    // '' means "whichever line is newest", which is the one the typing brought into being. If
    // that is still the line that asked, nothing was added yet and there is nowhere to go.
    const newest = shop.cart[shop.cart.length - 1];
    const target = wanted.id === '' ? newest?.itemId : wanted.id;
    if (!target || (wanted.from !== '' && target === wanted.from)) {
      wantFocus.current = null;
      return;
    }
    // The newest line is the blank one only once it is there: a pick can move its line up beside
    // its category (groupLineByCategory), leaving a filled line last for a render. Wait for the blank.
    if (wanted.id === '' && newest && lineHasSomething(newest)) return;
    if (wanted.kind === 'name') {
      setWriting((w) => (w[target] === false ? w : { ...w, [target]: false }));
    }
    const field = wanted.kind === 'price' ? prices.current[target]
      : wanted.kind === 'qty' ? qtys.current[target] : names.current[target];
    if (!field) return;
    wantFocus.current = null;
    focusRow(target);
    field.focus();
  });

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
  // Deliberately unchanged: customer.balance + cartTotal is already carried + today, so this
  // is (carried + today) - paid. Rewriting it in terms of grandTotal would count the old
  // balance twice.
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
  /* The strip's height on screen. Shorter than it was (80/72, then 70/64) at the shop's asking for a
     shorter bill; its shape still follows the paper, so the printed size is unchanged. */
  // Taller (build 91), so writing reads back larger; printed size follows the strip, unchanged.
  const stripH = roomy ? 64 : 60;
  const contentH = useRef(0);
  const padScroll = useCallback((y: number, animated = false) => sheet.current?.scrollTo({ y, animated }), []);
  const padOffset = useCallback(() => offset.current, []);
  const padMax = useCallback(() => Math.max(0, contentH.current - viewport), [viewport]);
  const hasSomething = written.length > 0;
  /*
   * Bill details open: the payment rows (Paid, Remaining) come into view above them, since paying is
   * done there now and nowhere else (build 118). Again when the room left for the list changes.
   */
  const sumAt = useRef({ y: 0, h: 0 });
  const paysHere = view === 'details' && hasSomething && !shop.quotationMode;
  useEffect(() => {
    if (!paysHere) return undefined;
    const timer = setTimeout(() => {
      const { y, h } = sumAt.current;
      if (h > 0) sheet.current?.scrollTo({ y: Math.max(0, y + h - viewport), animated: true });
    }, 120);
    return () => clearTimeout(timer);
  }, [paysHere, viewport, shop.activeDraftId]);
  /*
   * Build 110: the printer is connected quietly while the bill is written -- at its first line, and
   * when its details (Print) open -- so Print seldom waits on a connection. A failed try says nothing.
   */
  const warmPrinterUp = printer.warmUp;
  useEffect(() => { if (hasSomething) warmPrinterUp('line'); }, [hasSomething, warmPrinterUp]);
  useEffect(() => { if (view === 'details') warmPrinterUp('details'); }, [view, warmPrinterUp]);
  /** Every line that has anything on it is ticked, so the button offers to undo rather than redo. */
  const givenCount = written.filter((l) => l.given === true).length;
  const allGiven = written.length > 0 && givenCount === written.length;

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
   * Record the bill. Everything both buttons do before they part company.
   *
   * Saving and printing were one handler until the shop asked for a bill they could write down
   * without putting it on paper. The split is exactly where it always was: this ends with the
   * bill on the server and the green note on screen, and the printer is the caller's business.
   *
   * Returns null when it stopped early -- a paid figure that does not add up, a customer that
   * would not save, a commit the server refused -- and the reason is already on screen by then.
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
    showSaved(bill);
    // Back to writing for the next one. Committing the only bill keeps its draft id, so the
    // reset on a bill change does not see it.
    setView('items');
    return bill;
  };

  /*
   * Saving does not touch the printer, so it must not wait on it: `printer.busy` covers
   * printing and sharing alike, and a bill being shared is no reason to refuse to write one
   * down. Its own flag, only so a second tap cannot commit the same bill twice.
   */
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
    // The same guard as Save: a second tap while the first is still saving must not save twice.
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
      // One banner, not two: this message already says the bill was saved, and the green note
      // under it was only repeating the good half of the news.
      showSaved(null);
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
   * A hardware keyboard's shortcuts (build 63; the list is shared/src/shortcuts.ts). The native
   * side sends them only while this screen is showing. F1 and Alt+H are the shell's.
   */
  const customerFocus: CustomerFocus = useRef<CustomerFocus['current']>(null);
  const [keysOpen, setKeysOpen] = useState(false);
  const isTyping = (line: BillLine) => !lineIsWriting(line, writing[line.itemId], newLines);
  /** The line box with the cursor in it, and which column it is. */
  const cursorAt = (): { index: number; column: LineColumn } | null => {
    const cols: [LineColumn, Record<string, TextInput | null>][] = [
      ['name', names.current], ['qty', qtys.current], ['price', prices.current],
    ];
    for (const [column, boxes] of cols) {
      const id = Object.keys(boxes).find((k) => boxes[k]?.isFocused() === true);
      if (id == null) continue;
      const index = shop.cart.findIndex((l) => l.itemId === id);
      if (index >= 0) return { index, column };
    }
    return null;
  };
  /** The cursor into one box of one line; a handwritten line is turned to typing for name/qty. */
  const focusLineBox = (index: number, column: 'name' | 'qty' | 'price') => {
    const line = shop.cart[index];
    if (!line) return;
    const typing = isTyping(line);
    if (column !== 'price' && !typing) setWriting((w) => ({ ...w, [line.itemId]: false }));
    focusRow(line.itemId);
    const boxes = column === 'name' ? names.current : column === 'qty' ? qtys.current : prices.current;
    const field = boxes[line.itemId];
    if (field && (column === 'price' || typing)) { field.focus(); return; }
    wantFocus.current = { id: line.itemId, from: '', kind: column };
    setFocusTick((n) => n + 1);
  };
  hwArrow.current = (delta) => {
    const at = cursorAt();
    if (!at) return;
    const cart = shop.cart;
    // Price is on every line; name and quantity only on a typed one, or one with no writing yet.
    const next = moveInColumn(at.index, delta, cart.length, (i) =>
      at.column === 'price' || isTyping(cart[i]!) || !lineHasInk(cart[i]!));
    if (next != null) focusLineBox(next, at.column as 'name' | 'qty' | 'price');
  };
  const onShortcut = useRef<(a: ShortcutAction) => void>(() => undefined);
  onShortcut.current = (action) => {
    const cart = shop.cart;
    const rowBoxes = () =>
      cart.map((l) => ({ top: rowY.current[l.itemId] ?? 0, height: rowHt.current[l.itemId] ?? rowH.current }));
    // F5-F8: always the top line showing, not the cursor's line.
    const lineIndex = () => shortcutLine(rowBoxes(), offset.current);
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
          const at = nameShortcutLine(rowBoxes(), offset.current, (i) => lineHasInk(cart[i]!));
          if (at >= 0) focusLineBox(at, 'name');
          else goToNextName(cart.length - 1);
          return;
        }
        const index = lineIndex();
        const line = cart[index];
        if (!line) return;
        setView('items');
        if (action === 'lineTick') { shop.setLineGiven(index, !line.given); return; }
        if (action === 'linePrice') { focusLineBox(index, 'price'); return; }
        // Quantity and unit live on a typed line; one already written on is left as it is.
        if (!isTyping(line) && lineHasInk(line)) return;
        if (action === 'lineQty') { focusLineBox(index, 'qty'); return; }
        if (!isTyping(line)) setWriting((w) => ({ ...w, [line.itemId]: false }));
        stock.loadUnits(line);
        setUnitMenu(line.itemId);
        return;
      }
      case 'tickAll': if (written.length > 0) shop.setAllGiven(!allGiven); return;
      case 'preview': if (hasSomething) setPreview(draft()); return;
      case 'save': if (hasSomething && !saving) void onSave(); return;
      case 'print': if (hasSomething && !saving && !printer.busy) setPreview(draft()); return;
      case 'calculator': calcBus.open(); return;
      default: return; // toggleApp and history belong to the shell.
    }
  };
  useEffect(() => onHardwareShortcut((e) => {
    const action = shortcutFor(e);
    if (action) onShortcut.current(action);
  }), []);

  return (
    <View style={styles.wrap}>
      {/* Pinned at the top, above the writing. Forty lines down a bill these fields used to be
          off the top of the screen, so attaching somebody meant scrolling back and losing your
          place in what you were writing. */}
      {/* One tab per bill in progress. A second customer in a hurry no longer means making them
          wait or throwing the slip away -- park this one, serve them, come back. Scrolls
          sideways: a second row here would come straight out of the writing area. */}
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.tabs}
        contentContainerStyle={styles.tabsRow}
      >
        {shop.drafts.map((d, i) => {
          const total = draftTotal(d, shop.settings.roundTo ?? 0);
          const label = d.customer
            ? customerName(d.customer, shop.lang) || d.customer.phone
            : d.typed.name.trim() || d.typed.nameKn.trim() || t('bill.billN', { n: i + 1 });
          const on = d.id === shop.activeDraftId;
          return (
            <View key={d.id} style={[styles.tab, on && styles.tabOn]}>
              <Pressable onPress={() => shop.switchBill(d.id)} style={styles.tabFace}>
                <Text style={[styles.tabLabel, on && styles.tabLabelOn]} numberOfLines={1}>
                  {(d.kind === 'quotation' ? '📝 ' + (d.editsQuotation ? '#' + d.editsQuotation + ' ' : '') : '') + label}
                </Text>
                {total > 0 ? (
                  <Text style={[styles.tabTotal, on && styles.tabLabelOn]}>{money(total)}</Text>
                ) : null}
              </Pressable>
              {shop.drafts.length > 1 ? (
                <Pressable
                  onPress={() => (isDraftEmpty(d) ? shop.closeBill(d.id) : setClosing(d.id))}
                  accessibilityLabel={t('bill.closeBill')}
                  style={styles.tabClose}
                >
                  <Text style={styles.tabCloseText}>×</Text>
                </Pressable>
              ) : null}
            </View>
          );
        })}
        {shop.drafts.length < MAX_PARKED ? (
          <Pressable onPress={shop.newBill} style={styles.tabNew}>
            <Text style={styles.tabNewText}>{t('bill.newBill')}</Text>
          </Pressable>
        ) : null}
        {/* The hardware keyboard's shortcuts, listed. */}
        <Pressable
          onPress={() => setKeysOpen(true)}
          style={styles.tabNew}
          accessibilityLabel={t('keys.open')}
        >
          <Text style={styles.tabNewText}>⌨</Text>
        </Pressable>
        {/* Calculator billing: a keypad under the bill, each + one item (build 102). */}
        <Pressable
          onPress={() => setCalcOn(!calcOn)}
          style={[styles.tabNew, calcOn && styles.modeOptOn]}
          accessibilityRole="switch"
          accessibilityState={{ checked: calcOn }}
          accessibilityLabel={t('calc.bill')}
        >
          <Text style={[styles.tabNewText, calcOn && styles.modeOptTextOn]}>{'🧮 ' + t('calc.bill')}</Text>
        </Pressable>
        {/* On: the lines sorted by category, and kept so as items are picked. Off: back in the order they
            were written (build 118). */}
        <Pressable
          onPress={() => shop.setGroupOn(!shop.groupOn)}
          style={[styles.tabNew, shop.groupOn && styles.modeOptOn]}
          accessibilityRole="switch"
          accessibilityState={{ checked: shop.groupOn }}
          accessibilityLabel={t('bill.groupOn')}
        >
          <Text style={[styles.tabNewText, shop.groupOn && styles.modeOptTextOn]}>{'🗂 ' + t('bill.groupOn')}</Text>
        </Pressable>
        {/* The camera as a barcode scanner (build 105): items, or a customer's QR card. */}
        <Pressable
          onPress={() => setCamOpen(true)}
          style={styles.tabNew}
          accessibilityRole="button"
          accessibilityLabel={t('cam.scan')}
        >
          <Text style={styles.tabNewText}>{'📷 ' + t('cam.scan')}</Text>
        </Pressable>
        {/* Bills open on the shop's other devices (build 111): only when there are some. */}
        {live.others.length > 0 ? (
          <Pressable
            onPress={() => { setLiveView(null); setLiveOpen(true); }}
            style={[styles.tabNew, styles.modeOptOn]}
            accessibilityRole="button"
            accessibilityLabel={t('live.title')}
          >
            <Text style={[styles.tabNewText, styles.modeOptTextOn]}>{t('live.chip', { n: live.others.length })}</Text>
          </Pressable>
        ) : null}
        {/* How new lines start on this tablet: writing or typing. Kept on the device. */}
        <View style={styles.modeSwitch} accessibilityRole="radiogroup" accessibilityLabel={t('bill.newLines')}>
          {(['ink', 'text'] as const).map((m) => (
            <Pressable
              key={m}
              onPress={() => setNewLines(m)}
              style={[styles.modeOpt, newLines === m && styles.modeOptOn]}
              accessibilityRole="radio"
              accessibilityState={{ selected: newLines === m }}
            >
              <Text style={[styles.tabNewText, newLines === m && styles.modeOptTextOn]}>{m === 'ink' ? t('bill.modeWrite') : t('bill.modeType')}</Text>
            </Pressable>
          ))}
        </View>
        {/* Is the printer there? Green connected, red not; a tap connects. */}
        {printer.available ? (
          <Pressable
            onPress={() => void printer.connectNow()}
            style={[styles.tabNew, styles.printerChip]}
            accessibilityRole="button"
            accessibilityLabel={printerWords}
          >
            <View style={[styles.printerDot, { backgroundColor: printer.printerState === 'connected' || printer.printerState === 'ready' ? '#2e7d32' : printer.printerState === 'checking' ? '#b8860b' : '#c62828' }]} />
            <Text style={styles.tabNewText} numberOfLines={1}>{'🖨 ' + printerWords}</Text>
          </Pressable>
        ) : null}
      </ScrollView>

      <View style={styles.top}>
        {/* Keyed by bill: its open/typing state belongs to one bill. Unkeyed, "Change" on one tab left
            the shared bar open, and every other tab lost its chip to an empty entry row. */}
        <CustomerBar key={shop.activeDraftId} focusRef={customerFocus} />
        {error ? <ErrorText onDismiss={() => setError(null)}>{error}</ErrorText> : null}
        {scanNote ? (
          scanNote.bad
            ? <ErrorText onDismiss={() => setScanNote(null)}>{scanNote.text}</ErrorText>
            : <View style={styles.savedRow}><Text style={styles.savedText}>{scanNote.text}</Text></View>
        ) : null}

        {/* Offered here rather than only from History: the moment a customer asks for a copy is
            the moment they are still at the counter. */}
        {justSaved ? (
          <View style={styles.savedRow}>
            <Text style={styles.savedText}>
              {justSaved.kind !== 'quotation' ? t('bill.savedBill', { no: justSaved.no })
                : (justSaved.rev ?? 1) > 1 ? t('bill.savedQuoteEdit', { no: justSaved.no }) : t('bill.savedQuote', { no: justSaved.no })}
            </Text>
            <Button
              label={printer.busy ? t('hist.sharing') : t('hist.share')}
              tone="plain"
              disabled={printer.busy}
              onPress={() => {
                void printer.shareBill(justSaved, shop.settings).catch((e: unknown) => {
                  setError(t('hist.couldNotShare') + ': ' + (e instanceof Error ? e.message : String(e)));
                });
              }}
              style={styles.savedButton}
            />
            <Button
              label={t('wa.send')}
              tone="plain"
              disabled={printer.busy}
              onPress={() => {
                void printer.whatsappBill(justSaved, shop.settings).catch((e: unknown) => {
                  setError(t('wa.failed') + ': ' + (e instanceof Error ? e.message : String(e)));
                });
              }}
              style={styles.savedButton}
            />
            <Pressable onPress={() => showSaved(null)} accessibilityLabel={t('common.close')}>
              <Text style={styles.savedDismiss}>×</Text>
            </Pressable>
          </View>
        ) : null}
        {shop.offline ? <Text style={styles.offline}>{t('bill.offline')}</Text> : null}
      </View>

      {/* The card is the fixed thing; only its rows scroll, so the column names stay above the
          column they name however far down the slip you are. */}
      <View style={styles.slip}>
          <View style={styles.slipHead}>
            <Text style={[styles.slipHeadText, styles.colNo, styles.slipHeadNo]}>{t('bill.no')}</Text>
            {/* The row spends this much on the given tick before the description starts. Without
                it here every heading after NO. sat 36px left of its own column, putting ITEM on
                top of the checkbox. */}
            {/* Select all, in the tick column's own header: the shop's sketch has no row for it,
                and a row of its own under the list was one more line of screen gone. */}
            {written.length > 0 ? (
              <Pressable
                style={[styles.tick, styles.tickHead, allGiven && styles.tickOn]}
                onPress={() => shop.setAllGiven(!allGiven)}
                hitSlop={8}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: allGiven }}
                accessibilityLabel={allGiven ? t('bill.selectNone') : t('bill.selectAll')}
              >
                <Text style={[styles.tickText, styles.tickHeadText, allGiven && styles.tickTextOn]}>{allGiven ? '✓' : ''}</Text>
              </Pressable>
            ) : (
              <View style={styles.colTick} />
            )}
            {/* How many are ticked, in the corner beside the tick box (the shop's asking, build 121).
                The heading row does not scroll, so it stays in sight on a long bill. Laid over the
                ITEM cell, so the row is the same with it and without it (build 122). */}
            <View style={styles.slipHeadItem}>
              <Text style={[styles.slipHeadText, { textAlign: 'center' }]} numberOfLines={1}>{t('bill.item')}</Text>
              {written.length > 0 ? (
                <Text
                  style={[styles.tickCount, allGiven && styles.tickCountAll]}
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.1}
                  accessibilityLabel={t('bill.ticked', { n: givenCount, of: written.length })}
                >
                  {givenCount + ' / ' + written.length}
                </Text>
              ) : null}
            </View>
            {compact ? null : (
              <>
                {/* Eraser and new line beside the writing, then price, type, remove -- the row's
                    own order, so PRICE sits over the figures. */}
                <View style={styles.colIcon} />
                <View style={styles.colIcon} />
                <Text style={[styles.slipHeadText, styles.colPrice, { textAlign: 'right' }]}>
                  {t('bill.price')}
                </Text>
                <View style={styles.colIcon} />
                <View style={styles.colIcon} />
              </>
            )}
          </View>

          <View style={styles.sheetRow}>
          <ScrollPad scrollTo={padScroll} offset={padOffset} max={padMax} />
          <ScrollView
            ref={sheet}
            style={styles.sheet}
            contentContainerStyle={[
              styles.sheetContent,
              // The tail exists so the last line can be scrolled up the page. With one line
              // showing there is nothing to scroll, and the tail would be a screen of blank.
              { paddingBottom: 8 + slipTailPadding(viewport, rowH.current) },
            ]}
            keyboardShouldPersistTaps="handled"
            // Never by dragging the list: every row is a writing strip, and the scroll took the
            // pen's drag before anything could stop it. The scroll pads either side move it.
            scrollEnabled={false}
            onLayout={(e) => setViewport(Math.round(e.nativeEvent.layout.height))}
            onContentSizeChange={(_, h) => { contentH.current = h; }}
            onScroll={(e) => { offset.current = e.nativeEvent.contentOffset.y; }}
            scrollEventThrottle={16}
          >

          {shop.cart.map((line, index) => {
            const blank = !lineHasSomething(line);
            /*
             * Written by default, typed when asked for.
             *
             * Handwriting is how this slip was meant to be used and how the shop actually bills:
             * a Kannada item name is quicker written than typed, and the counter went back to
             * the pen within a week of typing becoming the default. Typing stays one tap away,
             * per line, so a bill can still be half written and half typed.
             */
            // A line last typed reopens typed: after the app was closed it came back as an empty
            // writing strip, the typed name hidden behind it.
            const isWriting = lineIsWriting(line, writing[line.itemId], newLines);
            return (
              <View
                style={[styles.slipLine, compact && styles.slipLineCompact]}
                key={line.itemId}
                onLayout={(e) => {
                  const { y, height } = e.nativeEvent.layout;
                  rowY.current[line.itemId] = y;
                  rowHt.current[line.itemId] = height;
                  // The smallest row, so a row with an added strip never shrinks the tail.
                  const h = Math.round(height);
                  if (rowH.current <= 0 || h < rowH.current) rowH.current = h;
                }}
              >
                {/* Narrow screens split the row in two so the writing takes the whole width;
                    wide ones keep everything on one line. Same children either way. */}
                <View style={compact ? styles.slipRowTop : styles.slipRowWideLeft}>
                <Text style={[styles.slipNo, styles.colNo]}>{index + 1}</Text>

                {/* Handed over, as against merely listed. Before the description, where the
                    shop's own drawing put it. */}
                <Pressable
                  style={[styles.tick, line.given && styles.tickOn]}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: line.given === true }}
                  accessibilityLabel={t('bill.givenLine', { n: index + 1 })}
                  onPress={() => shop.setLineGiven(index, !line.given)}
                >
                  <Text style={[styles.tickText, line.given && styles.tickTextOn]}>
                    {line.given ? '✓' : ''}
                  </Text>
                </Pressable>

                <View style={[
                  // A typed line has a rate box as well as the quantity: more room than the strip.
                  styles.slipWrite, { maxWidth: stripH * stripAspect * STRIP_LONG + MORE_SLOT + (isWriting ? 0 : 150) },
                  line.hidden && styles.slipHidden,
                ]}>
                  {isWriting ? (
                    <>
                      <View style={styles.stripRow}>
                      <View style={{ flex: 1, maxWidth: stripH * stripAspect * STRIP_LONG }}>
                      <InkPad
                        slot={line.itemId + '#' + index}
                        variant="line"
                        // Shorter than it was: nobody wrote in the top half of the old strip,
                        // which is what left the writing sitting below the tick and the price.
                        // Printed size is unaffected -- writing is scaled by its own strip.
                        height={stripH * (line.inkRows === 2 ? 2 : 1)}
                        value={line.ink ?? null}
                        onChange={(ink) => shop.setLineInk(index, ink)}
                        erasing={erasing === line.itemId}
                        onBegin={() => {
                          setView('items');
                          setErasing((e) => (e && e !== line.itemId ? null : e));
                        }}
                        label={t('bill.writeLine', { n: index + 1 })}
                        undoLabel=""
                        clearLabel=""
                        hint=""
                        strokeCount={() => ''}
                      />
                      </View>
                      <View style={styles.moreSlot} />
                      </View>
                      {/* A long item carried on to the next line, as it would be on paper: each
                          added strip is the same height as the first and part of the same item. */}
                      {(line.moreInk ?? []).map((extra, s) => (
                        <View key={s} style={[styles.moreStrip, styles.stripRow]}>
                          <View style={{ flex: 1, maxWidth: stripH * stripAspect * STRIP_LONG }}>
                            <InkPad
                              slot={line.itemId + '#' + index + '#' + s}
                              variant="line"
                              height={stripH}
                              value={extra.strokes.length ? extra : null}
                              onChange={(ink) => shop.setLineMoreInk(index, s, ink)}
                              erasing={erasing === line.itemId}
                              onBegin={() => {
                                setView('items');
                                setErasing((e) => (e && e !== line.itemId ? null : e));
                              }}
                                    label={t('bill.writeLine', { n: index + 1 })}
                              undoLabel=""
                              clearLabel=""
                              hint=""
                              strokeCount={() => ''}
                            />
                          </View>
                          {/* Beside the strip, not on it: in the corner the pen kept hitting it. The
                              first strip has the same empty slot, so every strip is one width. */}
                          <Pressable
                            style={styles.moreSlot}
                            accessibilityLabel={t('bill.removeStrip', { n: index + 1 })}
                            onPress={() => shop.removeLineStrip(index, s)}
                            hitSlop={6}
                          >
                            <Text style={styles.slipRemove}>×</Text>
                          </Pressable>
                        </View>
                      ))}
                    </>
                  ) : (
                    <View>
                    <View style={styles.stripRow}>
                    <TextInput
                      ref={(el) => { names.current[line.itemId] = el; }}
                      style={styles.slipName}
                      // Picked from stock: the name in the app's language. Typing over it lets go
                      // of the pick (setLineName), and a typed line shows just what was typed.
                      value={line.stockItemId ? lineName(line, shop.lang) : line.nameKn}
                      onChangeText={(raw) => {
                        // One line of words, however it wraps on screen: a pasted line break is a space.
                        const text = raw.replace(/[\r\n]+/g, ' ');
                        shop.setLineName(index, text);
                        stock.onNameTyped(line.itemId, text);
                      }}
                      placeholder={t('bill.typeHint')}
                      placeholderTextColor={C.faint}
                      accessibilityLabel={t('bill.writeLine', { n: index + 1 })}
                      // A long name goes on to a second line instead of running off the box (build
                      // 96); Enter still moves on rather than starting a new line.
                      multiline
                      scrollEnabled={false}
                      textAlignVertical="center"
                      // Down the item column, not across to the price: the shop writes the whole
                      // list first. "submit" keeps the keyboard up for the next box, and the
                      // flicker of it closing and coming back up never happens.
                      returnKeyType="next"
                      submitBehavior="submit"
                      onSubmitEditing={() => submitName(index, line.stockItemId ? lineName(line, shop.lang) : line.nameKn)}
                      // A line with something on it already is not moved from under the cursor either.
                      onFocus={() => { focusRow(line.itemId); setView('items'); setTakeEnter(true); if (!blank) shop.lineBox(true); }}
                      // A beat late, so a tap on a unit below lands before the list goes.
                      onBlur={() => { blurRow(); shop.lineBox(false); setTakeEnter(false); setTimeout(stock.close, 300); }}
                    />
                    {/* Every typed line counts in a unit -- stock's, or NOS -- so its quantity
                        always shows. On a picked line, changing it asks stock for the rate again. */}
                      <>
                        <TextInput
                          ref={(el) => { qtys.current[line.itemId] = el; }}
                          style={[styles.slipPrice, styles.stockQty]}
                          keyboardType="decimal-pad"
                          accessibilityLabel={t('stock.qtyOf', { n: index + 1 })}
                          // Empty on the way in, the old figure showing faintly, so a fresh one is
                          // typed rather than deleted first. Left empty, the old one stays.
                          // Shown whenever it is not the plain 1 (build 115): 5 typed with no rate yet stays 5.
                          value={qtyText[line.itemId] ?? (line.rate > 0 || line.qty !== 1 ? String(line.qty) : '')}
                          placeholder="1"
                          placeholderTextColor={C.faint}
                          onChangeText={(text) => {
                            setQtyText((prev) => ({ ...prev, [line.itemId]: text }));
                            const qty = Number(text.replace(',', '.'));
                            if (text.trim() !== '' && Number.isFinite(qty)) stock.onQty(index, line, qty);
                          }}
                          returnKeyType="next"
                          blurOnSubmit={false}
                          onSubmitEditing={() => submitQty(line.itemId)}
                          onFocus={() => {
                            setTakeEnter(true);
                            snapLine(line);
                            shop.lineBox(true);
                            focusRow(line.itemId);
                            setView('items');
                            setQtyText((prev) => ({ ...prev, [line.itemId]: '' }));
                            // The calculator's "Put in box" lands here until another box is focused.
                            calcBus.setTarget((text) => {
                              setQtyText((prev) => ({ ...prev, [line.itemId]: text }));
                              const qty = Number(text);
                              if (Number.isFinite(qty)) stock.onQty(index, line, qty);
                            });
                          }}
                          onBlur={() => {
                            blurRow();
                            shop.lineBox(false);
                            setTakeEnter(false);
                            setQtyText((prev) => { const { [line.itemId]: _d, ...rest } = prev; return rest; });
                          }}
                        />
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={t('stock.unitOf', { n: index + 1 })}
                          onPress={() => {
                            if (unitMenu === line.itemId) { setUnitMenu(null); return; }
                            stock.loadUnits(line);
                            setUnitMenu(line.itemId);
                          }}
                        >
                          {(() => {
                            // Light for small units, bright for big ones (build 115), so a box is never taken for a piece.
                            const tone = unitTone(stock.unitsFor(line), line.unit);
                            return (
                              <Text style={[styles.unitBig, { backgroundColor: tone.bg, borderColor: tone.border, color: tone.ink }]}>
                                {(unitText(line.unit) || FALLBACK_UNIT) + ' ▾'}
                              </Text>
                            );
                          })()}
                        </Pressable>
                        {/* The rate: quantity x rate is the price box's total. Typing a total there
                            instead still works, and sets this from it. */}
                        <TextInput
                          ref={(el) => { rates.current[line.itemId] = el; }}
                          style={[styles.slipPrice, styles.stockQty, styles.stockRate]}
                          keyboardType="decimal-pad"
                          accessibilityLabel={t('bill.rateOfLine', { n: index + 1 })}
                          value={rateBox[line.itemId] ?? (line.rate > 0 ? rateText(line.rate) : '')}
                          placeholder={t('bill.rate')}
                          placeholderTextColor={C.faint}
                          onChangeText={(text) => onRate(index, line.itemId, text)}
                          returnKeyType="next"
                          blurOnSubmit={false}
                          onSubmitEditing={() => submitRate(line.itemId)}
                          onFocus={() => {
                            setTakeEnter(true);
                            snapLine(line);
                            shop.lineBox(true);
                            focusRow(line.itemId);
                            setView('items');
                            calcBus.setTarget((text) => onRate(index, line.itemId, text));
                          }}
                          onBlur={() => {
                            blurRow();
                            shop.lineBox(false);
                            setTakeEnter(false);
                            setRateBox((prev) => { const { [line.itemId]: _d, ...rest } = prev; return rest; });
                          }}
                        />
                      </>
                    </View>
                    {unitMenu === line.itemId ? (
                      <View style={[styles.stockList, styles.stockChips, styles.stockUnitMenu]}>
                        {stock.unitsFor(line).map((u, at) => {
                          const label = (shop.lang === 'kn' && u.labelKn) || u.label || u.code;
                          return (
                            <Pressable
                              key={u.code}
                              style={[styles.stockChip, toneStyle(stock.unitsFor(line), u.code), at === unitHi && styles.stockChipOn]}
                              accessibilityState={{ selected: u.code === line.unit }}
                              onPress={() => {
                                clearTyped(line.itemId);
                                stock.changeUnit(index, line, u);
                                setUnitMenu(null);
                              }}
                            >
                              <Text style={[styles.stockChipText, toneText(stock.unitsFor(line), u.code)]}>{label + ' ₹' + money(u.price)}</Text>
                            </Pressable>
                          );
                        })}
                        {/* Always there: a count of anything, for an item stock does not know. */}
                        <Pressable
                          style={[styles.stockChip, toneStyle([], FALLBACK_UNIT), unitHi === stock.unitsFor(line).length && styles.stockChipOn]}
                          accessibilityState={{ selected: (line.unit || FALLBACK_UNIT) === FALLBACK_UNIT }}
                          onPress={() => {
                            stock.chooseNos(index, line);
                            setUnitMenu(null);
                          }}
                        >
                          <Text style={[styles.stockChipText, toneText([], FALLBACK_UNIT)]}>{FALLBACK_UNIT}</Text>
                        </Pressable>
                      </View>
                    ) : null}
                    {stock.openFor === line.itemId ? (
                      /* A list of its own height at most, scrolling inside: a search with many matches
                         and many units used to push the whole slip down off the screen. */
                      <ScrollView
                        ref={stockListRef}
                        style={[styles.stockList, { maxHeight: stockListMax }]}
                        nestedScrollEnabled
                        keyboardShouldPersistTaps="handled"
                        accessibilityLabel={t('stock.matches')}
                      >
                        {stock.items.map((item, at) => (
                          <Fragment key={item.id}>
                          <View
                            style={[styles.stockItem, at === stock.highlight && styles.stockItemOn]}
                            onLayout={(e) => { stockItemY.current[at] = e.nativeEvent.layout.y; }}
                          >
                            {/* The item itself: a tap puts it on in stock's selling unit. */}
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={t('stock.pickItem', { name: lineName(item, shop.lang) })}
                              onPress={() => {
                                clearTyped(line.itemId);
                                stock.pickItem(index, line, item);
                              }}
                            >
                              <Text style={styles.stockName} numberOfLines={3}>
                                {item.nameKn && item.nameEn && item.nameKn !== item.nameEn
                                  ? lineName(item, shop.lang) + ' · ' + lineName(item, shop.lang === 'kn' ? 'en' : 'kn')
                                  : item.nameKn || item.nameEn}
                                {matchedLabel(item, shop.lang) ? ' · ' + matchedLabel(item, shop.lang) : ''}
                              </Text>
                            </Pressable>
                            <View style={styles.stockChips}>
                              {item.units.map((u) => {
                                const label = (shop.lang === 'kn' && u.labelKn) || u.label || u.code;
                                return (
                                  <Pressable
                                    key={u.code}
                                    style={[styles.stockChip, toneStyle(item.units, u.code, item.sellUnit)]}
                                    accessibilityLabel={t('stock.pick', {
                                      name: lineName(item, shop.lang), unit: label, price: money(u.price),
                                    })}
                                    onPress={() => {
                                      clearTyped(line.itemId);
                                      stock.pick(index, line, item, u);
                                    }}
                                  >
                                    <Text style={[styles.stockChipText, toneText(item.units, u.code, item.sellUnit)]}>{label + ' ₹' + money(u.price)}</Text>
                                  </Pressable>
                                );
                              })}
                            </View>

                          </View>
                          </Fragment>
                        ))}
                      </ScrollView>
                    ) : null}
                    {stock.noteFor(line) ? (
                      <Text style={styles.priceNote}>{priceNote(line)}</Text>
                    ) : null}
                    {/* What the line's quantity costs the shop: 10 kg of rava at 40.40 is 404 (build 102). */}
                    {stock.costFor(line) != null ? (
                      <Text style={styles.costNote}>{t('bill.cost', { cost: money(round2(stock.costFor(line)! * (line.qty > 0 ? line.qty : 1))) })}</Text>
                    ) : null}
                    {stock.warnFor(line) ? (
                      <Text style={styles.stockWarn}>
                        {stock.warnFor(line) === 'below' ? t('stock.warnBelow') : t('stock.warnAbove')}
                      </Text>
                    ) : null}
                    </View>
                  )}
                </View>

                {/* The eraser, right beside the writing it rubs out: the pen goes from the strip to
                    it and back without crossing the price. Pressed again, or writing on another
                    line, and it is a pen again; it lets go by itself once the line is empty. */}
                {isWriting ? (
                  <Pressable
                    style={[styles.colIcon, erasing === line.itemId && styles.eraserOn]}
                    disabled={!lineHasInk(line) && erasing !== line.itemId}
                    accessibilityLabel={t('bill.eraseLine', { n: index + 1 })}
                    accessibilityState={{ selected: erasing === line.itemId }}
                    onPress={() => setErasing((e) => (e === line.itemId ? null : line.itemId))}
                  >
                    <Text style={[styles.slipUndo, !lineHasInk(line) && erasing !== line.itemId && styles.slipRemoveOff]}>🧽</Text>
                  </Pressable>
                ) : null}
                {/* A new line to write on for this same item, under the one there. Up to two. */}
                {isWriting ? (
                  <Pressable
                    style={styles.colIcon}
                    disabled={(line.moreInk ?? []).length >= 2}
                    accessibilityLabel={t('bill.addStrip', { n: index + 1 })}
                    onPress={() => shop.addLineStrip(index)}
                  >
                    <Text style={[styles.slipUndo, (line.moreInk ?? []).length >= 2 && styles.slipRemoveOff]}>↵</Text>
                  </Pressable>
                ) : null}
                </View>

                <View style={compact ? styles.slipRowBottom : styles.slipRowWideRight}>
                {/* The heading for this column lives up in the header row when there is space for
                    it; in the stacked layout the box has moved down here, so its name comes with
                    it rather than pointing at the writing strip. */}
                {compact ? <Text style={styles.slipPriceTag}>{t('bill.price')}</Text> : null}
                <View style={styles.colPrice}>
                <TextInput
                  ref={(el) => { prices.current[line.itemId] = el; }}
                  // Light red while the line has something on it but no price yet (build 101).
                  style={[styles.slipPrice, !blank && !(line.rate > 0) && !(priceText[line.itemId] ?? '').trim() && styles.priceMissing]}
                  keyboardType="decimal-pad"
                  placeholder="—"
                  placeholderTextColor={C.faint}
                  accessibilityLabel={t('bill.priceOfLine', { n: index + 1 })}
                  value={priceText[line.itemId] ?? (line.rate > 0 ? money(roundedLineAmount(line.qty, line.rate, shop.settings.roundTo ?? 0)) : '')}
                  onChangeText={(text) => onPrice(index, line.itemId, text)}
                  returnKeyType="next"
                  // Without this the keyboard closes on the way past, and the next field has to
                  // raise it again -- a flicker on every single line.
                  blurOnSubmit={false}
                  onSubmitEditing={() => submitPrice(index)}
                  onFocus={() => {
                    focusRow(line.itemId); setView('items'); setTakeEnter(true); snapLine(line); shop.lineBox(true);
                    calcBus.setTarget((text) => onPrice(index, line.itemId, text));
                  }}
                  // The line is done; bring the fresh blank one into view.
                  // Leaving a field never moves the page. It used to turn to the newest line,
                  // which meant tapping out at line 27 and dragging up towards line 2 was
                  // undone under the shopkeeper's finger about eighty milliseconds later.
                  // Leaving the box shows the total worked out from the rate again, so a
                  // later change of quantity is seen at once.
                  onBlur={() => {
                    blurRow();
                    shop.lineBox(false);
                    setTakeEnter(false);
                    setPriceText((prev) => { const { [line.itemId]: _d, ...rest } = prev; return rest; });
                  }}
                />
                {/* The box is the line total; the rate it comes from sits small underneath. */}
                {isWriting && line.rate > 0 && line.qty !== 1 ? (
                  <Text style={styles.lineAmount} numberOfLines={1} adjustsFontSizeToFit>
                    {t('bill.each', { rate: rateText(line.rate) })}
                  </Text>
                ) : null}
                </View>

                {/* Swaps this one line between writing and typing, and says which way it will go. */}
                <Pressable
                  style={styles.colIcon}
                  accessibilityLabel={
                    isWriting ? t('bill.typeLine', { n: index + 1 })
                      : t('bill.handwriteLine', { n: index + 1 })
                  }
                  onPress={() => {
                    // To the pen: the cursor leaves whichever box it was in, or the writing went there
                    // (build 119; a tap here does not take it out by itself).
                    if (!isWriting) Keyboard.dismiss();
                    setWriting((w) => ({ ...w, [line.itemId]: !isWriting }));
                  }}
                >
                  <Text style={styles.slipUndo}>{isWriting ? '⌨' : '✎'}</Text>
                </Pressable>

                <Pressable
                  style={styles.colIcon}
                  disabled={blank}
                  accessibilityLabel={t('bill.clearLine', { n: index + 1 })}
                  onPress={() => shop.removeLine(index)}
                >
                  <Text style={[styles.slipRemove, blank && styles.slipRemoveOff]}>×</Text>
                </Pressable>
                </View>
              </View>
            );
          })}
          {!shop.quotationMode && shop.cart.some(lineHasSomething) ? (
            /*
             * The payment details as rows of the list itself (the shop's drawing, build 117), the
             * figures under PRICE: today's total, the old balance with its date and the total as
             * they are; Cash, Digital and Remaining change one another after ✏️. After the blank
             * line, so the line being written never moves under the pen. A walk-in bill has them too
             * (build 121): it is paid in full, so only how it was paid is asked.
             */
            <View
              style={styles.sumBlock}
              onLayout={(e) => { sumAt.current = { y: e.nativeEvent.layout.y, h: e.nativeEvent.layout.height }; }}
            >
              {isRegular ? (
                <SumLine label={t('sum.today')}>
                  <Text style={styles.sumValue}>{money(shop.cartTotal)}</Text>
                </SumLine>
              ) : null}
              {isRegular && walkIn > 0 ? (
                <SumLine
                  label={t('sum.old') + (shop.customerBalanceAt ? ' · ' + dateStamp(shop.customerBalanceAt) : '')}
                  out={oldOut}
                  chip={(
                    <RowChip label={oldOut ? t('sum.putOld') : t('sum.takeOld')} say={oldOut ? t('sum.putOldSay') : t('sum.takeOldSay')}
                      plain={!oldOut} onPress={onOldBalance} />
                  )}
                >
                  <Text style={[styles.sumValue, oldOut && styles.sumOut]}>{money(walkIn)}</Text>
                </SumLine>
              ) : null}
              {advance > 0 ? (
                <SumLine label={t('sum.advance')}>
                  <Text style={styles.sumValue}>{'-' + money(advance)}</Text>
                </SumLine>
              ) : null}
              <SumLine label={t('sum.grand')} strong>
                <Text style={[styles.sumValue, styles.sumGrand]}>{money(sumGrand)}</Text>
              </SumLine>
              <SumLine
                label={t('sum.cash')}
                chip={sumEdit ? <RowChip label={t('sum.full')} say={t('sum.cash') + ': ' + t('sum.full')} onPress={() => onPayFull('cash')} /> : null}
                side={(
                  <Pressable
                    style={[styles.sumEditBtn, sumEdit && styles.iconToggleOn]}
                    onPress={() => { setSumEdit(!sumEdit); setPayText(null); }}
                    accessibilityRole="switch"
                    accessibilityState={{ checked: sumEdit }}
                    accessibilityLabel={sumEdit ? t('sum.done') : t('sum.edit')}
                  >
                    <Text style={styles.sumEditText}>{sumEdit ? '✓' : '✏️'}</Text>
                  </Pressable>
                )}
              >
                {sumEdit ? (
                  <TextInput
                    style={[styles.sumInput, payText?.box === 'cash' && payText.bad && styles.priceMissing]}
                    keyboardType="decimal-pad"
                    value={payShown('cash')}
                    placeholder="0"
                    placeholderTextColor={C.faint}
                    selectTextOnFocus
                    accessibilityLabel={t('sum.cash')}
                    onChangeText={(v) => onPayTyped('cash', v)}
                    onBlur={() => onPayLeft('cash')}
                  />
                ) : (
                  <Text style={styles.sumValue}>{money(pay.cash)}</Text>
                )}
              </SumLine>
              <SumLine
                label={t('sum.digital')}
                chip={sumEdit ? <RowChip label={t('sum.full')} say={t('sum.digital') + ': ' + t('sum.full')} onPress={() => onPayFull('digital')} /> : null}
              >
                {sumEdit ? (
                  <TextInput
                    style={[styles.sumInput, payText?.box === 'digital' && payText.bad && styles.priceMissing]}
                    keyboardType="decimal-pad"
                    value={payShown('digital')}
                    placeholder="0"
                    placeholderTextColor={C.faint}
                    selectTextOnFocus
                    accessibilityLabel={t('sum.digital')}
                    onChangeText={(v) => onPayTyped('digital', v)}
                    onBlur={() => onPayLeft('digital')}
                  />
                ) : (
                  <Text style={styles.sumValue}>{money(pay.digital)}</Text>
                )}
              </SumLine>
              {isRegular ? (
                /* The old balance left out: what is left of this bill alone. */
                <SumLine label={oldOut ? t('sum.billLeft') : t('sum.left')} strong>
                  {sumEdit ? (
                    <TextInput
                      style={[styles.sumInput, payText?.box === 'left' && payText.bad && styles.priceMissing]}
                      // The number pad with its minus key (money ahead is "-50"). Android knows no
                      // "numbers-and-punctuation" and opened the whole keyboard for it (build 123).
                      keyboardType="numeric"
                      value={payShown('left')}
                      selectTextOnFocus
                      accessibilityLabel={oldOut ? t('sum.billLeft') : t('sum.left')}
                      onChangeText={(v) => onPayTyped('left', v)}
                      onBlur={() => onPayLeft('left')}
                    />
                  ) : (
                    <Text style={[styles.sumValue, styles.sumLeft]}>{money(oldOut ? pay.left : balanceAfter)}</Text>
                  )}
                </SumLine>
              ) : null}
            </View>
          ) : null}
          </ScrollView>
          <ScrollPad scrollTo={padScroll} offset={padOffset} max={padMax} />
          </View>

        </View>

      {calcOn && view === 'items' ? (
        <CalcPad
          key={calcPadKey}
          terms={calcDone.map(calcTermOf)} total={shop.cartTotal} onAdd={calcAdd} onUndo={calcUndo} onClearAll={calcClearAll}
          onType={calcType} onLeave={calcLeave}
          onPrint={() => setCalcPrintAsk((n) => n + 1)} printing={printer.busy || saving} t={t}
        />
      ) : null}
      <View style={styles.foot}>
        {view === 'items' ? (
          /* Nothing here commits anything, so a resting palm has nothing to press. */
          <View style={styles.itemsBar}>
            <View style={styles.itemsTotal}>
              <Text style={styles.totalLabel}>{t('bill.total')}</Text>
              <Text style={styles.totalValue}>{money(grandTotal)}</Text>
            </View>
            <Button
              label={t('bill.details') + ' ›'}
              style={{ flex: 1, maxWidth: 260 }}
              onPress={() => setView('details')}
            />
          </View>
        ) : (
          <>
        <View style={styles.footHead}>
          <Pressable onPress={() => setView('items')} hitSlop={8}>
            <Text style={styles.backToItems}>{'‹ ' + t('bill.backToItems')}</Text>
          </Pressable>
          {hasSomething ? (
            <Pressable onPress={shop.clearCart}>
              <Text style={styles.clear}>{t('bill.clear')}</Text>
            </Pressable>
          ) : null}
        </View>

        {/* A quotation (📄 in the buttons below) says so here. */}
        {shop.quotationMode ? (
          <Text style={styles.payLabel}>
            {shop.editingQuotation != null ? t('bill.editingQuote', { no: shop.editingQuotation }) : t('bill.quotationOn')}
          </Text>
        ) : null}
        {shop.editing ? (
          <View style={{ marginBottom: 8 }}>
            <Text style={styles.payLabel}>{t('bill.editing', { no: shop.editing.no })}</Text>
            {/* The bill's date, for one written on the wrong day or entered late: a calendar
                and a clock (build 105). */}
            <View style={{ marginTop: 6 }}>
              <DateTimeField
                label={t('bill.editDate')}
                value={shop.editing.dateText ?? dayInput(new Date(shop.editing.at))}
                t={t}
                onChange={(text) => shop.setEditDate(text)}
              />
            </View>
            {!editedBillDate(shop.editing.at, shop.editing.dateText).ok ? (
              <Text style={[styles.payLabel, { color: C.danger }]}>{t('bill.editDateBad')}</Text>
            ) : null}
          </View>
        ) : null}
        {shop.fromQuotation != null && !shop.quotationMode ? (
          <Text style={styles.payLabel}>{t('bill.fromQuotation', { no: shop.fromQuotation })}</Text>
        ) : null}
        {/* The bill's own note, for a walk-in too: a cash sale is exactly
            the one that needs "to be collected Friday" written on it. */}
        <View style={styles.noteBox}>
          <Text style={styles.payLabel}>{t('bill.note')}</Text>
          <TextInput
            style={styles.payInput}
            value={shop.note}
            maxLength={200}
            placeholder={t('bill.notePlaceholder')}
            placeholderTextColor={C.faint}
            onChangeText={shop.setNote}
          />
        </View>
        {/* Only the customer's copy loses the names (👁️ below); this screen keeps showing them. */}
        {shop.hideNames ? <Text style={styles.hiddenTag}>{t('bill.namesHidden')}</Text> : null}

        {/* Without this line a TOTAL larger than the lines above has nothing explaining it. */}
        {carried > 0 ? (
          <View style={styles.carriedRow}>
            <Text style={styles.carriedLabel}>
              {t('bill.oldBalance')}
              {shop.customerBalanceAt ? '  ' + dateStamp(shop.customerBalanceAt) : ''}
            </Text>
            <Text style={styles.carriedValue}>{money(carried)}</Text>
          </View>
        ) : null}
        {/* Paid ahead: it comes off, so TOTAL is what is left to pay. */}
        {advance > 0 ? (
          <View style={styles.carriedRow}>
            <Text style={styles.carriedLabel}>{t('bill.advance')}</Text>
            <Text style={styles.carriedValue}>-{money(advance)}</Text>
          </View>
        ) : null}

        {/* What rounding moved the lines by, so the TOTAL under it still adds up. */}
        {shop.cartRoundOff !== 0 ? (
          <View style={styles.carriedRow}>
            <Text style={styles.carriedLabel}>{t('bill.roundOff')}</Text>
            <Text style={styles.carriedValue}>
              {(shop.cartRoundOff > 0 ? '+' : '') + money(shop.cartRoundOff)}
            </Text>
          </View>
        ) : null}

        <View style={styles.totalRow}>
          <Text style={styles.totalLabel}>{t('bill.total')}</Text>
          <Text style={styles.totalValue}>{money(grandTotal)}</Text>
        </View>

        <View style={styles.actions}>
          {/* Build 115: no Preview button -- Print shows the bill first. Its room holds the two
              switches the shop uses most: 📄 quotation, 👁️ item descriptions on the paper. */}
          {shop.quoteOnly ? null : (
            <Pressable
              style={[styles.iconToggle, shop.quotationMode && styles.iconToggleOn]}
              onPress={() => shop.setQuotationMode(!shop.quotationMode)}
              accessibilityRole="switch"
              accessibilityState={{ checked: shop.quotationMode }}
              accessibilityLabel={t('bill.quotation')}
            >
              <Text style={styles.iconToggleText}>📄</Text>
            </Pressable>
          )}
          <Pressable
            style={[styles.iconToggle, shop.hideNames && styles.iconToggleOn]}
            onPress={() => shop.setHideNames(!shop.hideNames)}
            accessibilityRole="switch"
            accessibilityState={{ checked: shop.hideNames }}
            accessibilityLabel={t('bill.hideNames')}
          >
            <Text style={[styles.iconToggleText, shop.hideNames && styles.iconStruck]}>👁️</Text>
          </Pressable>
          {/* The bill written down without going to paper. The icons sit beside the words
              rather than inside them, so Kannada keeps its own label. */}
          <Button
            label={'📂 ' + t('common.save')}
            tone="plain"
            disabled={!hasSomething || saving}
            style={{ flex: 1 }}
            onPress={() => void onSave()}
          />
          {/* Print shows the bill first; Print bill at the foot of it sends it (build 111). */}
          <Button
            label={'🖨️ ' + (printer.busy ? t('bill.printing') : t('bill.print'))}
            disabled={!hasSomething || printer.busy || saving}
            style={{ flex: 1.4 }}
            onPress={() => setPreview(draft())}
          />
        </View>
          </>
        )}
      </View>

      <Dialog
        visible={closing != null}
        title={t('bill.closeBill')}
        onClose={() => setClosing(null)}
        footer={
          <>
            <Button label={t('common.cancel')} tone="plain" onPress={() => setClosing(null)} style={{ flex: 1 }} />
            <Button
              label={t('bill.closeBill')}
              tone="danger"
              onPress={() => {
                if (closing) shop.closeBill(closing);
                setClosing(null);
              }}
              style={{ flex: 1 }}
            />
          </>
        }
      >
        <Text style={styles.offline}>{t('bill.closeBillAsk')}</Text>
      </Dialog>

      <Dialog
        visible={preview != null}
        title={t('bill.receiptPreview')}
        onClose={() => setPreview(null)}
        footer={
          <>
            <Button label={t('common.close')} tone="plain" onPress={() => setPreview(null)} style={{ flex: 1 }} />
            <Button
              label={'🖨️ ' + (printer.busy ? t('bill.printing') : t('bill.printBill'))}
              disabled={!hasSomething || printer.busy || saving}
              onPress={() => { setPreview(null); void onPrint(); }}
              style={{ flex: 1.6 }}
            />
          </>
        }
      >
        {preview ? <ReceiptView doc={buildReceipt(preview, shop.settings, shop.receiptLabels)} /> : null}
        <Text style={styles.provisional}>{t('bill.provisional')}</Text>
      </Dialog>

      {/* Bills open on other devices (build 111): the list, or one of them as it would print. */}
      <Dialog
        visible={liveOpen}
        title={t('live.title')}
        onClose={() => { setLiveOpen(false); setLiveView(null); }}
        footer={liveView ? (
          <>
            <Button label={t('live.back')} tone="plain" onPress={() => setLiveView(null)} style={{ flex: 1 }} />
            <Button label={t('live.take')} onPress={() => void takeLive(liveView)} style={{ flex: 1.4 }} />
          </>
        ) : (
          <Button label={t('common.close')} tone="plain" onPress={() => setLiveOpen(false)} style={{ flex: 1 }} />
        )}
      >
        {liveView ? (
          <>
            <Text style={styles.payLabel}>{liveView.deviceName + ' · ' + liveWho(liveView) + ' · ' + liveAgo(liveView)}</Text>
            <ReceiptView doc={buildReceipt(liveDraftBill(liveView, (shop.bills[0]?.no ?? 0) + 1), shop.settings, shop.receiptLabels)} />
          </>
        ) : (
          <>
            <Text style={styles.offline}>{t('live.hint')}</Text>
            {live.others.length === 0 ? <Text style={styles.payLabel}>{t('live.none')}</Text> : null}
            {live.others.map((e) => (
              <View key={e.draftId} style={styles.liveRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.liveName} numberOfLines={1}>{e.deviceName + ' · ' + liveWho(e)}</Text>
                  <Text style={styles.payLabel}>
                    {t('live.items', { n: e.draft.lines.length }) + ' · ' + money(e.total) + ' · ' + liveAgo(e)}
                  </Text>
                </View>
                <Button label={t('live.view')} tone="plain" onPress={() => setLiveView(e)} />
                <Button label={t('live.take')} onPress={() => void takeLive(e)} />
              </View>
            ))}
          </>
        )}
      </Dialog>

      {/* The camera as a scanner (build 105): each code goes the Bluetooth scanner's way. */}
      <CameraScan
        visible={camOpen}
        onCode={(code) => onScan.current(code)}
        onClose={() => setCamOpen(false)}
        note={scanNote}
        onQty={camQty}
        units={camLine ? stock.unitsFor(camLine) : undefined}
        unit={camLine?.unit}
        onUnit={camUnit}
        t={t}
      />

      <Dialog
        visible={keysOpen}
        title={t('keys.title')}
        onClose={() => setKeysOpen(false)}
        footer={<Button label={t('common.close')} tone="plain" onPress={() => setKeysOpen(false)} style={{ flex: 1 }} />}
      >
        {SHORTCUTS.map((k) => (
          <View key={k.chord} style={styles.keyRow}>
            <Text style={styles.keyChord}>{k.chord}</Text>
            <Text style={styles.keyLabel}>{t(k.labelKey)}</Text>
          </View>
        ))}
        <View style={styles.keyRow}>
          <Text style={styles.keyChord}>↑ ↓</Text>
          <Text style={styles.keyLabel}>{t('keys.arrows')}</Text>
        </View>
        <Text style={styles.provisional}>{t('keys.lineNote')}</Text>
      </Dialog>
    </View>
  );
}

/** The slot beside each writing strip for an added strip's × -- outside the writing. */
const MORE_SLOT = 26;
/**
 * How much longer the strip is than the paper's own shape, at the shop's asking for more room
 * to write. A line written right to its end prints this much smaller to fit the column; a
 * usual line does not reach that far and prints as written.
 */
const STRIP_LONG = 1.3;

/** A unit chip in its colour (build 117): the default unit yellow, smaller lighter, bigger brighter. */
function toneStyle(units: readonly { code: string; price: number }[], code: string, sell?: string) {
  const tone = unitTone(units, code, sell);
  return { backgroundColor: tone.bg, borderColor: tone.border };
}
function toneText(units: readonly { code: string; price: number }[], code: string, sell?: string) {
  return { color: unitTone(units, code, sell).ink };
}

/** One row of the payment details, laid out like an item row so its figure sits under PRICE. */
function SumLine({ label, strong, out, chip, side, children }: {
  label: string; strong?: boolean; out?: boolean; chip?: ReactNode; side?: ReactNode; children: ReactNode;
}) {
  // A phone has no room for the empty columns under NO. and the tick box: the words get it.
  const narrow = useWindowDimensions().width < 600;
  return (
    <View style={[styles.sumLine, strong && styles.sumLineStrong]}>
      {narrow ? null : <><View style={styles.colNo} /><View style={styles.colTick} /></>}
      <Text style={[styles.sumName, strong && styles.sumNameStrong, out && styles.sumOut]} numberOfLines={2}>{label}</Text>
      {chip ?? null}
      <View style={styles.colPrice}>{children}</View>
      <View style={styles.colIcon}>{side ?? null}</View>
      <View style={styles.colIcon} />
    </View>
  );
}

/**
 * A button on a payment row: "Full" beside Cash or Digital (all that is asked, paid that one way), and
 * Add or Remove beside the old balance (build 122).
 */
function RowChip({ label, say, plain, onPress }: { label: string; say: string; plain?: boolean; onPress: () => void }) {
  return (
    <Pressable style={[styles.sumFull, plain && styles.sumPlain]} onPress={onPress} hitSlop={6} accessibilityRole="button" accessibilityLabel={say}>
      <Text style={[styles.sumFullText, plain && styles.sumPlainText]}>{label}</Text>
    </Pressable>
  );
}

/** The list's heading row, and the ticked count in it. */
const SLIP_HEAD_H = 40;
const TICK_COUNT_H = 26;

const styles = StyleSheet.create({
  wrap: { flex: 1, minHeight: 0, backgroundColor: C.bg },
  /* Padding lives here rather than on the wrap, so the totals strip below keeps its full-width
     border instead of being inset from the edges of the screen. */
  top: { paddingHorizontal: 12, paddingTop: 12 },
  tabs: { flexGrow: 0, backgroundColor: C.bg },
  tabsRow: { flexDirection: 'row', alignItems: 'stretch', gap: 6, paddingHorizontal: 12, paddingTop: 8 },
  tab: {
    flexDirection: 'row', alignItems: 'stretch',
    borderWidth: 1, borderColor: C.lineStrong, borderRadius: R.sm, backgroundColor: C.card,
  },
  tabOn: { borderColor: C.accentEdge, backgroundColor: C.accentWash },
  tabFace: { flexDirection: 'row', alignItems: 'center', gap: 7, maxWidth: 180, paddingHorizontal: 10, paddingVertical: 7 },
  tabLabel: { flexShrink: 1, fontSize: 13, fontWeight: '700', color: C.soft },
  tabLabelOn: { color: C.accentDeep },
  tabTotal: { fontSize: 13, fontWeight: '700', color: C.soft, fontVariant: ['tabular-nums'] },
  tabClose: { justifyContent: 'center', paddingRight: 8, paddingLeft: 2 },
  tabCloseText: { fontSize: 16, color: C.faint },
  tabNew: {
    justifyContent: 'center', borderWidth: 1, borderStyle: 'dashed', borderColor: C.lineStrong,
    borderRadius: R.sm, paddingHorizontal: 11,
  },
  tabNewText: { fontSize: 13, fontWeight: '700', color: C.soft },
  keyRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 5 },
  keyChord: { width: 112, fontSize: 13, fontWeight: '700', color: C.ink },
  keyLabel: { flex: 1, fontSize: 13, color: C.soft },
  savedRow: {
    flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 10,
    backgroundColor: C.accentWash, borderWidth: 1, borderColor: C.accentEdge,
    borderRadius: R.sm, paddingLeft: 12, paddingRight: 10, paddingVertical: 6,
  },
  savedText: { flex: 1, fontSize: 13, fontWeight: '700', color: C.accentDeep },
  savedButton: { minHeight: 38 },
  savedDismiss: { fontSize: 20, color: C.accentDeep, paddingHorizontal: 4 },
  /* Side by side once there is room: the slip on the left, the total parked on the right. */
  selectAll: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 10 },
  selectAllText: { fontSize: 15, color: C.soft },
  /* The given tick, before the description where the shop's own drawing put it. */
  tick: {
    width: 30, height: 30, borderRadius: R.sm, borderWidth: 1, borderColor: C.lineStrong,
    alignItems: 'center', justifyContent: 'center', backgroundColor: C.card, marginRight: 6,
  },
  tickOn: { borderColor: C.accentEdge, backgroundColor: C.accentWash },
  // In the header: as tall as its words, so the header row stays the height it was.
  // The outer width matches the row's tick (30 + 6), so it stays over that column.
  tickHead: { width: 16, height: 16, marginLeft: 7, marginRight: 13 },
  tickHeadText: { fontSize: 11, lineHeight: 13 },
  slipHeadItem: { flex: 1, height: SLIP_HEAD_H, justifyContent: 'center' },
  tickCount: {
    position: 'absolute', left: 0, top: (SLIP_HEAD_H - TICK_COUNT_H) / 2, height: TICK_COUNT_H, lineHeight: TICK_COUNT_H - 6,
    fontSize: 14, fontWeight: '800', color: C.ink, fontVariant: ['tabular-nums'],
    paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden',
    backgroundColor: C.card, borderWidth: 1, borderColor: C.lineStrong,
  },
  tickCountAll: { color: C.accentDeep, borderColor: C.accentEdge, backgroundColor: C.accentWash },
  tickText: { fontSize: 17, color: C.faint },
  tickTextOn: { color: C.accentDeep, fontWeight: '700' },
  /* The typed description. Same height as the writing strip's baseline so a mixed bill does not
     look like two different slips stacked together. */
  slipName: {
    // A floor on its width: the quantity, unit and rate beside it must never squeeze it to nothing.
    flex: 1, minWidth: 120, minHeight: 44, fontSize: 19, color: C.ink, paddingHorizontal: 8,
    borderBottomWidth: 1, borderColor: C.line,
  },
  sheet: { flex: 1, minHeight: 0 },
  sheetRow: { flex: 1, minHeight: 0, flexDirection: 'row', gap: 4, paddingHorizontal: 4 },
  /* flexGrow so the sheet fills its half even when the slip is one line long -- without it the
     whole screen collapsed to the height of its contents and the footer rode up under the
     header. */
  sheetContent: { paddingBottom: 8 },
  offline: { ...TYPE.hint, color: C.gold, marginBottom: 8 },

  /* A ruled sheet, because that is what it replaces. */
  slip: {
    // The card fills what is left between the customer strip and the totals; the rows inside it
    // are what scroll.
    flex: 1,
    minHeight: 0,
    marginHorizontal: 12,
    marginBottom: 12,
    backgroundColor: C.paper,
    borderWidth: 1,
    borderColor: C.lineStrong,
    borderRadius: R.md,
    overflow: 'hidden',
    ...shadow(1),
  },
  slipHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    // One height whatever is in it (the shop's asking, build 122): it grew when the count came.
    height: SLIP_HEAD_H,
    backgroundColor: C.well,
    borderBottomWidth: 1,
    borderColor: C.lineStrong,
  },
  slipHeadText: { ...TYPE.label, fontSize: 10 },
  slipHeadNo: { textAlign: 'center' },
  /* Sits to the left of the price box on the stacked layout, where the header cannot reach. */
  slipPriceTag: { ...TYPE.label, fontSize: 10, alignSelf: 'center' },
  colNo: { width: 22 },
  /** Matches styles.tick, width and margin both, so the header tracks the row. */
  colTick: { width: 30, marginRight: 6 },
  colPrice: { width: 92 },
  lineAmount: { fontSize: 11, color: C.soft, textAlign: 'right', marginTop: 2 },
  colIcon: { width: 34, alignItems: 'center', justifyContent: 'center' },

  slipLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    // Room between cells, so two strips never read as one: 14 rather than 9, which the shop
    // still found cramped, and the stronger rule below so the boundary is plain at a glance.
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderColor: C.lineStrong,
  },
  /* Two stacked halves instead of one line, so the writing can have the full width. */
  slipLineCompact: { flexDirection: 'column', alignItems: 'stretch', gap: 2, paddingVertical: 14 },
  /* On a wide row the two halves behave as the old single row did: the left one takes the
     slack so the writing keeps it, the right one is only as wide as its buttons. Giving both
     flex: 1 would split the row down the middle and halve the strip. */
  slipRowWideLeft: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
  slipRowWideRight: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  slipRowTop: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  slipRowBottom: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 8 },
  slipNo: { fontSize: 15, color: C.soft, textAlign: 'center' },
  slipWrite: { flex: 1, justifyContent: 'center' },
  moreStrip: { marginTop: 3 },
  stripRow: { flexDirection: 'row', alignItems: 'center' },
  moreSlot: { width: MORE_SLOT, alignItems: 'center', justifyContent: 'center', alignSelf: 'stretch' },
  eraserOn: { backgroundColor: C.accentWash, borderRadius: R.sm },
  slipPrice: {
    minHeight: 46,
    paddingHorizontal: 10,
    paddingVertical: 8,
    textAlign: 'right',
    fontSize: 20,
    fontWeight: '700',
    color: C.ink,
    backgroundColor: C.card,
    borderWidth: 1,
    borderColor: C.line,
    borderRadius: R.sm,
  },
  /* Undo takes back the last stroke; the cross removes the whole line. Kept apart because one is
     recoverable and the other is not. */
  slipUndo: { fontSize: 19, color: C.accent },
  slipRemove: { fontSize: 20, color: C.faint },
  slipRemoveOff: { opacity: 0.25 },
  /* A line left off the printout: still on the bill, quieter. */
  slipHidden: { opacity: 0.4 },
  hiddenTag: { fontSize: 10, color: C.soft },

  /* The stock app's suggestions under a typed name, and the quantity of a picked line. Quiet on
     purpose: they help the typing and must not compete with the slip. */
  stockQty: { width: 64, minHeight: 40, paddingVertical: 6, marginLeft: 6 },
  stockRate: { width: 84 },
  printerChip: { flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: 320 },
  modeSwitch: { flexDirection: 'row', borderWidth: 1, borderColor: C.line, borderRadius: 999, overflow: 'hidden', alignSelf: 'center', marginLeft: 6 },
  modeOpt: { paddingHorizontal: 10, paddingVertical: 6 },
  modeOptOn: { backgroundColor: C.accent },
  modeOptTextOn: { color: C.accentInk, fontWeight: '700' },
  printerDot: { width: 10, height: 10, borderRadius: 5 },
  stockUnit: { fontSize: 13, color: C.soft, marginLeft: 6, minWidth: 28 },
  /** The line's unit (build 115): big, in its size's colour. */
  unitBig: {
    fontSize: 16, fontWeight: '800', marginLeft: 6, minWidth: 44, textAlign: 'center', overflow: 'hidden',
    paddingHorizontal: 10, paddingVertical: 7, borderRadius: R.sm, borderWidth: 1,
  },
  /** 📄 and 👁️ in Bill details, ✏️ on the summary (build 115). */
  iconToggle: {
    minWidth: 52, height: 48, borderRadius: R.sm, borderWidth: 1, borderColor: C.lineStrong,
    backgroundColor: C.card, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 8,
  },
  iconToggleOn: { backgroundColor: C.accentWash, borderColor: C.accent, borderWidth: 2 },
  iconToggleText: { fontSize: 22 },
  iconStruck: { opacity: 0.45 },
  /** The payment details as rows of the list (build 117), each laid out like an item row. */
  sumBlock: { borderTopWidth: 2, borderColor: C.lineStrong, backgroundColor: C.well },
  sumLine: {
    flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, paddingVertical: 8,
    minHeight: 58, borderBottomWidth: 1, borderColor: C.line,
  },
  sumLineStrong: { backgroundColor: C.card },
  sumName: { flex: 1, fontSize: 17, fontWeight: '600', color: C.ink },
  sumNameStrong: { fontWeight: '800' },
  sumValue: { fontSize: 19, fontWeight: '800', color: C.ink, textAlign: 'right', paddingHorizontal: 10 },
  sumGrand: { color: C.accentDeep },
  sumLeft: { color: C.danger },
  sumInput: {
    backgroundColor: C.card, borderWidth: 2, borderColor: C.accent, borderRadius: R.sm, textAlign: 'right',
    paddingHorizontal: 10, paddingVertical: 6, fontSize: 19, fontWeight: '800', color: C.ink, minHeight: 44,
  },
  sumEditBtn: {
    width: 34, height: 40, alignItems: 'center', justifyContent: 'center',
    borderRadius: R.sm, borderWidth: 1, borderColor: C.line, backgroundColor: C.card,
  },
  sumEditText: { fontSize: 18 },
  sumFull: {
    paddingHorizontal: 12, paddingVertical: 9, borderRadius: R.sm, borderWidth: 1,
    borderColor: C.accentEdge, backgroundColor: C.accentWash,
  },
  sumFullText: { fontSize: 14, fontWeight: '700', color: C.accentDeep },
  sumPlain: { borderColor: C.lineStrong, backgroundColor: C.card },
  sumPlainText: { color: C.soft },
  sumOut: { color: C.faint, textDecorationLine: 'line-through' },
  stockList: {
    marginTop: 4, backgroundColor: C.card, borderWidth: 1, borderColor: C.line,
    borderRadius: R.md, ...shadow(2),
  },
  stockItem: { paddingHorizontal: 10, paddingVertical: 7, borderBottomWidth: 1, borderColor: C.line },
  liveRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 10, borderBottomWidth: 1, borderColor: C.line },
  liveName: { fontSize: 16, fontWeight: '700', color: C.ink },
  /* The suggestion the keyboard's arrows are on: the same wash as a ticked line. */
  stockItemOn: { backgroundColor: C.accentWash },
  stockName: { fontSize: 15, color: C.ink, marginBottom: 5 },
  stockChips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  stockChip: {
    borderWidth: 1, borderColor: C.accentEdge, backgroundColor: C.accentWash,
    borderRadius: R.pill, paddingHorizontal: 12, paddingVertical: 7,
  },
  stockChipText: { fontSize: 13, fontWeight: '700', color: C.accentDeep },
  /** The chip Left and Right are on (build 67): a thick edge, so it keeps its unit's own colour (build 118). */
  stockChipOn: { borderColor: C.ink, borderWidth: 3, paddingHorizontal: 10, paddingVertical: 5 },
  stockUnitMenu: { padding: 8 },
  stockWarn: { ...TYPE.hint, color: C.gold, marginTop: 2 },
  costNote: { ...TYPE.hint, color: C.soft, marginTop: 2 },
  priceMissing: { backgroundColor: '#fdeceb', borderColor: '#e9a8a0' },
  priceNote: { ...TYPE.hint, color: C.accentDeep, fontWeight: '700', marginTop: 2 },

  foot: {
    backgroundColor: C.card,
    borderTopWidth: 1,
    borderColor: C.line,
    paddingHorizontal: 12,
    paddingTop: 6,
    paddingBottom: 8,
    ...shadow(2),
  },
  footHead: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 },
  footTitle: { ...TYPE.label, letterSpacing: 1.1 },
  clear: { color: C.danger, fontWeight: '700' },

  payLabel: { ...TYPE.label, marginBottom: 4 },
  payInput: {
    backgroundColor: C.card, borderWidth: 1, borderColor: C.lineStrong, borderRadius: R.sm,
    paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, color: C.ink, minHeight: 46,
  },
  noteBox: { marginBottom: 8 },

  carriedRow: {
    flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between',
    paddingBottom: 6,
  },
  carriedLabel: { fontSize: 13, color: C.soft },
  carriedValue: { fontSize: 15, fontWeight: '700', color: C.ink700 },
  totalRow: {
    flexDirection: 'row', justifyContent: 'space-between', alignItems: 'baseline',
    paddingTop: 10, paddingBottom: 10, borderTopWidth: 2, borderColor: C.ink,
  },
  totalLabel: { ...TYPE.label, fontSize: 12, letterSpacing: 1.3 },
  totalValue: { ...TYPE.display },

  actions: { flexDirection: 'row', gap: 10 },
  itemsBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  itemsTotal: { flexShrink: 0 },
  backToItems: { fontSize: 15, fontWeight: '700', color: C.accent },
  provisional: { ...TYPE.hint, textAlign: 'center', marginTop: 8 },
});
