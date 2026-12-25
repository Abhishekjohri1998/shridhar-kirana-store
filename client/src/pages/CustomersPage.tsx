import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  CUSTOMER_SHOWS,
  CUSTOMER_SORTS,
  knownTowns,
  townOf,
  customerShowCounts,
  defaultDir,
  filterCustomers,
  readCustomerView,
  type CustomerShow,
  type CustomerSort,
  type CustomerView,
  checkCustomer,
  customerMatches,
  customerName,
  customerPhones,
  localInput,
  money,
  parseLocalInput,
  stamp,
  type Bill,
  type Customer,
  type Payment,
  whatsappNumber, customerTotal, customerTotals,
  paymentAsText, shopNameOnPaper, type PaymentSlip,
  balanceAsOf, balanceStep, parseBalance, buildCustomerCard, giftOf, giftYear, readLabelRoll, LABEL_GAP_MM, LABEL_TOP_MM, amountOf, howSaid, round2,
  daysAgo,
} from '@shridhar/shared';
import { ReceiptView } from '../components/ReceiptView';
import { BillDialog } from '../components/BillDialog';
import { Dialog } from '../components/Dialog';
import { ScriptField } from '../components/ScriptField';
import { MoreRow, useRows } from '../components/More';
import { api } from '../lib/api';
import { useTimeline, type OpenCustomer } from '../lib/usePages';
import { useShop } from '../lib/useShop';
import { usePrint } from '../lib/usePrint';
import { Empty } from '../components/Empty';
import { CustomersIcon } from '../components/Icons';

/** Where this computer keeps the sticker roll's three sizes. */
const ROLL_KEY = { height: 'shridhar.labelMm', gap: 'shridhar.labelGapMm', top: 'shridhar.labelTopMm' } as const;
type RollBox = keyof typeof ROLL_KEY;
const ROLL_BOXES: RollBox[] = ['height', 'gap', 'top'];

/** Where this device keeps the Customers screen's filter and sort. */
const VIEW_KEY = 'shridhar.customerView';

/** Calendar days since a visit (build 115): yesterday evening is 1, not 0. */
function daysSince(iso: string | null): number | null {
  return daysAgo(iso);
}

export function CustomersPage() {
  const shop = useShop();
  const t = shop.t;
  const [customers, setCustomers] = useState<Customer[]>([]);
  // A town heading being renamed (build 117): every customer in it moves to the new name.
  const [townEdit, setTownEdit] = useState<{ from: string; to: string } | null>(null);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<OpenCustomer | null>(null);
  /** Their bills and payments, a few rows at a time (build 118). */
  const timeline = useTimeline(open, setOpen);
  /**
   * Money received, or (build 105) "Update balance": `amount` is then what they owe in all on that
   * day, and the difference is recorded.
   */
  const [pay, setPay] = useState<{ amount: string; digital: string; when: string; note: string; error: string | null; set?: boolean } | null>(null);
  /** The one bill being looked at, from this customer's list. */
  const [bill, setBill] = useState<Bill | null>(null);
  /** A payment's slip (build 102): printed or shared, straight after it is taken or from the list. */
  const [slip, setSlip] = useState<{ payment: Payment; saved: boolean; done: string | null; error: string | null } | null>(null);
  /** This year's Diwali gift (build 106): what was given, as typed, and a save in progress. */
  const [giftNote, setGiftNote] = useState('');
  const [giftBusy, setGiftBusy] = useState(false);
  const markGift = async (given: boolean) => {
    if (!open) return;
    setGiftBusy(true);
    try {
      const got = await api.setGift(open.customer.id, { year: giftYear(), given, ...(given && giftNote.trim() ? { note: giftNote.trim() } : {}) });
      setOpen((o) => (o ? { ...o, customer: got.customer } : o));
      setGiftNote('');
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setGiftBusy(false);
    }
  };
  /** The roll of stickers in mm, as typed: height (build 107), gap and top (build 121). Kept on this computer. */
  const [rollText, setRollText] = useState(() => {
    const was = (k: RollBox, usual: string) => {
      try { return localStorage.getItem(ROLL_KEY[k]) || usual; } catch { return usual; }
    };
    return { height: was('height', '25'), gap: was('gap', String(LABEL_GAP_MM)), top: was('top', String(LABEL_TOP_MM)) };
  });
  const typeRoll = (k: RollBox, v: string) => {
    const clean = v.replace(/[^\d.]/g, '').slice(0, 5);
    setRollText((r) => ({ ...r, [k]: clean }));
    try { localStorage.setItem(ROLL_KEY[k], clean); } catch { /* this visit only */ }
  };
  const rollLabel = { height: t('cs.labelMm'), gap: t('cs.labelGap'), top: t('cs.labelTop') };
  const labelRoll = readLabelRoll({ heightMm: rollText.height, gapMm: rollText.gap, topMm: rollText.top });
  /** The customer's QR card (build 105), on show to print or share. */
  const [card, setCard] = useState<{ done: string | null; error: string | null } | null>(null);
  const cardDo = async (job: () => Promise<void>, failed: string, done?: string) => {
    setCard({ done: null, error: null });
    try {
      await job();
      if (done) setCard((c) => (c ? { ...c, done } : c));
    } catch (e) {
      setCard((c) => (c ? { ...c, error: failed + ': ' + (e instanceof Error ? e.message : String(e)) } : c));
    }
  };
  const printer = usePrint();
  const [draft, setDraft] =
    useState<{
      id?: string; name: string; nameKn: string; phone: string; address: string; notes: string;
      more: string[]; whatsapp: string;
      /** Other names as typed, separated by commas; and the town. */
      aliases: string; town: string;
      /** What the shop calls them (build 115). */
      preferred?: string;
      /** A new customer's old balance, as typed (build 101). */
      old?: string;
    } | null>(null);
  const navigate = useNavigate();
  /** "Make bill" on a customer's profile: a bill with them on it, on the Bill screen. */
  const makeBill = async (c: Customer) => {
    if (await shop.billForCustomer(c)) {
      setOpen(null);
      navigate('/bill');
    } else {
      setError(t('hist.tooManyTabs'));
    }
  };

  // Cash and digital each in their own box (build 121); together they are the payment.
  const payCash = pay && !pay.set ? amountOf(pay.amount) : null;
  const payDigital = pay && !pay.set ? amountOf(pay.digital) : null;
  const paySum = payCash == null || payDigital == null ? null : round2(payCash + payDigital);

  const receive = async () => {
    if (!open || !pay) return;
    if (pay.set) { await updateBalance(); return; }
    const amount = paySum;
    if (amount == null || amount <= 0) { setPay({ ...pay, error: t('pay.enterAmount') }); return; }
    const at = parseLocalInput(pay.when);
    if (!at) { setPay({ ...pay, error: t('pay.badWhen') }); return; }
    try {
      const taken = (await api.receivePayment(open.customer.id, { amount, digital: payDigital ?? 0, at, note: pay.note.trim() })).payment;
      setPay(null);
      setOpen(await api.getCustomer(open.customer.id));
      // Money taken: its slip, ready to print or share for the customer standing there.
      setSlip({ payment: taken, saved: true, done: null, error: null });
      await load();
    } catch (e) {
      setPay({ ...pay, error: e instanceof Error ? e.message : String(e) });
    }
  };

  /*
   * "Update balance" (build 105): what the book will do, worked out from the bills and payments on
   * screen; the server works it out again from all of them when it is saved.
   */
  const balancePreview = (() => {
    if (!open || !pay?.set) return null;
    const target = parseBalance(pay.amount);
    const at = parseLocalInput(pay.when);
    if (!at) return null;
    const step = balanceStep(open.customer.balance, target ?? 0);
    return { ...step, target };
  })();
  const updateBalance = async () => {
    if (!open || !pay) return;
    const target = parseBalance(pay.amount);
    if (target == null) { setPay({ ...pay, error: t('pay.enterBalance') }); return; }
    const at = parseLocalInput(pay.when);
    if (!at) { setPay({ ...pay, error: t('pay.badWhen') }); return; }
    try {
      const done = await api.setBalance(open.customer.id, {
        balance: target, at, note: pay.note.trim() || t('pay.setNote', { amount: money(target) }),
      });
      setPay(null);
      setOpen(await api.getCustomer(open.customer.id));
      // Down: money they paid, with its slip like any payment. Up: just the row and the balance.
      if (done.payment && done.payment.kind !== 'oldBalance') {
        setSlip({ payment: done.payment, saved: true, done: null, error: null });
      }
      await load();
    } catch (e) {
      setPay({ ...pay, error: e instanceof Error ? e.message : String(e) });
    }
  };

  const cancelPayment = async (p: Payment) => {
    if (!open || p.cancelled) return;
    if (!window.confirm(p.kind === 'oldBalance' ? t('pay.oldCancelAsk', { amount: money(-p.amount) }) : t('pay.cancelAsk', { amount: money(p.amount) }))) return;
    try {
      await api.cancelPayment(p.id);
      setOpen(await api.getCustomer(open.customer.id));
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  // Another customer (or none): the slip on show belonged to the last one.
  useEffect(() => { setSlip(null); setCard(null); setGiftNote(''); }, [open?.customer.id]);

  /** A payment's slip, with the open customer's balance as the book has it now. */
  const slipOf = (p: Payment): PaymentSlip => ({
    amount: p.amount,
    ...(p.digital == null ? {} : { digital: p.digital }),
    at: p.at,
    note: p.note,
    customer: open ? { name: open.customer.name, nameKn: open.customer.nameKn, phone: open.customer.phone } : null,
    // The balance once it was paid, not as it is now: later bills and payments are taken back off.
    balance: open ? balanceAsOf(open.customer.balance, open.bills, open.payments ?? [], p.at) : null,
  });
  /** "Cash", "Digital" or both with their amounts: how a payment or a bill was paid. */
  const howWords = { cash: t('pay.cashWord'), digital: t('pay.digitalWord') };
  const howOf = (taken: number, digital?: number): string => howSaid(taken, digital, howWords, money);
  /** "Old balance 11255 · balance after 4255" for the slip on screen. */
  const slipFigures = (p: Payment): string => {
    const after = slipOf(p).balance;
    if (after == null) return '';
    // Below zero is money held for them: said as an advance, as the printed slip says it.
    const say = (n: number) => (n < 0 ? t('pay.advanceAmt', { amount: money(-n) }) : money(n));
    return t('pay.oldThenNew', { before: say(Math.round((after + p.amount) * 100) / 100), after: say(after) });
  };
  const slipDo = async (job: () => Promise<void>, failed: string, done?: string) => {
    setSlip((s) => (s ? { ...s, done: null, error: null } : s));
    try {
      await job();
      if (done) setSlip((s) => (s ? { ...s, done } : s));
    } catch (e) {
      setSlip((s) => (s ? { ...s, error: failed + ': ' + (e instanceof Error ? e.message : String(e)) } : s));
    }
  };
  const printSlip = (p: Payment) =>
    void slipDo(() => printer.printPayment(slipOf(p), shop.settings), t('hist.couldNotPrint'), t('pay.printed'));
  const shareSlip = (p: Payment) =>
    void slipDo(() => printer.sharePayment(slipOf(p), shop.settings), t('pay.couldNotShare'));
  /* WhatsApp from the website: wa.me with the slip as text, in the customer's chat. */
  const whatsappSlip = (p: Payment) => {
    if (!open) return;
    const text = paymentAsText(slipOf(p), shopNameOnPaper(shop.settings), shop.receiptLabels);
    window.open('https://wa.me/' + whatsappNumber(open.customer) + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
  };

  /** The list on screen stays while it reloads: "Loading" is for the first time only (build 118). */
  const load = async () => {
    try {
      setCustomers(await api.listCustomers());
      await shop.refreshInactive();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // On mount, and again whenever the books are emptied -- otherwise this page keeps showing
    // the list it fetched when it opened, which is what made an erase look like nothing
    // happening at all.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shop.dataVersion]);

  /*
   * Which customers show and in what order (shared/src/customerFilters.ts), remembered on this
   * device. Worked out here from the full list, so the server is asked nothing more.
   */
  const [view, setViewState] = useState<CustomerView>(() => {
    try { return readCustomerView(JSON.parse(localStorage.getItem(VIEW_KEY) ?? 'null')); } catch { return readCustomerView(null); }
  });
  const setView = (patch: Partial<CustomerView>) => setViewState((v) => {
    const next = { ...v, ...patch };
    try { localStorage.setItem(VIEW_KEY, JSON.stringify(next)); } catch { /* private window */ }
    return next;
  });
  const [customDays, setCustomDays] = useState('');
  const notCome = view.show === 'notCome' ? view.days : null;
  const reachOut = view.show === 'notCome' || view.show === 'never';

  const results = useMemo(() => {
    const shown = filterCustomers(customers, view, shop.lang);
    if (!query.trim()) return shown;
    // One matcher, shared with the suggestions under the bill screen and with both stores, so
    // "who exists" cannot get a different answer depending on which box you typed in.
    return shown.filter((c) => customerMatches(c, query));
  }, [query, customers, view, shop.lang]);
  const page = useRows(results, query + '|' + JSON.stringify(view));
  const counts = useMemo(() => customerShowCounts(customers, view.days), [customers, view.days]);

  // The figures above the list are the list's own: the filter and the search narrow them too.
  const owing = useMemo(() => results.filter((c) => c.balance > 0), [results]);
  const owedTotal = useMemo(() => owing.reduce((s, c) => s + c.balance, 0), [owing]);
  const showWords: Record<CustomerShow, string> = {
    all: t('cs.showAll'), owes: t('cs.showOwes'), advance: t('cs.showAdvance'),
    notCome: t('cs.showNotCome'), never: t('cs.showNever'), new: t('cs.showNew'),
    gifted: t('cs.showGifted', { year: giftYear() }), noGift: t('cs.showNoGift'),
  };
  const sortWords: Record<CustomerSort, string> = {
    name: t('cs.sortName'), town: t('cs.sortTown'), balance: t('cs.sortBalance'), lastVisit: t('cs.sortLastVisit'),
    billed: t('cs.sortBilled'), bills: t('cs.sortBills'),
  };

  const openCustomer = async (customer: Customer) => {
    setError(null);
    try {
      setOpen(await api.getCustomer(customer.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const save = async () => {
    if (!draft) return;
    const fields = checkCustomer(draft.name, draft.phone, draft.nameKn);
    if (!fields.ok) {
      setError(fields.error);
      return;
    }
    const oldAmount = !draft.id && draft.old ? Number(draft.old.replace(/[^\d.]/g, '')) : 0;
    try {
      const saved = await api.saveCustomer({
        ...(draft.id ? { id: draft.id } : {}),
        name: fields.name,
        nameKn: fields.nameKn,
        phone: fields.phone,
        phones: [fields.phone, ...draft.more.map((p) => p.trim())].filter(Boolean),
        whatsapp: draft.whatsapp.trim(),
        address: draft.address.trim(),
        notes: draft.notes.trim(),
        aliases: draft.aliases.split(/[,\n]/).map((a) => a.trim()).filter(Boolean),
        town: draft.town.trim(),
        preferredName: (draft.preferred ?? '').trim(),
      });
      // A new customer who already owes: that much goes on their balance straight away.
      if (oldAmount > 0 && saved?.id) await api.addOldBalance(saved.id, { amount: oldAmount, note: '' });
      setDraft(null);
      setError(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  /** Set while the "are you sure" is showing, so the footer can become the question. */
  const [removing, setRemoving] = useState(false);

  const remove = async (customer: Customer) => {
    try {
      await api.deleteCustomer(customer.id);
      setRemoving(false);
      setOpen(null);
      setDraft(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="page">
      {error ? <p className="error" role="alert">{error}</p> : null}

      {/* The nudge list the shop asked for: regulars who have gone quiet. */}
      {shop.inactive.length > 0 ? (
        <section className="notice" style={{ marginBottom: 12 }}>
          <button
            type="button"
            className="pay-all"
            style={{ float: 'right' }}
            onClick={() => void shop.dismissInactive(shop.inactive.map((c) => c.id))}
          >
            {t('cs.dismissAll')}
          </button>
          <strong>
            {shop.inactive.length === 1
              ? t('cs.inactiveOne', { days: shop.settings.inactiveAfterDays })
              : t('cs.inactiveMany', { n: shop.inactive.length, days: shop.settings.inactiveAfterDays })}
          </strong>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
            {shop.inactive.slice(0, 8).map((c) => (
              <li key={c.id}>
                {customerName(c, shop.lang) || c.phone || t('cs.unnamed')}
                {c.phone && customerName(c, shop.lang) ? ' · ' + c.phone : ''} — {t('cs.inactiveRow', { n: daysSince(c.lastVisit) ?? 0 })}
                {c.balance > 0 ? t('cs.inactiveOwes', { amount: money(c.balance) }) : ''}
                {' '}
                <button
                  type="button"
                  className="pay-all"
                  title={t('cs.dismiss')}
                  aria-label={t('cs.dismissOne', { name: customerName(c, shop.lang) || c.phone || t('cs.unnamed') })}
                  onClick={() => void shop.dismissInactive([c.id])}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          {shop.inactive.length > 8 ? (
            <p className="small muted" style={{ margin: '6px 0 0' }}>
              {t('cs.andMore', { n: shop.inactive.length - 8 })}
            </p>
          ) : null}
          <p className="small muted" style={{ margin: '6px 0 0' }}>
            {t('cs.inactiveNote')}
          </p>
        </section>
      ) : null}

      <div className="stat-row">
        <div className="stat">
          <span className="muted small">{t('cs.customers')}</span>
          <strong>{results.length}</strong>
        </div>
        <div className="stat">
          <span className="muted small">{t('cs.owing')}</span>
          <strong>{owing.length}</strong>
        </div>
        <div className="stat">
          <span className="muted small">{t('cs.outstanding')}</span>
          <strong>{money(owedTotal)}</strong>
        </div>
      </div>

      <div className="search-row">
        <input
          className="input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('cs.searchPlaceholder')}
          aria-label={t('cs.searchAria')}
        />
        <button
          className="btn"
          style={{ flex: '0 0 auto', paddingInline: 16 }}
          onClick={() => setDraft({ name: '', nameKn: '', phone: '', address: '', notes: '', more: [], whatsapp: '', aliases: '', town: '' })}
        >
          {t('common.new')}
        </button>
      </div>

      {/* Which customers: one chip at a time, each with how many it holds. */}
      <div className="stock-chips" role="group" aria-label={t('cs.showAria')} style={{ flexWrap: 'wrap', alignItems: 'center', margin: '0 0 8px' }}>
        {CUSTOMER_SHOWS.map((s) => (
          <button
            key={s}
            type="button"
            className={'pay-all' + (view.show === s ? ' on' : '')}
            aria-pressed={view.show === s}
            onClick={() => setView({ show: s })}
          >
            {showWords[s]} ({counts[s]})
          </button>
        ))}
      </div>
      {/* "Not come for N days": billed before, but not since the cutoff; longest gone first. */}
      {notCome != null ? (
        <div className="stock-chips" style={{ flexWrap: 'wrap', alignItems: 'center', margin: '0 0 8px' }}>
          <span className="muted small">{t('cs.notCome')}</span>
          {[7, 15, 30].map((n) => (
            <button
              key={n}
              type="button"
              className={'pay-all' + (notCome === n ? ' on' : '')}
              aria-pressed={notCome === n}
              onClick={() => { setView({ days: n }); setCustomDays(''); }}
            >
              {t('cs.notComeDays', { n })}
            </button>
          ))}
          <input
            className="input"
            style={{ width: 90 }}
            inputMode="numeric"
            placeholder={t('cs.notComeCustom')}
            aria-label={t('cs.notComeAria')}
            value={customDays}
            onChange={(e) => {
              const v = e.target.value.replace(/\D/g, '').slice(0, 4);
              setCustomDays(v);
              const n = Number(v);
              if (n >= 1) setView({ days: n });
            }}
          />
        </div>
      ) : null}
      <div className="stock-chips" style={{ alignItems: 'center', margin: '0 0 12px' }}>
        <label className="muted small" htmlFor="cs-sort">{t('cs.sortBy')}</label>
        <select
          id="cs-sort"
          className="input"
          style={{ width: 'auto' }}
          value={view.sort}
          onChange={(e) => {
            const sort = e.target.value as CustomerSort;
            setView({ sort, dir: defaultDir(sort) });
          }}
        >
          {CUSTOMER_SORTS.map((s) => <option key={s} value={s}>{sortWords[s]}</option>)}
        </select>
        <button
          type="button"
          className="pay-all"
          aria-label={view.dir === 'asc' ? t('cs.sortAsc') : t('cs.sortDesc')}
          title={view.dir === 'asc' ? t('cs.sortAsc') : t('cs.sortDesc')}
          onClick={() => setView({ dir: view.dir === 'asc' ? 'desc' : 'asc' })}
        >
          {view.dir === 'asc' ? '↑' : '↓'}
        </button>
        {view.show !== 'all' || query.trim() ? <span className="muted small">{t('cs.shownCount', { n: results.length })}</span> : null}
      </div>
      {notCome != null ? (
        <p className="muted small" style={{ margin: '0 0 8px' }}>
          {results.length === 0 ? t('cs.notComeNone', { n: notCome }) : t('cs.notComeCount', { n: results.length, days: notCome })}
        </p>
      ) : null}

      {loading ? (
        <p className="muted center small">{t('cs.loading')}</p>
      ) : results.length === 0 ? (
        <Empty icon={<CustomersIcon />}>
          {customers.length === 0 ? t('cs.noneYet') : t('cs.nobody')}
        </Empty>
      ) : (
        <div className="list">
          {page.rows.map((c, i) => {
            const quiet = daysSince(c.lastVisit);
            const who = customerName(c, shop.lang) || c.phone || t('cs.unnamed');
            const wa = whatsappNumber(c);
            // Sorted by town: each town's customers under its own heading.
            const townHead = view.sort === 'town' && (i === 0 || townOf(results[i - 1]!).toLowerCase() !== townOf(c).toLowerCase());
            return (
              <div key={c.id}>
              {townHead ? (
                townEdit && townOf(c) && townEdit.from.toLowerCase() === townOf(c).toLowerCase() ? (
                  <form
                    className="row town-head"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!townEdit.to.trim()) return;
                      api.renameTown(townEdit.from, townEdit.to.trim())
                        .then(() => { setTownEdit(null); return load(); })
                        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
                    }}
                  >
                    <input className="input grow" autoFocus aria-label={t('cs.town')} value={townEdit.to} onChange={(e) => setTownEdit({ ...townEdit, to: e.target.value })} />
                    <button type="submit" className="btn slim" disabled={!townEdit.to.trim()}>{t('common.save')}</button>
                    <button type="button" className="btn plain slim" onClick={() => setTownEdit(null)}>{t('common.cancel')}</button>
                  </form>
                ) : townOf(c) ? (
                  <button type="button" className="btn plain slim town-head" title={t('cs.renameTown', { town: townOf(c) })} aria-label={t('cs.renameTown', { town: townOf(c) })}
                    onClick={() => setTownEdit({ from: townOf(c), to: townOf(c) })}>
                    {townOf(c)} ✏️
                  </button>
                ) : <div className="muted small town-head">{t('cs.noTown')}</div>
              ) : null}
              <button className="list-row" onClick={() => void openCustomer(c)}>
                <span className="grow">
                  <span style={{ display: 'block', fontWeight: 700 }}>
                    {customerName(c, shop.lang) || t('cs.unnamed')}
                    {giftOf(c, giftYear()) ? <span title={t('cs.giftGivenShort')}> 🎁</span> : null}
                  </span>
                  <span className="muted small">
                    {townOf(c) && view.sort !== 'town' ? townOf(c) + ' · ' : ''}
                    {c.phone || t('cs.noNumber')} ·{' '}
                    {/* A visit with no bill (a payment, a balance update) still says when (build 115). */}
                    {(reachOut && c.billCount === 0
                      ? t('cs.neverBilled')
                      : c.billCount === 0
                      ? t('cs.noBillsYet')
                      : (c.billCount === 1 ? t('cs.oneBill') : t('cs.nBills', { n: c.billCount }))) +
                        (quiet == null ? '' : quiet === 0 ? t('cs.lastInToday') : quiet === 1 ? t('cs.lastInYesterday') : t('cs.lastInDays', { n: quiet }))}
                  </span>
                </span>
                <span style={{ textAlign: 'right' }}>
                  {/* Bills plus any old balance (build 110), the total the profile shows. */}
                  <span style={{ display: 'block', fontWeight: 700 }}>{money(customerTotal(c))}</span>
                  {c.balance !== 0 ? (
                    <span className="small" style={{ color: c.balance > 0 ? 'var(--danger)' : 'var(--soft)' }}>
                      {c.balance > 0 ? t('cs.owes') : t('cs.credit')}
                      {money(Math.abs(c.balance))}
                    </span>
                  ) : (
                    <span className="muted small">{t('cs.settled')}</span>
                  )}
                </span>
              </button>
              {reachOut && (c.phone || wa) ? (
                <div className="stock-chips" style={{ margin: '4px 0 8px' }}>
                  {c.phone ? (
                    <a className="pay-all" href={'tel:' + c.phone} aria-label={t('cs.callAria', { name: who })}>
                      📞 {t('cs.call')}
                    </a>
                  ) : null}
                  {wa ? (
                    <a className="pay-all" href={'https://wa.me/' + wa} target="_blank" rel="noopener" aria-label={t('cs.whatsappAria', { name: who })}>
                      {t('cust.whatsapp')}
                    </a>
                  ) : null}
                </div>
              ) : null}
              </div>
            );
          })}
          {page.foot}
        </div>
      )}

      {bill ? (
        <BillDialog
          bill={bill}
          onClose={() => setBill(null)}
          onCancelled={(cancelled) => {
            // Rewrite the row in the open customer's list, and refresh their running figures --
            // cancelling took money back out of them.
            setOpen((prev) =>
              prev
                ? { ...prev, bills: prev.bills.map((b) => (b.no === cancelled.no ? cancelled : b)) }
                : prev,
            );
            void load();
          }}
        />
      ) : null}

      {open ? (
        <Dialog
          title={customerName(open.customer, shop.lang) || open.customer.phone || t('cs.customers')}
          onClose={() => { setRemoving(false); setOpen(null); }}
          footer={removing ? (
            /* The footer becomes the question rather than a second dialog on top. */
            <>
              <button className="btn plain" onClick={() => setRemoving(false)}>{t('common.cancel')}</button>
              <button className="btn danger" onClick={() => void remove(open.customer)}>
                {t('cs.removeCustomer')}
              </button>
            </>
          ) : (
            <>
              <button className="btn plain" onClick={() => setOpen(null)}>{t('common.close')}</button>
              <button className="btn danger" onClick={() => setRemoving(true)}>
                {t('cs.removeCustomer')}
              </button>
              <button
                className="btn"
                onClick={() =>
                  setDraft({
                    id: open.customer.id,
                    name: open.customer.name,
                    nameKn: open.customer.nameKn ?? '',
                    address: open.customer.address ?? '',
                    notes: open.customer.notes ?? '',
                    phone: open.customer.phone,
                    more: customerPhones(open.customer).slice(1),
                    whatsapp: open.customer.whatsapp ?? '',
                    aliases: (open.customer.aliases ?? []).join(', '),
                    preferred: open.customer.preferredName ?? '',
                    town: open.customer.town ?? '',
                  })
                }
              >
                {t('common.edit')}
              </button>
              {/* A bill with this customer on it, straight from their profile. */}
              <button className="btn primary" onClick={() => void makeBill(open.customer)}>
                🧾 {t('cs.makeBill')}
              </button>
            </>
          )}
        >
          {removing ? <p className="notice">{t('cs.removeNote')}</p> : null}
          {/* Build 110: Total transaction is the bills plus the old balance, Paid the money actually
              received, so Total - Paid is the Balance (customerTotals). */}
          <div className="stat-row" style={{ marginBottom: 12 }}>
            <div className="stat">
              <span className="muted small">{t('cs.totalTransaction')}</span>
              <strong>{money(customerTotals(open.customer, open.payments).total)}</strong>
            </div>
            <div className="stat">
              <span className="muted small">{t('cs.paid')}</span>
              <strong>{money(customerTotals(open.customer, open.payments).paid)}</strong>
            </div>
            <div className="stat">
              <span className="muted small">{t('cs.balance')}</span>
              <strong>{money(customerTotals(open.customer, open.payments).balance)}</strong>
            </div>
          </div>
          {customerTotals(open.customer, open.payments).old > 0 ? (
            <p className="muted small" style={{ marginTop: -6 }}>{t('cs.oldIncluded', { amount: money(customerTotals(open.customer, open.payments).old) })}</p>
          ) : null}

          <p className="muted small">
            {open.customer.phone ? customerPhones(open.customer).join(', ') + ' · ' : ''}
            {t('cs.since', { date: stamp(open.customer.since) })}
            {open.customer.lastVisit ? t('cs.lastVisit', { date: stamp(open.customer.lastVisit) }) : ''}
          </p>

          {open.customer.aliases?.length ? (
            <p className="muted small"><strong>{t('cs.alsoCalled', { names: open.customer.aliases.join(', ') })}</strong></p>
          ) : null}
          {townOf(open.customer) ? <p className="muted small">{t('cs.townLine', { town: townOf(open.customer) })}</p> : null}
          {/* Kept in the app, never on the paper: a 58mm roll has no room for either. */}
          {open.customer.address ? (
            <p className="muted small" style={{ whiteSpace: 'pre-wrap' }}>
              <strong>{t('cs.address')}:</strong> {open.customer.address}
            </p>
          ) : null}
          {open.customer.notes ? (
            <p className="muted small" style={{ whiteSpace: 'pre-wrap' }}>
              <strong>{t('cs.notes')}:</strong> {open.customer.notes}
            </p>
          ) : null}

          {open.customer.whatsapp ? (
            <p className="muted small"><strong>{t('cust.whatsapp')}:</strong> {open.customer.whatsapp}</p>
          ) : null}

          {/* This year's Diwali gift (build 106): given or not, at a glance on the profile. */}
          {(() => {
            const year = giftYear();
            const gift = giftOf(open.customer, year);
            const earlier = (open.customer.gifts ?? []).filter((g) => g.year !== year).map((g) => g.year);
            return (
              <div className={'card gift-card' + (gift ? ' given' : '')} style={{ padding: 12, marginBottom: 12 }}>
                <p style={{ fontWeight: 700, margin: '0 0 4px' }}>🎁 {t('cs.gift', { year })}</p>
                {gift ? (
                  <>
                    <p style={{ margin: '0 0 6px', fontSize: '1.1rem', fontWeight: 700, color: 'var(--brand-700)' }}>
                      ✓ {t('cs.giftGiven', { date: stamp(gift.at) })}{gift.note ? ' · ' + gift.note : ''}
                    </p>
                    <button className="btn plain slim" disabled={giftBusy}
                      onClick={() => { if (window.confirm(t('cs.giftUndoAsk', { year }))) void markGift(false); }}>
                      {t('cs.giftUndo')}
                    </button>
                  </>
                ) : (
                  <>
                    <p className="muted" style={{ margin: '0 0 6px', fontWeight: 700 }}>{t('cs.giftNone')}</p>
                    <div className="row" style={{ gap: 8, flexWrap: 'wrap' }}>
                      <input className="input" style={{ flex: 1, minWidth: 160 }} value={giftNote} placeholder={t('cs.giftNote')}
                        onChange={(e) => setGiftNote(e.target.value)} />
                      <button className="btn" disabled={giftBusy} onClick={() => void markGift(true)}>{t('cs.giftMark')}</button>
                    </div>
                  </>
                )}
                {earlier.length ? <p className="muted small" style={{ margin: '6px 0 0' }}>{t('cs.giftEarlier', { years: earlier.join(', ') })}</p> : null}
              </div>
            );
          })()}

          {slip ? (
            <div className="card pay-slip" style={{ padding: 12, marginBottom: 12 }}>
              <p style={{ fontWeight: 700, margin: '0 0 4px' }}>{t('pay.slip')}</p>
              {slip.saved ? <p className="notice">{t('pay.slipSaved', { amount: money(slip.payment.amount) })}</p> : null}
              {slip.error ? <p className="error">{slip.error}</p> : null}
              {slip.done ? <p className="muted small">{slip.done}</p> : null}
              <p style={{ margin: '4px 0', fontSize: 22, fontWeight: 700 }}>{money(slip.payment.amount)}</p>
              <p className="muted small" style={{ marginTop: 0 }}>
                {stamp(slip.payment.at)}
                {howOf(slip.payment.amount, slip.payment.digital) ? ' · ' + howOf(slip.payment.amount, slip.payment.digital) : ''}
                {slip.payment.note ? ' · ' + slip.payment.note : ''}
              </p>
              <p className="muted small">
                {slipFigures(slip.payment)}
              </p>
              <p style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 0 }}>
                <button className="btn" disabled={printer.busy} onClick={() => printSlip(slip.payment)}>
                  {printer.busy ? t('hist.printing') : t('pay.print')}
                </button>
                <button className="btn plain" disabled={printer.busy} onClick={() => shareSlip(slip.payment)}>
                  {t('hist.share')}
                </button>
                <button className="btn plain" onClick={() => whatsappSlip(slip.payment)}>{t('wa.send')}</button>
                <button className="btn plain" onClick={() => { const p = slip.payment; setSlip(null); void cancelPayment(p); }}>
                  {t('pay.cancel')}
                </button>
                <button className="btn plain" onClick={() => setSlip(null)}>{t('common.close')}</button>
              </p>
            </div>
          ) : null}

          {pay ? (
            <div className="card" style={{ padding: 12, marginBottom: 12 }}>
              <p style={{ fontWeight: 700, margin: '0 0 4px' }}>{pay.set ? t('pay.setAdd') : t('pay.receive')}</p>
              {pay.set ? <p className="muted small" style={{ marginTop: 0 }}>{t('pay.setHint')}</p> : null}
              {pay.error ? <p className="error">{pay.error}</p> : null}
              <div className="field">
                <label htmlFor="p-amount">{pay.set ? t('pay.setAmount') : t('pay.cash')}</label>
                <input id="p-amount" className="input" inputMode="decimal" value={pay.amount} autoFocus
                  onChange={(e) => setPay({ ...pay, amount: e.target.value, error: null })} />
              </div>
              {pay.set ? null : (
                <div className="field">
                  <label htmlFor="p-digital">{t('pay.digital')}</label>
                  <input id="p-digital" className="input" inputMode="decimal" value={pay.digital}
                    onChange={(e) => setPay({ ...pay, digital: e.target.value, error: null })} />
                </div>
              )}
              {paySum ? <p className="notice small pay-sum">{t('pay.sum', { amount: money(paySum) })}</p> : null}
              <div className="field">
                <label htmlFor="p-when">{t('pay.when')}</label>
                {/* The browser's own calendar and clock (build 105). */}
                <input id="p-when" className="input" type="datetime-local" style={{ maxWidth: 260 }}
                  value={pay.when.replace(' ', 'T')}
                  max={localInput().replace(' ', 'T')}
                  onChange={(e) => setPay({ ...pay, when: e.target.value, error: null })} />
              </div>
              {balancePreview ? (
                <p className="notice small pay-preview">
                  {t('pay.setWas', { amount: money(balancePreview.before) })}
                  {balancePreview.target == null ? null : ' · '}
                  {balancePreview.target == null ? null
                    : balancePreview.change > 0 ? t('pay.setAdds', { amount: money(balancePreview.change) })
                    : balancePreview.change < 0 ? t('pay.setPays', { amount: money(-balancePreview.change) })
                    : t('pay.setSame')}
                </p>
              ) : null}
              <div className="field">
                <label htmlFor="p-note">{t('pay.note')}</label>
                <input id="p-note" className="input" value={pay.note}
                  onChange={(e) => setPay({ ...pay, note: e.target.value })} />
              </div>
              <button className="btn plain" onClick={() => setPay(null)}>{t('common.cancel')}</button>{' '}
              <button className="btn" onClick={() => void receive()}>{pay.set ? t('pay.setSave') : t('pay.save')}</button>
            </div>
          ) : (
            <p>
              <button className="btn plain" onClick={() => setPay({ amount: '', digital: '', when: localInput(), note: '', error: null })}>
                {t('pay.receive')}
              </button>{' '}
              <button className="btn plain" onClick={() => setPay({ amount: '', digital: '', when: localInput(), note: '', error: null, set: true })}>
                {t('pay.setAdd')}
              </button>{' '}
              <button className="btn plain" onClick={() => setCard(card ? null : { done: null, error: null })}>
                ▦ {t('cs.qr')}
              </button>
            </p>
          )}

          {card ? (
            <div className="card customer-card" style={{ padding: 12, marginBottom: 12 }}>
              <p style={{ fontWeight: 700, margin: '0 0 4px' }}>{t('cs.qr')}</p>
              <p className="muted small" style={{ marginTop: 0 }}>{t('cs.qrHint')}</p>
              {card.error ? <p className="error">{card.error}</p> : null}
              {card.done ? <p className="muted small">{card.done}</p> : null}
              <div style={{ maxWidth: 280 }}>
                <ReceiptView doc={buildCustomerCard(open.customer, shop.settings, labelRoll)} />
              </div>
              {ROLL_BOXES.map((k) => (
                <label className="row" key={k} style={{ gap: 8, alignItems: 'center', marginTop: 8 }}>
                  <span className="muted small">{rollLabel[k]}</span>
                  <input className="input" style={{ maxWidth: 90 }} inputMode="decimal" value={rollText[k]}
                    onChange={(e) => typeRoll(k, e.target.value)} />
                </label>
              ))}
              <p className="muted small" style={{ margin: '6px 0 0' }}>{t('cs.labelCreep')}</p>
              <p style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 0 }}>
                <button className="btn" disabled={printer.busy}
                  onClick={() => void cardDo(() => printer.printCard(open.customer, shop.settings, labelRoll), t('hist.couldNotPrint'), t('cs.qrPrinted'))}>
                  {printer.busy ? t('hist.printing') : t('cs.qrPrint')}
                </button>
                <button className="btn plain" disabled={printer.busy}
                  onClick={() => void cardDo(() => printer.shareCard(open.customer, shop.settings, labelRoll), t('pay.couldNotShare'))}>
                  {t('hist.share')}
                </button>
                <button className="btn plain" onClick={() => setCard(null)}>{t('common.close')}</button>
              </p>
            </div>
          ) : null}

          {/* Bills and payments in one list, newest first by date (build 109). */}
          {open.bills.length === 0 && (open.payments ?? []).length === 0 ? (
            <p className="muted small">{t('cs.noBills')}</p>
          ) : (
            <div className="list">
              {timeline.entries.map((e) => {
                if (e.kind === 'payment') {
                  const p = e.payment;
                  return (
                /* A payment opens its slip (print, share, cancel); an old balance asks to remove it. */
                <button key={'p' + p.id} className="list-row"
                  onClick={() => (p.kind === 'oldBalance' || p.cancelled
                    ? void cancelPayment(p)
                    : setSlip({ payment: p, saved: false, done: null, error: null }))}
                  title={p.cancelled ? '' : p.kind === 'oldBalance' ? t('pay.cancel') : t('pay.slip')}>
                  <span className="grow">
                    <span style={{ display: 'block' }}>{p.kind === 'oldBalance' ? t('pay.oldRow') : t('pay.row')}</span>
                    <span className="muted small">
                      {stamp(p.at)}{howOf(p.amount, p.digital) ? ' · ' + howOf(p.amount, p.digital) : ''}{p.note ? ' · ' + p.note : ''}{p.cancelled ? ' · ' + t('pay.cancelled') : ''}
                    </span>
                  </span>
                  <span style={{ fontWeight: 700, textDecoration: p.cancelled ? 'line-through' : undefined }}>
                    {money(Math.abs(p.amount))}
                  </span>
                </button>
                  );
                }
                const b = e.bill;
                return (
                /* Tappable: what was printed, and cancelling it. */
                <button key={'b' + b.no} className="list-row" onClick={() => setBill(b)}>
                  <span className="grow">
                    <span style={{ display: 'block' }}>{t('hist.billNo', { no: b.no })}</span>
                    <span className="muted small">
                      {stamp(b.at)}
                      {b.cancelled ? ' · ' + t('hist.cancelled') : ''}
                    </span>
                  </span>
                  <span style={{ textAlign: 'right' }}>
                    <span style={{ display: 'block', fontWeight: 700 }}>
                      {b.cancelled ? '—' : money(b.total)}
                    </span>
                    {!b.cancelled && b.paid !== b.total ? (
                      <span className="muted small">{t('cs.paidOf', { amount: money(b.paid) })}</span>
                    ) : null}
                  </span>
                </button>
                );
              })}
              <MoreRow left={timeline.left} busy={timeline.busy} onMore={timeline.next} at={timeline.entries.length + '/' + open.bills.length} />
            </div>
          )}
        </Dialog>
      ) : null}

      {draft ? (
        <Dialog
          title={draft.id ? t('cs.editTitle') : t('cs.newTitle')}
          onClose={() => setDraft(null)}
          footer={
            <>
              <button className="btn plain" onClick={() => setDraft(null)}>{t('common.cancel')}</button>
              <button className="btn" onClick={() => void save()}>{t('common.save')}</button>
            </>
          }
        >
          <div className="stack">
            {/* Kannada without a Kannada keyboard: see ScriptField. The name is stored exactly
                as it ends up here, and typing English still finds it either way. */}
            <ScriptField
              key={draft.id ?? 'new'}
              id="c-name"
              label={t('cs.name')}
              value={draft.name}
              onChange={(name) => setDraft((d) => (d ? { ...d, name } : d))}
              autoFocus
            />
            {/* Typed on a Kannada keypad. Either box will do, and whichever is filled is what
                shows -- so a customer entered before this existed needs no revisiting. */}
            <div className="field">
              <label htmlFor="c-name-kn">{t('cs.nameKn')}</label>
              <input
                id="c-name-kn"
                className="input"
                value={draft.nameKn}
                onChange={(e) => setDraft((d) => (d ? { ...d, nameKn: e.target.value } : d))}
              />
            </div>
            <div className="field">
              <label htmlFor="c-phone">{t('cs.phone')}</label>
              <input
                id="c-phone"
                className="input"
                inputMode="tel"
                value={draft.phone}
                onChange={(e) => setDraft({ ...draft, phone: e.target.value })}
              />
            </div>
            {draft.more.map((num, i) => (
              <div className="field" key={i}>
                <label htmlFor={'c-phone-' + i}>{t('cust.phones') + ' ' + (i + 2)}</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input id={'c-phone-' + i} className="input" inputMode="tel" value={num}
                    onChange={(e) => setDraft({ ...draft, more: draft.more.map((m, j) => (j === i ? e.target.value : m)) })} />
                  <button className="btn plain" aria-label={t('cust.removePhone')}
                    onClick={() => setDraft({ ...draft, more: draft.more.filter((_, j) => j !== i) })}>×</button>
                </div>
              </div>
            ))}
            {draft.more.length < 7 ? (
              <p>
                <button className="btn plain" onClick={() => setDraft({ ...draft, more: [...draft.more, ''] })}>
                  {t('cust.addPhone')}
                </button>
              </p>
            ) : null}
            <div className="field">
              <label htmlFor="c-wa">{t('cust.whatsapp')}</label>
              <input id="c-wa" className="input" inputMode="tel" value={draft.whatsapp}
                onChange={(e) => setDraft({ ...draft, whatsapp: e.target.value })} />
              <span className="muted small">{t('cust.whatsappHint')}</span>
            </div>
            {/* Both kept in the app only: a 58mm roll has no room for an address. */}
            <div className="field">
              <label htmlFor="c-address">{t('cs.address')}</label>
              <textarea
                id="c-address"
                className="input"
                rows={2}
                value={draft.address}
                onChange={(e) => setDraft({ ...draft, address: e.target.value })}
              />
            </div>
            <div className="field">
              <label htmlFor="c-preferred">{t('cs.preferredName')}</label>
              <input id="c-preferred" className="input" value={draft.preferred ?? ''} maxLength={60}
                onChange={(e) => setDraft({ ...draft, preferred: e.target.value })} />
              <span className="muted small">{t('cs.preferredHint')}</span>
            </div>
            <div className="field">
              <label htmlFor="c-aliases">{t('cs.aliases')}</label>
              <input id="c-aliases" className="input" value={draft.aliases} maxLength={300}
                onChange={(e) => setDraft({ ...draft, aliases: e.target.value })} />
              <span className="muted small">{t('cs.aliasesHint')}</span>
            </div>
            <div className="field">
              <label htmlFor="c-town">{t('cs.town')}</label>
              <input id="c-town" className="input" list="c-towns" value={draft.town} maxLength={60}
                onChange={(e) => setDraft({ ...draft, town: e.target.value })} />
              {/* The towns already in the book, so the same place is not typed three ways. */}
              <datalist id="c-towns">
                {knownTowns(customers).map((town) => <option key={town} value={town} />)}
              </datalist>
            </div>
            <div className="field">
              <label htmlFor="c-notes">{t('cs.notes')}</label>
              <textarea
                id="c-notes"
                className="input"
                rows={3}
                value={draft.notes}
                onChange={(e) => setDraft({ ...draft, notes: e.target.value })}
              />
              <p className="muted small">{t('cs.notesHint')}</p>
            </div>
            {draft.id ? null : (
              <div className="field">
                <label htmlFor="c-old">{t('cs.oldBalance')}</label>
                <input id="c-old" className="input" inputMode="decimal" value={draft.old ?? ''}
                  onChange={(e) => setDraft({ ...draft, old: e.target.value })} />
                <p className="muted small">{t('pay.oldHint')}</p>
              </div>
            )}
            {draft.id ? (
              <button
                className="btn danger"
                style={{ width: '100%' }}
                onClick={() => {
                  const existing = customers.find((c) => c.id === draft.id);
                  if (existing) void remove(existing);
                }}
              >
                {t('cs.removeCustomer')}
              </button>
            ) : null}
            <p className="muted small" style={{ margin: 0 }}>
              {t('cs.removeNote')}
            </p>
          </div>
        </Dialog>
      ) : null}
    </div>
  );
}
