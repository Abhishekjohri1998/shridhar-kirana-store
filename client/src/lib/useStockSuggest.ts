import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FALLBACK_UNIT, bestMatch, lastPriceApplies, lineHasSomething, pickRate, qtyForPrice, qtyUntouched, rateForTotal,
  stockQueryOf, pickUnitOf, unitsSellFirst,
} from '@shridhar/shared';
import type { BillLine, KnownRate, PriceMemory, StockItem, StockUnit } from '@shridhar/shared';
import { api } from './api';
import { useShop } from './useShop';

/** How many suggestions are asked for: enough for every item in a group (build 105). */
const SUGGEST_LIMIT = 40;

/** How long Enter waits for a slow stock before moving on; its answer fills the line when it comes. */
const ENTER_WAIT_MS = 1500;

/**
 * The stock app's help while a line is typed: matching items under the name box, and the rate
 * asked for again when the quantity of a picked item changes.
 *
 * Every answer is stock's. Which items match, and what a quantity slab does to a rate, are
 * decided over there -- the shop asked for the two codebases to stay apart -- so this only asks,
 * waits a beat between keystrokes, and shows what came back. With the link off it does nothing
 * at all and the name box is the plain box it always was.
 *
 * The tablet app keeps an identical copy in mobile/src/lib; change both.
 */
export function useStockSuggest() {
  const shop = useShop();
  const on = shop.stockOn;

  /** The line whose name box is being typed in, and what it says. */
  const [query, setQuery] = useState<{ key: string; q: string } | null>(null);
  /**
   * Stock's suggestions in stock's own order -- best name match first, then what sells most (build
   * 111: no longer grouped under category headings, the shop's asking). This order is the one the
   * list shows, the highlight and the arrow keys count in, and Enter picks from.
   */
  const [items, setItems] = useState<StockItem[]>([]);
  /**
   * Which suggestion Enter takes, shown on the list: the best match for what was typed when the
   * list arrives, then wherever the arrow keys move it. -1 with no list.
   */
  const [highlight, setHighlight] = useState(-1);
  const typedNow = useRef('');
  // The name part of what was typed: "2 kg sugar" is a quantity and "sugar" (stockQueryOf).
  typedNow.current = stockQueryOf(query?.q ?? '').q;
  /** A quantity typed in front of the name, per line, for the pick to use. */
  const typedQty = useRef<Record<string, number>>({});
  useEffect(() => {
    const best = bestMatch(items, typedNow.current);
    setHighlight(best ? items.indexOf(best) : -1);
  }, [items]);

  useEffect(() => {
    const whole = query?.q.trim() ?? '';
    const asked = stockQueryOf(whole);
    const q = asked.q;
    if (query) {
      if (asked.qty) typedQty.current[query.key] = asked.qty;
      else delete typedQty.current[query.key];
    }
    if (!on || q.length < 2) {
      setItems([]);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      const listOf = (r: { items?: StockItem[] }) => (Array.isArray(r.items) ? r.items : []);
      // Room for a whole group (build 105): stock lists every item in it when a group's name is typed.
      api.stockItems(q, SUGGEST_LIMIT)
        // Nothing for the name alone: what was typed, whole, in case the number is the name.
        .then(async (r) => (listOf(r).length || q === whole ? listOf(r) : listOf(await api.stockItems(whole, SUGGEST_LIMIT))))
        .then((list) => { if (alive) { learn(list); setItems(list); } })
        .catch(() => { if (alive) setItems([]); });
    }, 250);
    return () => { alive = false; clearTimeout(timer); };
  }, [on, query]);

  /*
   * What is known about each picked line that the bill itself does not carry: the unit's price
   * range for the warning, stock's own warning from the last quote, and whether the shopkeeper
   * has typed a rate of their own since -- after which re-quoting would overwrite their price.
   */
  const [bounds, setBounds] = useState<Record<string, { min?: number; max?: number }>>({});
  const [quoteWarn, setQuoteWarn] = useState<Record<string, 'below' | 'above' | null>>({});
  const handRate = useRef(new Set<string>());
  /**
   * Each line's pricing generation: bumped by every pick, unit change and applied quote, so a
   * last-price answer that comes back after any of them is stale and dropped (build 67).
   */
  const priceSeq = useRef<Record<string, number>>({});
  const bumpPrice = (key: string) => { priceSeq.current[key] = (priceSeq.current[key] ?? 0) + 1; };
  /*
   * Units by stock's item id, the default selling unit first (build 118). One entry per item, shared
   * by every line of it and renewed by each search, pick, scan and unit menu: kept per line, as
   * before, a line held the units it was picked with, so an item whose selling unit was changed in
   * stock went on showing the old default's colours, and a line that came back after a restart, or
   * from a quotation or another device, had no colour at all.
   */
  const book = useRef(new Map<string, StockUnit[]>());
  const [, redraw] = useState(0);
  const learn = (list: readonly StockItem[]) => {
    let onBill = false;
    for (const item of list) {
      const lines = cart.current.filter((l) => l.stockItemId === item.id);
      const old = book.current.get(item.id);
      const fresh = unitsSellFirst(item);
      // A unit found by its barcode or its other name is not in every answer: kept while a line is in it.
      const used = (old ?? []).filter((u) => !fresh.some((x) => x.code === u.code) && lines.some((l) => l.unit === u.code));
      const now = used.length ? [...fresh, ...used] : fresh;
      if (old && JSON.stringify(old) === JSON.stringify(now)) continue;
      book.current.set(item.id, now);
      if (lines.length) onBill = true;
    }
    if (onBill) redraw((n) => n + 1);
  };
  /** Units of a typed line whose name stock turned out to know, by the line (loadUnits). */
  const [units, setUnits] = useState<Record<string, StockUnit[]>>({});
  const timers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  /**
   * What has been typed on each line's quantity, rate and price (shared/src/priceQty.ts), so a price
   * can say the quantity. The note is what the line under the boxes says about it.
   */
  const memory = useRef<Record<string, PriceMemory>>({});
  const remember = (key: string, patch: PriceMemory) => { memory.current[key] = { ...memory.current[key], ...patch }; };
  const [priceNote, setPriceNote] = useState<Record<string, { total: number; at: number; qty: number; over: number }>>({});
  const dropNote = (key: string) => setPriceNote((m) => {
    if (!(key in m)) return m;
    const { [key]: _gone, ...rest } = m;
    return rest;
  });
  /** Lines filled on this screen, as against ones that came with a saved bill or a quotation. */
  const filledHere = useRef(new Set<string>());
  /**
   * Whether a price may set this line's quantity. Never on a line of a saved bill being edited, or of
   * a quotation being billed: that quantity was decided when it was saved.
   */
  const mayCount = (line: BillLine): boolean =>
    qtyUntouched(memory.current[line.itemId], line.qty)
    && (filledHere.current.has(line.itemId) || !(shop.editing || shop.fromQuotation != null));
  /** The line was filled afresh: nothing typed on it counts any more. */
  const forgetPrice = (key: string) => { delete memory.current[key]; dropNote(key); };
  const cart = useRef(shop.cart);
  cart.current = shop.cart;

  useEffect(() => () => { for (const k of Object.keys(timers.current)) clearTimeout(timers.current[k]); }, []);

  const onNameTyped = useCallback((key: string, text: string) => {
    if (!on) return;
    setQuery({ key, q: text });
  }, [on]);

  const close = useCallback(() => setQuery(null), []);

  /** Up or down the suggestions, round from the last to the first. */
  const moveHighlight = useCallback((step: 1 | -1) => {
    setHighlight((h) => {
      const n = items.length;
      if (!n) return -1;
      if (h < 0) return step > 0 ? 0 : n - 1;
      return (h + step + n) % n;
    });
  }, [items]);

  /**
   * The suggestions go, unless the cursor has already moved on and they are another line's (a slow
   * answer, see pickBest).
   */
  const queryKey = useRef<string | null>(null);
  queryKey.current = query?.key ?? null;
  const closeFor = (key: string) => {
    if (queryKey.current != null && queryKey.current !== key) return;
    setQuery(null);
    setItems([]);
  };

  /** Items stock found again for a line it was not picked for, by the line's itemId. */
  const found = useRef<Record<string, StockItem>>({});

  const pick = (index: number, line: BillLine, item: StockItem, unit: StockUnit) => {
    // "2 kg sugar" typed in the box: the pick goes on with that 2.
    const typed = typedQty.current[line.itemId];
    delete typedQty.current[line.itemId];
    const qty = typed ?? (line.qty > 0 ? line.qty : 1);
    // The typed quantity goes on first, by index: the pick may move the line beside the others of
    // its category, and after that this index is another line's. Everything below is by itemId.
    if (typed) shop.setLineQty(index, typed);
    shop.pickStockItem(index, {
      nameEn: item.nameEn,
      nameKn: item.nameKn,
      unit: unit.code,
      stockItemId: item.id,
      // The slab the line's quantity is in (1 for a new line), not the unit's base price.
      rate: pickRate(unit, qty),
      ...(typeof item.category === 'string' && item.category.trim() ? { category: item.category } : {}),
    });
    forgetPrice(line.itemId);
    filledHere.current.add(line.itemId);
    if (typed) {
      remember(line.itemId, { qtyByHand: true });
    } else if (line.qty > 0 && line.qty !== 1) remember(line.itemId, { qtyByHand: true });
    handRate.current.delete(line.itemId);
    learn([item]);
    setBounds((b) => ({ ...b, [line.itemId]: { min: unit.min, max: unit.max } }));
    setQuoteWarn((w) => ({ ...w, [line.itemId]: null }));
    closeFor(line.itemId);
    bumpPrice(line.itemId);
    // Stock's own quote for this quantity -- qty 1 too, where a slab starting at 1 sets the rate --
    // straight away. A stock item is priced by stock alone: the range price wins over the price it
    // last went at (build 67), which only fills lines stock does not know.
    if (!on) return;
    requote(line.itemId, item.id, unit.code, qty, 0);
  };

  /*
   * The rate this item last went at -- to this customer first, else to anyone -- in place of
   * stock's list price, once the billing server answers. Only while the line is still what it
   * was asked for and its price is not the shopkeeper's own; it stays "auto", so a change of
   * quantity still asks stock again as before.
   */
  const fillLastPrice = (key: string, name: string, unit: string) => {
    if (!name.trim()) return;
    const asked = { unit, seq: priceSeq.current[key] ?? 0 };
    api.lastPrice(name, undefined, shop.customer?.id)
      .then((r) => {
        if (typeof r?.rate !== 'number' || !(r.rate > 0)) return;
        const at = cart.current.findIndex((l) => l.itemId === key);
        const line = cart.current[at];
        if (!line || !lastPriceApplies(line, asked, priceSeq.current[key] ?? 0, handRate.current.has(key))) return;
        // A price typed meanwhile is the shopkeeper's, and stays.
        if (memory.current[key]?.total != null) return;
        // A rate the shop knows: a price typed after it can say the quantity.
        remember(key, { rate: r.rate });
        if (r.rate !== line.rate) shop.setLineRate(at, r.rate);
      })
      .catch(() => undefined);
  };

  /**
   * A typed name stock does not know: it stays as typed, counted in NOS, with the price it last
   * went at when the shop has sold it before. Nothing at all for an empty name.
   */
  const pickNos = (index: number, line: BillLine, typed?: string) => {
    const name = typed ?? (line.nameKn || line.nameEn);
    if (!name.trim()) return false;
    shop.pickStockItem(index, {
      nameEn: line.stockItemId ? '' : line.nameEn, nameKn: typed ?? line.nameKn, unit: FALLBACK_UNIT, rate: line.rate,
    });
    closeFor(line.itemId);
    bumpPrice(line.itemId);
    fillLastPrice(line.itemId, name, FALLBACK_UNIT);
    return true;
  };

  /**
   * Enter in the name box: the highlighted suggestion, else the best match for what was typed,
   * in stock's selling unit -- else the name as typed, in NOS. Asks stock straight away when its
   * list for this line has not come back yet, so a quick Enter is not taken for "unknown".
   * Resolves to whether the line was filled.
   */
  const pickBest = async (index: number, line: BillLine, typed: string): Promise<boolean> => {
    // A slow answer never holds the cursor: the line is filled when it comes (build 97).
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), ENTER_WAIT_MS); });
    try {
      return await Promise.race([pickWhenFound(index, line, typed), late]);
    } finally {
      clearTimeout(timer);
    }
  };
  const pickWhenFound = async (index: number, line: BillLine, typed: string): Promise<boolean> => {
    if (!typed.trim()) return false;
    let list = query?.key === line.itemId && query.q === typed ? items : [];
    if (on && !list.length && typed.trim().length >= 2) {
      list = await api.stockItems(typed.trim())
        .then((r) => (Array.isArray(r.items) ? r.items : []))
        .catch(() => [] as StockItem[]);
      learn(list);
      // Where the line is now, and still what was asked about: lines above may have gone, or the
      // shopkeeper may have written something else in it, while stock was answering.
      const at = cart.current.findIndex((l) => l.itemId === line.itemId);
      const here = cart.current[at];
      if (!here || here.stockItemId !== line.stockItemId || here.nameKn !== line.nameKn) return false;
      index = at;
      line = here;
    }
    const chosen = (highlight >= 0 && list === items && items[highlight]) || bestMatch(list, typed);
    const unit = chosen ? pickUnitOf(chosen) : undefined;
    if (chosen && unit) {
      pick(index, line, chosen, unit);
      return true;
    }
    return pickNos(index, line, typed);
  };

  /**
   * A scanned product, as stock found it by its barcode, in the unit the code is printed on
   * (`matchedUnit`). Already on the bill in that unit: one more of it, priced again by stock's
   * slabs. Otherwise it fills the blank line at the foot of the slip, quantity 1. Resolves to
   * what happened, for the counter's notice, or null when the bill had no room for it.
   */
  const addScanned = async (item: StockItem): Promise<{ more: boolean; qty: number; key: string } | null> => {
    const unit = pickUnitOf(item);
    if (!unit) return null;
    learn([item]);
    // The slip keeps a blank line at its foot, topped up a render after each fill: wait for it.
    for (let tries = 0; tries < 10; tries += 1) {
      const lines = cart.current;
      const same = lines.findIndex((l) => l.stockItemId === item.id && l.unit === unit.code);
      if (same >= 0) {
        const l = lines[same]!;
        const qty = (l.qty > 0 ? l.qty : 0) + 1;
        // One more of it, whatever a price had said: the price grows by one.
        forgetPrice(l.itemId);
        onQty(same, l, qty);
        return { more: true, qty, key: l.itemId };
      }
      const at = lines.length - 1;
      const last = lines[at];
      if (last && !lineHasSomething(last) && !last.stockItemId && !last.nameEn.trim()) {
        pick(at, last, item, unit);
        return { more: false, qty: last.qty > 0 ? last.qty : 1, key: last.itemId };
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    return null;
  };

  /** A tap on the item itself: it goes on in stock's selling unit. */
  const pickItem = (index: number, line: BillLine, item: StockItem) => {
    const unit = pickUnitOf(item);
    if (unit) pick(index, line, item, unit);
  };

  /** The units a picked line can switch between, once known. */
  const unitsFor = (line: BillLine): StockUnit[] =>
    (line.stockItemId ? book.current.get(line.stockItemId) : units[line.itemId]) ?? [];

  /*
   * Picked lines whose units are not known here -- after a restart, or a bill from a quotation or
   * another device -- are asked for quietly, all in one go, so their unit buttons have their colour.
   */
  const asked = useRef(new Map<string, number>());
  const [askAgain, setAskAgain] = useState(0);
  const missing = on
    ? [...new Set(shop.cart.map((l) => l.stockItemId ?? '').filter((id) => id && !book.current.has(id)))].slice(0, 60).join(',')
    : '';
  useEffect(() => {
    const ids = missing.split(',').filter((id) => id && Date.now() - (asked.current.get(id) ?? 0) > 60_000);
    if (!ids.length) return undefined;
    let again: ReturnType<typeof setTimeout> | undefined;
    const timer = setTimeout(() => {
      for (const id of ids) asked.current.set(id, Date.now());
      api.stockUnits(ids)
        .then((r) => learn(Array.isArray(r.items) ? r.items : []))
        // Stock starting up, or no network yet: once more in a while.
        .catch(() => { again = setTimeout(() => setAskAgain((n) => n + 1), 61_000); });
    }, 300);
    return () => { clearTimeout(timer); clearTimeout(again); };
  }, [missing, askAgain]);

  /** The unit menu opens: this item's units as stock has them now. By name when stock has no such id. */
  const loadUnits = (line: BillLine) => {
    if (!on) return;
    const id = line.stockItemId;
    if (id) {
      void api.stockUnits([id])
        .then((r) => {
          const got = Array.isArray(r.items) ? r.items : [];
          if (got.length) learn(got);
          else if (!book.current.has(id)) findUnits(line);
        })
        .catch(() => undefined);
      return;
    }
    if (!units[line.itemId]) findUnits(line);
  };
  const findUnits = (line: BillLine) => {
    const id = line.stockItemId;
    const name = (line.nameEn || line.nameKn).trim();
    if (!name) return;
    api.stockItems(name)
      .then((r) => {
        const list = Array.isArray(r.items) ? r.items : [];
        // A NOS line: stock may know the name by now -- only the exact name counts.
        const hit = id
          ? list.find((x) => x.id === id)
          : list.find((x) => [x.nameEn, x.nameKn].some((n) => (n ?? '').trim().toLowerCase() === name.toLowerCase()));
        if (!hit) return;
        learn([hit]);
        if (id) return;
        found.current[line.itemId] = hit;
        setUnits((m) => ({ ...m, [line.itemId]: unitsSellFirst(hit) }));
      })
      .catch(() => undefined);
  };

  /**
   * Another unit for a picked line. Its price comes with it, then stock's rate for the quantity --
   * unless the shopkeeper has typed a price of their own, which stays.
   */
  const changeUnit = (index: number, line: BillLine, unit: StockUnit) => {
    if (!line.stockItemId) {
      // A NOS line whose name stock has since been found to know: choosing its unit picks it.
      const item = found.current[line.itemId];
      if (item) pick(index, line, item, unit);
      return;
    }
    const mine = handRate.current.has(line.itemId);
    shop.pickStockItem(index, {
      nameEn: line.nameEn,
      nameKn: line.nameKn,
      unit: unit.code,
      stockItemId: line.stockItemId,
      rate: mine ? line.rate : pickRate(unit, line.qty > 0 ? line.qty : 1),
      // The same item, so the same category: kept, and the line stays where it is.
      ...(line.category ? { category: line.category } : {}),
    });
    setBounds((b) => ({ ...b, [line.itemId]: { min: unit.min, max: unit.max } }));
    setQuoteWarn((w) => ({ ...w, [line.itemId]: null }));
    bumpPrice(line.itemId);
    // A price was typed and the quantity came from it: the same money, in the new unit.
    const mem = memory.current[line.itemId];
    if (mem?.auto && !mem.qtyByHand && mem.total) {
      memory.current[line.itemId] = { total: mem.total, auto: true };
      setPriced(index, { ...line, unit: unit.code }, mem.total);
      return;
    }
    // The rate typed was for the unit it was typed in.
    if (mem) { delete mem.rate; delete mem.before; }
    if (!mine && on) requote(line.itemId, line.stockItemId, unit.code, line.qty > 0 ? line.qty : 1);
  };

  /** NOS from the unit menu: the line lets go of stock's item and keeps its name and price. */
  const chooseNos = (index: number, line: BillLine) => {
    if (line.unit === FALLBACK_UNIT && !line.stockItemId) return;
    shop.pickStockItem(index, { nameEn: line.nameEn, nameKn: line.nameKn, unit: FALLBACK_UNIT, rate: line.rate });
    setBounds((b) => ({ ...b, [line.itemId]: {} }));
    setQuoteWarn((w) => ({ ...w, [line.itemId]: null }));
    forgetPrice(line.itemId);
  };

  /**
   * Stock's rate for this quantity, a beat after the last change (`delay`; 0 right after a pick),
   * unless the rate is the shopkeeper's.
   */
  const requote = (key: string, item: string, unit: string, qty: number, delay = 400) => {
    clearTimeout(timers.current[key]);
    timers.current[key] = setTimeout(() => {
      api.stockQuote(item, unit, qty)
        .then((q) => {
          if (handRate.current.has(key)) return;
          // Found again by id: lines above may have been removed while stock was answering.
          const at = cart.current.findIndex((l) => l.itemId === key);
          const line = cart.current[at];
          const lineQty = line && line.qty > 0 ? line.qty : 1;
          if (!line || line.stockItemId !== item || line.unit !== unit || lineQty !== qty) return;
          bumpPrice(key);
          if (typeof q.rate === 'number' && q.rate !== line.rate) shop.setLineRate(at, q.rate);
          setQuoteWarn((w) => ({ ...w, [key]: q.warn ?? null }));
        })
        .catch(() => undefined);
    }, delay);
  };

  const onQty = (index: number, line: BillLine, qty: number) => {
    if (!(qty > 0)) return;
    const mem = memory.current[line.itemId];
    remember(line.itemId, { qtyByHand: true });
    dropNote(line.itemId);
    if (mem?.auto && mem.total) {
      // The price had said the quantity; this many for that same price, then: 12 for 110.
      shop.setLineSale(index, qty, rateForTotal(mem.total, qty));
      return;
    }
    shop.setLineQty(index, qty);
    if (on && line.stockItemId && line.unit && !handRate.current.has(line.itemId)) {
      requote(line.itemId, line.stockItemId, line.unit, qty);
    }
  };

  /** The shopkeeper typed a price on a picked line: from now on it is theirs, not stock's. */
  const onRateTyped = (line: BillLine) => {
    if (line.stockItemId) handRate.current.add(line.itemId);
  };

  /** The rate a line is known by: typed, else its unit's in stock, else what it was filled with. */
  const knownRate = (line: BillLine): KnownRate | null => {
    const mem = memory.current[line.itemId];
    if (mem?.rate && mem.rate > 0) return { rate: mem.rate };
    if (!line.stockItemId) return null;
    const unit = unitsFor(line).find((u) => u.code === line.unit);
    if (unit) {
      const rate = pickRate(unit, 1);
      if (rate > 0) return { rate, basePrice: unit.basePrice, slabs: unit.slabs };
    }
    // Before any price was typed, the line's own rate is the one it was filled with.
    if (mem?.total == null && mem?.before == null && line.rate > 0) remember(line.itemId, { before: line.rate });
    const before = memory.current[line.itemId]?.before;
    return before ? { rate: before } : null;
  };

  /** A price on a line whose quantity nobody has touched: the quantity that comes for it. */
  const setPriced = (index: number, line: BillLine, total: number): void => {
    const known = knownRate(line);
    const got = known ? qtyForPrice(total, known, line.unit, shop.settings.roundTo ?? 0) : null;
    if (!got) {
      // Not even one comes for it, or no rate is known: the price of what is on the line.
      const was = memory.current[line.itemId]?.auto === true;
      remember(line.itemId, { total, auto: false });
      dropNote(line.itemId);
      if (was) shop.setLineSale(index, 1, total);
      else shop.setLineTotal(index, total);
      return;
    }
    remember(line.itemId, { total, auto: true });
    shop.setLineSale(index, got.qty, got.rate);
    // One of it at a price of the shopkeeper's own: nothing to say.
    if (got.qty === 1 && got.rate !== got.at) dropNote(line.itemId);
    else setPriceNote((m) => ({ ...m, [line.itemId]: { total, at: got.at, qty: got.qty, over: got.over } }));
  };

  /**
   * A price typed on a typed line (null: the box was emptied). With the rate known and the quantity
   * left alone it says how many come for it; otherwise it is the price of what is on the line, and
   * the rate follows.
   */
  const onPriceTyped = (index: number, line: BillLine, total: number | null) => {
    onRateTyped(line);
    const mem = memory.current[line.itemId];
    if (total == null) {
      if (mem?.total == null) knownRate(line); // what it was filled with, before it goes
      dropNote(line.itemId);
      if (mem?.auto && !mem.qtyByHand) shop.setLineQty(index, 1);
      remember(line.itemId, { total: undefined, auto: false });
      shop.setLineRate(index, 0);
      return;
    }
    if (total > 0 && mayCount(line)) {
      setPriced(index, line, total);
      return;
    }
    remember(line.itemId, { total });
    dropNote(line.itemId);
    shop.setLineTotal(index, total);
  };

  /**
   * A rate typed on a typed line (null: emptied). When a price was typed first and the quantity
   * left alone, the price stays and the quantity is worked out; otherwise the price is quantity x
   * rate, as it always was.
   */
  const onLineRate = (index: number, line: BillLine, rate: number | null) => {
    onRateTyped(line);
    const mem = memory.current[line.itemId];
    if (rate == null) {
      if (mem) delete mem.rate;
      dropNote(line.itemId);
      shop.setLineRate(index, 0);
      return;
    }
    remember(line.itemId, { rate });
    if (rate > 0 && mem?.total && mayCount(line)) {
      const got = qtyForPrice(mem.total, { rate }, line.unit, shop.settings.roundTo ?? 0);
      // One of it, at a price that is not its rate: the rate box is being used to set the price.
      if (got && (got.qty !== 1 || got.rate === rate)) {
        setPriced(index, line, mem.total);
        return;
      }
    }
    const m = memory.current[line.itemId]!;
    delete m.total;
    delete m.auto;
    dropNote(line.itemId);
    shop.setLineRate(index, rate);
  };

  /** What the line under the boxes says once a price has said the quantity, or null. */
  const noteFor = (line: BillLine) => {
    const n = priceNote[line.itemId];
    return n && n.qty === line.qty ? n : null;
  };

  /** What one of the line's unit costs the shop, when stock has it (build 101); null otherwise. */
  const costFor = (line: BillLine): number | null => {
    if (!line.stockItemId) return null;
    // The item's units (`unitsFor`), not the line's: build 118 moved picked lines there, and the cost
    // kept looking in the old place and showed nowhere (build 121).
    const u = unitsFor(line).find((x) => x.code === line.unit);
    return u && typeof u.cost === 'number' && u.cost > 0 ? u.cost : null;
  };

  /** Outside the unit's usual range, by the shopkeeper's price or by stock's own quote. */
  const warnFor = (line: BillLine): 'below' | 'above' | null => {
    if (!on || !line.stockItemId) return null;
    const b = bounds[line.itemId];
    if (b && line.rate > 0) {
      if (b.min != null && line.rate < b.min) return 'below';
      if (b.max != null && line.rate > b.max) return 'above';
      if (handRate.current.has(line.itemId)) return null;
    }
    return quoteWarn[line.itemId] ?? null;
  };

  return {
    on,
    /** The line the suggestions belong under, if any are showing. */
    openFor: on && query && items.length > 0 ? query.key : null,
    items,
    /** The suggestion the arrow keys are on, or -1. */
    highlight,
    moveHighlight,
    onNameTyped,
    close,
    pick,
    pickItem,
    pickBest,
    addScanned,
    chooseNos,
    unitsFor,
    loadUnits,
    changeUnit,
    onQty,
    onPriceTyped,
    onLineRate,
    noteFor,
    costFor,
    warnFor,
  };
}
