import { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert, FlatList, Linking, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  CUSTOMER_SHOWS, CUSTOMER_SORTS, customerShowCounts, defaultDir, filterCustomers, knownTowns, readCustomerView, townOf,
  type CustomerShow, type CustomerSort, type CustomerView,
  checkCustomer, customerMatches, customerName, customerPhones, localInput, money, parseLocalInput,
  stamp, type Bill, type Customer, type Payment, whatsappNumber, customerTotal, customerTotals, type PaymentSlip,
  balanceAsOf, balanceStep, parseBalance, buildCustomerCard, giftOf, giftYear, readLabelRoll, LABEL_GAP_MM, LABEL_TOP_MM, amountOf, howSaid, round2,
  daysAgo,
} from '@shridhar/shared';
import { ReceiptView } from '../components/ReceiptView';
import { DateTimeField } from '../components/DateTimeField';
import { BillDialog } from '../components/BillDialog';
import { Dialog } from '../components/Dialog';
import { ScriptField } from '../components/ScriptField';
import { Button, Empty, ErrorText, Field, Notice } from '../components/ui';
import { MoreRow } from '../components/More';
import { ApiError, api } from '../lib/api';
import { useTimeline, type OpenCustomer } from '../lib/usePages';
import { useShop } from '../lib/useShop';
import { usePrint } from '../lib/usePrint';
import { C, R } from '../theme';
import { CustomersIcon } from '../components/Icons';

/** Where this device keeps the sticker roll's three sizes. */
const ROLL_KEY = { height: 'shridhar.labelMm', gap: 'shridhar.labelGapMm', top: 'shridhar.labelTopMm' } as const;
type RollBox = keyof typeof ROLL_KEY;
const ROLL_BOXES: RollBox[] = ['height', 'gap', 'top'];

/** Where this device keeps the Customers screen's filter and sort. */
const VIEW_KEY = 'shridhar.customerView';

/** Calendar days since a visit (build 115): yesterday evening is 1, not 0. */
function daysSince(iso: string | null): number | null {
  return daysAgo(iso);
}

/** No rows while the first load runs: the empty list says it is loading. */
const NOBODY: Customer[] = [];

export function CustomersScreen({ onOpenBill }: { onOpenBill?: () => void } = {}) {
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
  const [draft, setDraft] =
    useState<{
      id?: string; name: string; nameKn: string; phone: string; address: string; notes: string;
      /** A new customer's old balance, as typed (build 101). */
      old?: string;
      /** Numbers after the first, and the WhatsApp one. */
      more: string[]; whatsapp: string;
      /** Other names as typed, separated by commas; and the town. */
      aliases: string; town: string;
      /** What the shop calls them (build 115). */
      preferred?: string;
    } | null>(null);
  /** The "Receive payment" form, open for the customer being looked at. */
  /**
   * Money received, or (build 105) "Update balance": `amount` is then what they owe in all on that
   * day, and the difference is recorded.
   */
  const [pay, setPay] = useState<{ amount: string; digital: string; when: string; note: string; error: string | null; set?: boolean } | null>(null);
  const [paying, setPaying] = useState(false);
  /** A payment's slip (build 102): printed or shared, straight after it is taken or from the list. */
  const [slip, setSlip] = useState<{ payment: Payment; saved: boolean; done: string | null; error: string | null } | null>(null);
  const printer = usePrint();
  /** The one bill being looked at, from this customer's list. */
  const [bill, setBill] = useState<Bill | null>(null);

  /** The list on screen stays while it reloads: "Loading" is for the first time only (build 118). */
  const load = useCallback(async () => {
    try {
      setCustomers(await api.listCustomers());
      await shop.refreshInactive();
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [shop]);

  useEffect(() => {
    void load();
    // On mount, and again whenever the books are emptied. Every tab stays mounted, so without
    // that second trigger this screen kept showing the list it fetched when the app started --
    // which is exactly what an erase looked like from the counter: nothing happening.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shop.dataVersion]);

  /*
   * Which customers show and in what order (shared/src/customerFilters.ts), remembered on this
   * tablet. Worked out here from the full list, so the server is asked nothing more.
   */
  const [view, setViewState] = useState<CustomerView>(() => readCustomerView(null));
  useEffect(() => {
    AsyncStorage.getItem(VIEW_KEY)
      .then((raw) => { if (raw) setViewState(readCustomerView(JSON.parse(raw))); })
      .catch(() => undefined);
  }, []);
  const setView = (patch: Partial<CustomerView>) => setViewState((v) => {
    const next = { ...v, ...patch };
    void AsyncStorage.setItem(VIEW_KEY, JSON.stringify(next)).catch(() => undefined);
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
  const counts = useMemo(() => customerShowCounts(customers, view.days), [customers, view.days]);

  // The figures above the list are the list's own: the filter and the search narrow them too.
  const owing = results.filter((c) => c.balance > 0);
  const showWords: Record<CustomerShow, string> = {
    all: t('cs.showAll'), owes: t('cs.showOwes'), advance: t('cs.showAdvance'),
    notCome: t('cs.showNotCome'), never: t('cs.showNever'), new: t('cs.showNew'),
    gifted: t('cs.showGifted', { year: giftYear() }), noGift: t('cs.showNoGift'),
  };
  const sortWords: Record<CustomerSort, string> = {
    name: t('cs.sortName'), town: t('cs.sortTown'), balance: t('cs.sortBalance'), lastVisit: t('cs.sortLastVisit'),
    billed: t('cs.sortBilled'), bills: t('cs.sortBills'),
  };

  const quietList = shop.inactive
    .slice(0, 6)
    .map((c) => {
      const who = customerName(c, shop.lang) || c.phone || t('cs.unnamed');
      const when = t('cs.inactiveRow', { n: daysSince(c.lastVisit) ?? 0 });
      const owes = c.balance > 0 ? t('cs.inactiveOwes', { amount: money(c.balance) }) : '';
      return '• ' + who + ' — ' + when + owes;
    })
    .join('\n');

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

  const removeCustomer = async (id: string) => {
    try {
      await api.deleteCustomer(id);
      setRemoving(false);
      setDraft(null);
      setOpen(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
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
    if (amount == null || amount <= 0) {
      setPay({ ...pay, error: t('pay.enterAmount') });
      return;
    }
    const at = parseLocalInput(pay.when);
    if (!at) {
      setPay({ ...pay, error: t('pay.badWhen') });
      return;
    }
    setPaying(true);
    try {
      const taken = (await api.receivePayment(open.customer.id, { amount, digital: payDigital ?? 0, at, note: pay.note.trim() })).payment;
      setPay(null);
      setOpen(await api.getCustomer(open.customer.id));
      // Money taken: its slip, ready to print or share for the customer standing there.
      setSlip({ payment: taken, saved: true, done: null, error: null });
      await load();
    } catch (e) {
      setPay({ ...pay, error: e instanceof Error ? e.message : String(e) });
    } finally {
      setPaying(false);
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
    setPaying(true);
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
    } finally {
      setPaying(false);
    }
  };

  const askCancelPayment = (p: Payment) => {
    if (p.cancelled || !open) return;
    Alert.alert(t('pay.cancel'), p.kind === 'oldBalance' ? t('pay.oldCancelAsk', { amount: money(-p.amount) }) : t('pay.cancelAsk', { amount: money(p.amount) }), [
      { text: t('common.close'), style: 'cancel' },
      {
        text: t('pay.cancel'),
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await api.cancelPayment(p.id);
              setOpen(await api.getCustomer(open.customer.id));
              await load();
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            }
          })();
        },
      },
    ]);
  };

  // Another customer (or none): the slip on show belonged to the last one.
  useEffect(() => { setSlip(null); setCard(null); setGiftNote(''); }, [open?.customer.id]);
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
  /** The roll of stickers in mm, as typed: height (build 107), gap and top (build 121). Kept on the device. */
  const [rollText, setRollText] = useState({ height: '25', gap: String(LABEL_GAP_MM), top: String(LABEL_TOP_MM) });
  useEffect(() => {
    for (const k of ROLL_BOXES) {
      void AsyncStorage.getItem(ROLL_KEY[k]).then((v) => { if (v) setRollText((r) => ({ ...r, [k]: v })); }).catch(() => undefined);
    }
  }, []);
  const typeRoll = (k: RollBox, v: string) => {
    const clean = v.replace(/[^\d.]/g, '').slice(0, 5);
    setRollText((r) => ({ ...r, [k]: clean }));
    void AsyncStorage.setItem(ROLL_KEY[k], clean).catch(() => undefined);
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

  const openCustomer = async (c: Customer) => {
    try {
      setOpen(await api.getCustomer(c.id));
    } catch (e) {
      // Gone from the book (erased, or removed on another device): the list was old, so fetch it again.
      if (e instanceof ApiError && e.status === 404) {
        void load();
        return;
      }
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <View style={styles.wrap}>
      {/* Only the customers near the screen are drawn (build 118), however many there are. */}
      <FlatList
        data={loading ? NOBODY : results}
        keyExtractor={(c) => c.id}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
        // A town being renamed is a text box in a row: rows are not taken apart while it is typed in.
        removeClippedSubviews={false}
        ListHeaderComponent={<View>
        {error ? <ErrorText>{error}</ErrorText> : null}

        {shop.inactive.length > 0 ? (
          <Notice>
            {(shop.inactive.length === 1
              ? t('cs.inactiveOne', { days: shop.settings.inactiveAfterDays })
              : t('cs.inactiveMany', { n: shop.inactive.length, days: shop.settings.inactiveAfterDays })) +
              '\n' +
              quietList}
          </Notice>
        ) : null}
        {shop.inactive.length > 0 ? (
          <View style={[styles.chips, { marginBottom: 12 }]}>
            {shop.inactive.slice(0, 6).map((c) => {
              const who = customerName(c, shop.lang) || c.phone || t('cs.unnamed');
              return (
                <Pressable
                  key={c.id}
                  style={styles.chip}
                  accessibilityRole="button"
                  accessibilityLabel={t('cs.dismissOne', { name: who })}
                  onPress={() => void shop.dismissInactive([c.id])}
                >
                  <Text style={styles.chipText}>{who + '  ×'}</Text>
                </Pressable>
              );
            })}
            <Pressable
              style={styles.chip}
              accessibilityRole="button"
              onPress={() => void shop.dismissInactive(shop.inactive.map((c) => c.id))}
            >
              <Text style={styles.chipText}>{t('cs.dismissAll')}</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.stats}>
          <View style={styles.stat}>
            <Text style={styles.statLabel}>{t('cs.customers')}</Text>
            <Text style={styles.statValue}>{results.length}</Text>
          </View>
          <View style={styles.stat}>
            <Text style={styles.statLabel}>{t('cs.owing')}</Text>
            <Text style={styles.statValue}>{owing.length}</Text>
          </View>
          <View style={styles.stat}>
            <Text style={styles.statLabel}>{t('cs.outstanding')}</Text>
            <Text style={styles.statValue}>{money(owing.reduce((s, c) => s + c.balance, 0))}</Text>
          </View>
        </View>

        <View style={styles.bar}>
          <TextInput
            style={styles.search}
            value={query}
            onChangeText={setQuery}
            placeholder={t('cs.searchPlaceholder')}
            placeholderTextColor={C.soft}
          />
          <Button label={t('common.new')} onPress={() => setDraft({ name: '', nameKn: '', phone: '', address: '', notes: '', more: [], whatsapp: '', aliases: '', town: '' })} style={styles.slim} />
        </View>

        {/* Which customers: one chip at a time, each with how many it holds. */}
        <View style={[styles.chips, { alignItems: 'center', marginBottom: 8 }]} accessibilityLabel={t('cs.showAria')}>
          {CUSTOMER_SHOWS.map((s) => (
            <Pressable
              key={s}
              style={[styles.chip, view.show === s && styles.chipOn]}
              accessibilityRole="button"
              accessibilityState={{ selected: view.show === s }}
              onPress={() => setView({ show: s })}
            >
              <Text style={[styles.chipText, view.show === s && styles.chipTextOn]}>{showWords[s] + ' (' + counts[s] + ')'}</Text>
            </Pressable>
          ))}
        </View>
        {/* "Not come for N days": billed before, but not since the cutoff; longest gone first. */}
        {notCome != null ? (
          <View style={[styles.chips, { alignItems: 'center', marginBottom: 8 }]}>
            <Text style={styles.small}>{t('cs.notCome')}</Text>
            {[7, 15, 30].map((n) => (
              <Pressable
                key={n}
                style={[styles.chip, notCome === n && styles.chipOn]}
                accessibilityRole="button"
                accessibilityState={{ selected: notCome === n }}
                onPress={() => { setView({ days: n }); setCustomDays(''); }}
              >
                <Text style={[styles.chipText, notCome === n && styles.chipTextOn]}>{t('cs.notComeDays', { n })}</Text>
              </Pressable>
            ))}
            <TextInput
              style={[styles.search, { flex: 0, width: 90, minHeight: 40, paddingVertical: 6 }]}
              keyboardType="number-pad"
              placeholder={t('cs.notComeCustom')}
              placeholderTextColor={C.soft}
              accessibilityLabel={t('cs.notComeAria')}
              value={customDays}
              onChangeText={(text) => {
                const v = text.replace(/\D/g, '').slice(0, 4);
                setCustomDays(v);
                const n = Number(v);
                if (n >= 1) setView({ days: n });
              }}
            />
          </View>
        ) : null}
        {/* The order: one chip per sort, and the arrow flips it. */}
        <View style={[styles.chips, { alignItems: 'center', marginBottom: 10 }]}>
          <Text style={styles.small}>{t('cs.sortBy')}</Text>
          {CUSTOMER_SORTS.map((s) => (
            <Pressable
              key={s}
              style={[styles.chip, view.sort === s && styles.chipOn]}
              accessibilityRole="button"
              accessibilityState={{ selected: view.sort === s }}
              onPress={() => setView(view.sort === s ? { dir: view.dir === 'asc' ? 'desc' : 'asc' } : { sort: s, dir: defaultDir(s) })}
            >
              <Text style={[styles.chipText, view.sort === s && styles.chipTextOn]}>
                {sortWords[s] + (view.sort === s ? (view.dir === 'asc' ? ' ↑' : ' ↓') : '')}
              </Text>
            </Pressable>
          ))}
          <Pressable
            style={styles.chip}
            accessibilityRole="button"
            accessibilityLabel={view.dir === 'asc' ? t('cs.sortAsc') : t('cs.sortDesc')}
            onPress={() => setView({ dir: view.dir === 'asc' ? 'desc' : 'asc' })}
          >
            <Text style={styles.chipText}>{view.dir === 'asc' ? '↑' : '↓'}</Text>
          </Pressable>
          {view.show !== 'all' || query.trim() ? <Text style={styles.small}>{t('cs.shownCount', { n: results.length })}</Text> : null}
        </View>
        {notCome != null ? (
          <Text style={[styles.small, { marginBottom: 8 }]}>
            {results.length === 0 ? t('cs.notComeNone', { n: notCome }) : t('cs.notComeCount', { n: results.length, days: notCome })}
          </Text>
        ) : null}

        </View>}
        ListEmptyComponent={loading ? (
          <Text style={styles.empty}>{t('cs.loading')}</Text>
        ) : (
          <Empty icon={<CustomersIcon size={26} color={C.faint} />}>
            {customers.length === 0 ? t('cs.noneYet') : t('cs.nobody')}
          </Empty>
        )}
        renderItem={({ item: c, index: i }) => {
            const quiet = daysSince(c.lastVisit);
            // Sorted by town: each town's customers under its own heading.
            const townHead = view.sort === 'town' && (i === 0 || townOf(results[i - 1]!).toLowerCase() !== townOf(c).toLowerCase());
            const detail =
              (townOf(c) && view.sort !== 'town' ? townOf(c) + ' · ' : '') +
              (c.phone || t('cs.noNumber')) +
              ' · ' +
              // A visit with no bill (a payment, a balance update) still says when (build 115).
              (c.billCount === 0
                ? (reachOut ? t('cs.neverBilled') : t('cs.noBillsYet'))
                : (c.billCount === 1 ? t('cs.oneBill') : t('cs.nBills', { n: c.billCount }))) +
                (quiet == null ? '' : quiet === 0 ? t('cs.lastInToday') : quiet === 1 ? t('cs.lastInYesterday') : t('cs.lastInDays', { n: quiet }));
            const who = customerName(c, shop.lang) || c.phone || t('cs.unnamed');
            const wa = whatsappNumber(c);
            return (
              <View>
              {townHead ? (
                townEdit && townOf(c) && townEdit.from.toLowerCase() === townOf(c).toLowerCase() ? (
                  <View style={styles.townEdit}>
                    <TextInput
                      style={styles.townInput}
                      value={townEdit.to}
                      autoFocus
                      accessibilityLabel={t('cs.town')}
                      onChangeText={(to) => setTownEdit({ ...townEdit, to })}
                    />
                    <Button
                      label={t('common.save')}
                      style={styles.slim}
                      disabled={!townEdit.to.trim()}
                      onPress={() => {
                        api.renameTown(townEdit.from, townEdit.to.trim())
                          .then(() => { setTownEdit(null); return load(); })
                          .catch((e: unknown) => Alert.alert(e instanceof Error ? e.message : String(e)));
                      }}
                    />
                    <Button label={t('common.cancel')} tone="plain" style={styles.slim} onPress={() => setTownEdit(null)} />
                  </View>
                ) : (
                  <Pressable
                    disabled={!townOf(c)}
                    accessibilityRole="button"
                    accessibilityLabel={townOf(c) ? t('cs.renameTown', { town: townOf(c) }) : undefined}
                    onPress={() => setTownEdit({ from: townOf(c), to: townOf(c) })}
                  >
                    <Text style={styles.townHead}>{(townOf(c) || t('cs.noTown')) + (townOf(c) ? '  ✏️' : '')}</Text>
                  </Pressable>
                )
              ) : null}
              <Pressable style={styles.row} onPress={() => void openCustomer(c)}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.name}>{(c.name || t('cs.unnamed')) + (giftOf(c, giftYear()) ? ' 🎁' : '')}</Text>
                  <Text style={styles.small}>{detail}</Text>
                </View>
                <View style={styles.right}>
                  {/* Bills plus any old balance (build 110), the total the profile shows. */}
                  <Text style={styles.name}>{money(customerTotal(c))}</Text>
                  {c.balance !== 0 ? (
                    <Text style={[styles.small, { color: c.balance > 0 ? C.danger : C.soft }]}>
                      {(c.balance > 0 ? t('cs.owes') : t('cs.credit')) + money(Math.abs(c.balance))}
                    </Text>
                  ) : (
                    <Text style={styles.small}>{t('cs.settled')}</Text>
                  )}
                </View>
              </Pressable>
              {reachOut && (c.phone || wa) ? (
                <View style={[styles.chips, { marginTop: -2, marginBottom: 8 }]}>
                  {c.phone ? (
                    <Pressable style={styles.chip} accessibilityRole="button" accessibilityLabel={t('cs.callAria', { name: who })}
                      onPress={() => void Linking.openURL('tel:' + c.phone).catch(() => undefined)}>
                      <Text style={styles.chipText}>{'📞 ' + t('cs.call')}</Text>
                    </Pressable>
                  ) : null}
                  {wa ? (
                    <Pressable style={styles.chip} accessibilityRole="button" accessibilityLabel={t('cs.whatsappAria', { name: who })}
                      onPress={() => void Linking.openURL('https://wa.me/' + wa).catch(() => undefined)}>
                      <Text style={styles.chipText}>{t('cust.whatsapp')}</Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : null}
              </View>
            );
        }}
      />

      <Dialog
        visible={open != null}
        title={open ? open.customer.name || open.customer.phone || t('cs.customers') : ''}
        onClose={() => { setRemoving(false); setOpen(null); }}
        footer={removing ? (
          /* The footer becomes the question rather than a second dialog on top: this app never
             nests a Modal inside a Modal. */
          <>
            <Button label={t('common.cancel')} tone="plain" onPress={() => setRemoving(false)} style={{ flex: 1 }} />
            <Button
              label={t('cs.removeCustomer')}
              tone="danger"
              onPress={() => open && void removeCustomer(open.customer.id)}
              style={{ flex: 1 }}
            />
          </>
        ) : (
          <>
            <Button label={t('common.close')} tone="plain" onPress={() => setOpen(null)} style={{ flex: 1 }} />
            <Button
              label={t('cs.removeCustomer')}
              tone="danger"
              onPress={() => setRemoving(true)}
              style={{ flex: 1 }}
            />
            <Button
              label={t('common.edit')}
              onPress={() =>
                open
                  && setDraft({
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
              style={{ flex: 1 }}
            />
            {/* A bill with this customer on it, straight from their profile. */}
            <Button
              label={'🧾 ' + t('cs.makeBill')}
              onPress={() => {
                if (!open) return;
                void shop.billForCustomer(open.customer).then((ok) => {
                  if (ok) {
                    setOpen(null);
                    onOpenBill?.();
                  } else {
                    setError(t('hist.tooManyTabs'));
                  }
                });
              }}
              style={{ flex: 1.3 }}
            />
          </>
        )}
      >
        {removing ? <Notice>{t('cs.removeNote')}</Notice> : null}
        {open ? (() => {
          /* Build 110: Total transaction is the bills plus the old balance, Paid the money actually
             received, so Total - Paid is the Balance (customerTotals). */
          const sums = customerTotals(open.customer, open.payments);
          return (
          <View>
            <View style={styles.stats}>
              <View style={styles.stat}>
                <Text style={styles.statLabel}>{t('cs.totalTransaction')}</Text>
                <Text style={styles.statValue}>{money(sums.total)}</Text>
              </View>
              <View style={styles.stat}>
                <Text style={styles.statLabel}>{t('cs.paid')}</Text>
                <Text style={styles.statValue}>{money(sums.paid)}</Text>
              </View>
              <View style={styles.stat}>
                <Text style={styles.statLabel}>{t('cs.balance')}</Text>
                <Text style={styles.statValue}>{money(sums.balance)}</Text>
              </View>
            </View>
            {sums.old > 0 ? (
              <Text style={styles.small}>{t('cs.oldIncluded', { amount: money(sums.old) })}</Text>
            ) : null}
            <Text style={styles.small}>
              {(customerPhones(open.customer).length ? customerPhones(open.customer).join(', ') + ' · ' : '') +
                t('cs.since', { date: stamp(open.customer.since) }) +
                (open.customer.lastVisit ? t('cs.lastVisit', { date: stamp(open.customer.lastVisit) }) : '')}
            </Text>

            {open.customer.aliases?.length ? (
              <Text style={styles.small}>{t('cs.alsoCalled', { names: open.customer.aliases.join(', ') })}</Text>
            ) : null}
            {townOf(open.customer) ? <Text style={styles.small}>{t('cs.townLine', { town: townOf(open.customer) })}</Text> : null}
            {/* Kept in the app, never on the paper: a 58mm roll has no room for either. */}
            {open.customer.address ? (
              <Text style={styles.small}>{t('cs.address')}: {open.customer.address}</Text>
            ) : null}
            {open.customer.notes ? (
              <Text style={styles.small}>{t('cs.notes')}: {open.customer.notes}</Text>
            ) : null}
            {open.customer.whatsapp ? (
              <Text style={styles.small}>{t('cust.whatsapp')}: {open.customer.whatsapp}</Text>
            ) : null}

            {/* This year's Diwali gift (build 106): given or not, at a glance on the profile. */}
            {(() => {
              const year = giftYear();
              const gift = giftOf(open.customer, year);
              const earlier = (open.customer.gifts ?? []).filter((g) => g.year !== year).map((g) => g.year);
              return (
                <View style={[styles.giftBox, gift ? styles.giftBoxGiven : null]}>
                  <Text style={styles.giftTitle}>🎁 {t('cs.gift', { year })}</Text>
                  {gift ? (
                    <>
                      <Text style={styles.giftGiven}>✓ {t('cs.giftGiven', { date: stamp(gift.at) })}{gift.note ? ' · ' + gift.note : ''}</Text>
                      <Button
                        label={t('cs.giftUndo')}
                        tone="plain"
                        disabled={giftBusy}
                        onPress={() => Alert.alert(t('cs.giftUndo'), t('cs.giftUndoAsk', { year }), [
                          { text: t('common.close'), style: 'cancel' },
                          { text: t('cs.giftUndo'), style: 'destructive', onPress: () => void markGift(false) },
                        ])}
                      />
                    </>
                  ) : (
                    <>
                      <Text style={styles.giftNone}>{t('cs.giftNone')}</Text>
                      <TextInput
                        style={styles.giftInput}
                        value={giftNote}
                        placeholder={t('cs.giftNote')}
                        placeholderTextColor={C.faint}
                        onChangeText={setGiftNote}
                      />
                      <Button label={'🎁 ' + t('cs.giftMark')} disabled={giftBusy} onPress={() => void markGift(true)} />
                    </>
                  )}
                  {earlier.length ? <Text style={styles.small}>{t('cs.giftEarlier', { years: earlier.join(', ') })}</Text> : null}
                </View>
              );
            })()}

            <View style={{ height: 10 }} />
            <Button
              label={t('pay.receive')}
              tone="plain"
              onPress={() => setPay({ amount: '', digital: '', when: localInput(), note: '', error: null })}
            />
            <View style={{ height: 6 }} />
            <Button
              label={t('pay.setAdd')}
              tone="plain"
              onPress={() => setPay({ amount: '', digital: '', when: localInput(), note: '', error: null, set: true })}
            />
            <View style={{ height: 6 }} />
            <Button label={'▦ ' + t('cs.qr')} tone="plain" onPress={() => setCard({ done: null, error: null })} />
            <View style={{ height: 6 }} />

            {/* Bills and payments in one list, newest first by date (build 109). */}
            {open.bills.length === 0 && (open.payments ?? []).length === 0 ? (
              <Text style={styles.empty}>{t('cs.noBills')}</Text>
            ) : null}
            {timeline.entries.map((e) => {
              if (e.kind === 'payment') {
                const p = e.payment;
                return (
              /* A payment opens its slip (print, share, cancel); an old balance asks to remove it. */
              <Pressable
                key={'p' + p.id}
                style={styles.row}
                onPress={() => (p.kind === 'oldBalance' || p.cancelled
                  ? askCancelPayment(p)
                  : setSlip({ payment: p, saved: false, done: null, error: null }))}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ color: C.ink }}>{p.kind === 'oldBalance' ? t('pay.oldRow') : t('pay.row')}</Text>
                  <Text style={styles.small}>
                    {stamp(p.at)}
                    {howOf(p.amount, p.digital) ? ' · ' + howOf(p.amount, p.digital) : ''}
                    {p.note ? ' · ' + p.note : ''}
                    {p.cancelled ? ' · ' + t('pay.cancelled') : ''}
                  </Text>
                </View>
                <View style={styles.right}>
                  <Text style={[styles.name, p.cancelled ? { color: C.soft, textDecorationLine: 'line-through' } : null]}>
                    {money(Math.abs(p.amount))}
                  </Text>
                </View>
              </Pressable>
                );
              }
              const b = e.bill;
              return (
                /* Tappable: what was printed, and cancelling it. */
                <Pressable key={'b' + b.no} style={styles.row} onPress={() => setBill(b)}>
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: C.ink }}>{t('hist.billNo', { no: b.no })}</Text>
                    <Text style={styles.small}>
                      {stamp(b.at)}
                      {b.cancelled ? ' · ' + t('hist.cancelled') : ''}
                    </Text>
                  </View>
                  <View style={styles.right}>
                    <Text style={styles.name}>{b.cancelled ? '—' : money(b.total)}</Text>
                    {!b.cancelled && b.paid !== b.total ? (
                      <Text style={styles.small}>{t('cs.paidOf', { amount: money(b.paid) })}</Text>
                    ) : null}
                  </View>
                </Pressable>
              );
            })}
            <MoreRow left={timeline.left} busy={timeline.busy} onMore={timeline.next} />
          </View>
          );
        })() : null}
      </Dialog>

      {/* A sibling, never nested: this app cannot put a Modal inside a Modal. */}
      <BillDialog
        bill={bill}
        onClose={() => setBill(null)}
        // Edit bill goes to the Bill screen: the profile this bill was opened from closes with it.
        onOpenBill={() => { setOpen(null); onOpenBill?.(); }}
        onCancelled={(cancelled) => {
          // Rewrite the row in the open customer's list, and reload their running figures --
          // cancelling took money back out of them.
          setOpen((prev) =>
            prev
              ? { ...prev, bills: prev.bills.map((b) => (b.no === cancelled.no ? cancelled : b)) }
              : prev,
          );
          void load();
        }}
      />

      {/* A sibling, never nested, like the bill above. */}
      <Dialog
        visible={pay != null}
        title={pay?.set ? t('pay.setAdd') : t('pay.receive')}
        onClose={() => setPay(null)}
        footer={
          <>
            <Button label={t('common.cancel')} tone="plain" onPress={() => setPay(null)} style={{ flex: 1 }} />
            <Button
              label={pay?.set ? t('pay.setSave') : t('pay.save')}
              disabled={paying}
              onPress={() => void receive()}
              style={{ flex: 1 }}
            />
          </>
        }
      >
        {pay ? (
          <View>
            {pay.error ? <ErrorText>{pay.error}</ErrorText> : null}
            {pay.set ? <Text style={styles.small}>{t('pay.setHint')}</Text> : null}
            <Field
              label={pay.set ? t('pay.setAmount') : t('pay.cash')}
              value={pay.amount}
              // "numeric" has the minus key: a balance may be money ahead. See the bill's Remaining box.
              keyboardType={pay.set ? 'numeric' : 'decimal-pad'}
              onChangeText={(amount) => setPay((p) => (p ? { ...p, amount, error: null } : p))}
            />
            {pay.set ? null : (
              <Field
                label={t('pay.digital')}
                value={pay.digital}
                keyboardType="decimal-pad"
                onChangeText={(digital) => setPay((p) => (p ? { ...p, digital, error: null } : p))}
              />
            )}
            {paySum ? <Notice>{t('pay.sum', { amount: money(paySum) })}</Notice> : null}
            {/* A calendar and a clock (build 105), not a box to type the date into. */}
            <DateTimeField
              label={t('pay.when')}
              value={pay.when}
              t={t}
              onChange={(when) => setPay((p) => (p ? { ...p, when, error: null } : p))}
            />
            {balancePreview ? (
              <Notice>
                {t('pay.setWas', { amount: money(balancePreview.before) })}
                {balancePreview.target == null ? '' : ' · '}
                {balancePreview.target == null ? ''
                  : balancePreview.change > 0 ? t('pay.setAdds', { amount: money(balancePreview.change) })
                  : balancePreview.change < 0 ? t('pay.setPays', { amount: money(-balancePreview.change) })
                  : t('pay.setSame')}
              </Notice>
            ) : null}
            <Field
              label={t('pay.note')}
              value={pay.note}
              onChangeText={(note) => setPay((p) => (p ? { ...p, note } : p))}
            />
          </View>
        ) : null}
      </Dialog>

      {/* The customer's QR card (build 105), a sibling like the rest: print it once, or share it. */}
      <Dialog
        visible={card != null && open != null}
        title={t('cs.qr')}
        onClose={() => setCard(null)}
        footer={
          <>
            <Button label={t('common.close')} tone="plain" onPress={() => setCard(null)} style={{ flex: 1 }} />
            <Button
              label={t('hist.share')}
              tone="plain"
              disabled={printer.busy}
              onPress={() => { if (open) void cardDo(() => printer.shareCard(open.customer, shop.settings, labelRoll), t('pay.couldNotShare')); }}
              style={{ flex: 1 }}
            />
            <Button
              label={printer.busy ? t('hist.printing') : t('cs.qrPrint')}
              disabled={printer.busy}
              onPress={() => {
                if (open) void cardDo(() => printer.printCard(open.customer, shop.settings, labelRoll), t('hist.couldNotPrint'), t('cs.qrPrinted'));
              }}
              style={{ flex: 1.3 }}
            />
          </>
        }
      >
        {card && open ? (
          <View style={{ alignItems: 'center' }}>
            <Text style={styles.small}>{t('cs.qrHint')}</Text>
            {card.error ? <ErrorText>{card.error}</ErrorText> : null}
            {card.done ? <Notice>{card.done}</Notice> : null}
            <View style={{ height: 8 }} />
            <ReceiptView doc={buildCustomerCard(open.customer, shop.settings, labelRoll)} width={300} />
            <View style={{ height: 8 }} />
            {ROLL_BOXES.map((k) => (
              <Field
                key={k}
                label={rollLabel[k]}
                value={rollText[k]}
                keyboardType="decimal-pad"
                onChangeText={(v) => typeRoll(k, v)}
              />
            ))}
            <Text style={styles.small}>{t('cs.labelCreep')}</Text>
          </View>
        ) : null}
      </Dialog>

      {/* The payment's slip, a sibling like the rest: print it, share it, or cancel the payment. */}
      <Dialog
        visible={slip != null}
        title={t('pay.slip')}
        onClose={() => setSlip(null)}
        footer={
          <View style={{ flex: 1, gap: 8 }}>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button
                label={t('hist.share')}
                tone="plain"
                disabled={printer.busy}
                onPress={() => {
                  if (slip) void slipDo(() => printer.sharePayment(slipOf(slip.payment), shop.settings), t('pay.couldNotShare'));
                }}
                style={{ flex: 1 }}
              />
              <Button
                label={t('wa.send')}
                tone="plain"
                disabled={printer.busy}
                onPress={() => {
                  if (slip && open) {
                    void slipDo(
                      () => printer.whatsappPayment(slipOf(slip.payment), shop.settings, whatsappNumber(open.customer)),
                      t('wa.failed'),
                    );
                  }
                }}
                style={{ flex: 1 }}
              />
              <Button
                label={printer.busy ? t('hist.printing') : t('pay.print')}
                disabled={printer.busy}
                onPress={() => {
                  if (slip) {
                    void slipDo(() => printer.printPayment(slipOf(slip.payment), shop.settings), t('hist.couldNotPrint'), t('pay.printed'));
                  }
                }}
                style={{ flex: 1.3 }}
              />
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button
                label={t('pay.cancel')}
                tone="plain"
                onPress={() => {
                  if (!slip) return;
                  const p = slip.payment;
                  setSlip(null);
                  askCancelPayment(p);
                }}
                style={{ flex: 1 }}
              />
              <Button label={t('common.close')} tone="plain" onPress={() => setSlip(null)} style={{ flex: 1 }} />
            </View>
          </View>
        }
      >
        {slip && open ? (
          <View>
            {slip.saved ? <Notice>{t('pay.slipSaved', { amount: money(slip.payment.amount) })}</Notice> : null}
            {slip.error ? <ErrorText>{slip.error}</ErrorText> : null}
            {slip.done ? <Text style={styles.small}>{slip.done}</Text> : null}
            <Text style={[styles.name, { fontSize: 26, marginTop: 6 }]}>{money(slip.payment.amount)}</Text>
            <Text style={styles.small}>
              {stamp(slip.payment.at)}
              {howOf(slip.payment.amount, slip.payment.digital) ? ' · ' + howOf(slip.payment.amount, slip.payment.digital) : ''}
              {slip.payment.note ? ' · ' + slip.payment.note : ''}
            </Text>
            <Text style={styles.small}>
              {slipFigures(slip.payment)}
            </Text>
          </View>
        ) : null}
      </Dialog>

      <Dialog
        visible={draft != null}
        title={draft?.id ? t('cs.editTitle') : t('cs.newTitle')}
        onClose={() => setDraft(null)}
        footer={
          <>
            <Button label={t('common.cancel')} tone="plain" onPress={() => setDraft(null)} style={{ flex: 1 }} />
            <Button label={t('common.save')} onPress={() => void save()} style={{ flex: 1 }} />
          </>
        }
      >
        {draft ? (
          <View>
            {/* Kannada without a Kannada keyboard: see ScriptField. The name is stored exactly
                as it ends up here, and typing English still finds it either way. */}
            <ScriptField
              key={draft.id ?? 'new'}
              label={t('cs.name') + ' *'}
              value={draft.name}
              onChange={(name) => setDraft((d) => (d ? { ...d, name } : d))}
            />
            {/* Typed on a Kannada keypad. Either box will do, and whichever is filled is what
                shows -- so a customer entered before this existed needs no revisiting. */}
            <Field
              label={t('cs.nameKn') + ' *'}
              value={draft.nameKn}
              onChangeText={(nameKn) => setDraft((d) => (d ? { ...d, nameKn } : d))}
            />
            {/* Either name box will do -- the star is on both because one of them is needed,
                and a customer with neither is a row nobody can find again. */}
            <Text style={styles.needName}>{t('cs.needName')}</Text>
            <Field
              label={t('cs.phone')}
              value={draft.phone}
              keyboardType="phone-pad"
              onChangeText={(phone) => setDraft((d) => (d ? { ...d, phone } : d))}
            />
            {/* More numbers, the first one above staying the main one. */}
            {draft.more.map((num, i) => (
              <View key={i} style={styles.moreRow}>
                <View style={{ flex: 1 }}>
                  <Field
                    label={t('cust.phones') + ' ' + (i + 2)}
                    value={num}
                    keyboardType="phone-pad"
                    onChangeText={(v) => setDraft((d) => (d ? { ...d, more: d.more.map((m, j) => (j === i ? v : m)) } : d))}
                  />
                </View>
                <Pressable
                  onPress={() => setDraft((d) => (d ? { ...d, more: d.more.filter((_, j) => j !== i) } : d))}
                  accessibilityLabel={t('cust.removePhone')}
                  hitSlop={8}
                  style={styles.moreRemove}
                >
                  <Text style={styles.moreRemoveText}>×</Text>
                </Pressable>
              </View>
            ))}
            {draft.more.length < 7 ? (
              <Button
                label={t('cust.addPhone')}
                tone="plain"
                onPress={() => setDraft((d) => (d ? { ...d, more: [...d.more, ''] } : d))}
              />
            ) : null}
            <View style={{ height: 10 }} />
            <Field
              label={t('cust.whatsapp')}
              value={draft.whatsapp}
              keyboardType="phone-pad"
              hint={t('cust.whatsappHint')}
              onChangeText={(whatsapp) => setDraft((d) => (d ? { ...d, whatsapp } : d))}
            />
            <Field
              label={t('cs.preferredName')}
              value={draft.preferred ?? ''}
              maxLength={60}
              hint={t('cs.preferredHint')}
              onChangeText={(preferred) => setDraft((d) => (d ? { ...d, preferred } : d))}
            />
            <Field
              label={t('cs.aliases')}
              value={draft.aliases}
              hint={t('cs.aliasesHint')}
              onChangeText={(aliases) => setDraft((d) => (d ? { ...d, aliases } : d))}
            />
            <Field
              label={t('cs.town')}
              value={draft.town}
              onChangeText={(town) => setDraft((d) => (d ? { ...d, town } : d))}
            />
            {/* The towns already in the book, one tap each, so the same place is not typed three ways. */}
            {knownTowns(customers).length ? (
              <View style={[styles.chips, { marginTop: -4, marginBottom: 10 }]}>
                {knownTowns(customers).slice(0, 12).map((town) => (
                  <Pressable
                    key={town}
                    style={[styles.chip, draft.town.trim().toLowerCase() === town.toLowerCase() && styles.chipOn]}
                    accessibilityRole="button"
                    onPress={() => setDraft((d) => (d ? { ...d, town } : d))}
                  >
                    <Text style={[styles.chipText, draft.town.trim().toLowerCase() === town.toLowerCase() && styles.chipTextOn]}>{town}</Text>
                  </Pressable>
                ))}
              </View>
            ) : null}
            {/* Both kept in the app only: a 58mm roll has no room for an address. */}
            <Field
              label={t('cs.address')}
              value={draft.address}
              multiline
              numberOfLines={3}
              onChangeText={(address) => setDraft((d) => (d ? { ...d, address } : d))}
            />
            <Field
              label={t('cs.notes')}
              value={draft.notes}
              multiline
              numberOfLines={3}
              hint={t('cs.notesHint')}
              onChangeText={(notes) => setDraft((d) => (d ? { ...d, notes } : d))}
            />
            {draft.id ? null : (
              <Field
                label={t('cs.oldBalance')}
                value={draft.old ?? ''}
                keyboardType="decimal-pad"
                hint={t('pay.oldHint')}
                onChangeText={(old) => setDraft((d) => (d ? { ...d, old } : d))}
              />
            )}
            {draft.id ? (
              <Button
                label={t('cs.removeCustomer')}
                tone="danger"
                onPress={() => draft.id && void removeCustomer(draft.id)}
              />
            ) : null}
            <Text style={styles.small}>{t('cs.removeNote')}</Text>
          </View>
        ) : null}
      </Dialog>
    </View>
  );
}

const styles = StyleSheet.create({
  giftBox: { marginTop: 10, padding: 12, gap: 6, borderRadius: R.md, borderWidth: 1, borderColor: C.line, backgroundColor: C.well },
  giftBoxGiven: { borderColor: C.accentEdge, backgroundColor: C.accentWash },
  giftTitle: { fontSize: 15, fontWeight: '800', color: C.ink },
  giftGiven: { fontSize: 17, fontWeight: '800', color: C.accentDeep },
  giftNone: { fontSize: 15, fontWeight: '700', color: C.soft },
  giftInput: { borderWidth: 1, borderColor: C.lineStrong, borderRadius: R.sm, paddingHorizontal: 12, paddingVertical: 10, fontSize: 16, color: C.ink, backgroundColor: C.card },
  wrap: { flex: 1, backgroundColor: C.bg },
  // Capped and centred so a tablet does not stretch a list of names across a foot of glass.
  content: { padding: 12, paddingBottom: 24, width: '100%', maxWidth: 820, alignSelf: 'center' },
  stats: { flexDirection: 'row', gap: 8, marginBottom: 12 },
  stat: {
    flex: 1, backgroundColor: C.card, borderWidth: 1, borderColor: C.line,
    borderRadius: 10, padding: 10, alignItems: 'center',
  },
  statLabel: { fontSize: 11, color: C.soft, textAlign: 'center' },
  statValue: { fontSize: 17, fontWeight: '800', color: C.ink, marginTop: 2 },
  bar: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  slim: { paddingHorizontal: 14 },
  search: {
    flex: 1, backgroundColor: C.card, borderWidth: 1, borderColor: C.line, borderRadius: 10,
    paddingHorizontal: 14, paddingVertical: 12, fontSize: 16, color: C.ink, minHeight: 48,
  },
  row: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: C.card, borderRadius: 10,
    paddingHorizontal: 14, paddingVertical: 12, marginBottom: 6, borderWidth: 1, borderColor: C.line,
  },
  right: { alignItems: 'flex-end' },
  name: { fontSize: 16, fontWeight: '700', color: C.ink },
  small: { fontSize: 12, color: C.soft, marginTop: 2, lineHeight: 18 },
  needName: { fontSize: 12, color: C.soft, marginTop: -4, marginBottom: 10, lineHeight: 17 },
  empty: { color: C.soft, textAlign: 'center', paddingVertical: 18 },
  moreRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  moreRemove: { paddingHorizontal: 8, paddingVertical: 6 },
  moreRemoveText: { fontSize: 22, color: C.soft },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  chip: {
    borderWidth: 1, borderColor: C.accentEdge, backgroundColor: C.accentWash,
    borderRadius: R.pill, paddingHorizontal: 12, paddingVertical: 7,
  },
  chipText: { fontSize: 13, fontWeight: '700', color: C.accentDeep },
  chipOn: { backgroundColor: C.accent, borderColor: C.accent },
  chipTextOn: { color: C.accentInk },
  townEdit: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 12, marginBottom: 4 },
  townInput: { flex: 1, borderWidth: 1, borderColor: C.line, borderRadius: R.sm, paddingHorizontal: 10, paddingVertical: 6, fontSize: 15, color: C.ink, backgroundColor: C.card },
  townHead: { fontSize: 12, fontWeight: '800', letterSpacing: 0.8, color: C.soft, marginTop: 12, marginBottom: 4, textTransform: 'uppercase' },
});
