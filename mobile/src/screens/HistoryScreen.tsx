import { useMemo, useState } from 'react';
import { ActivityIndicator, FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { historyView, howSaid, loadedFrom, money, stamp, type Bill, type Payment, type Quotation } from '@shridhar/shared';
import { api } from '../lib/api';
import { BillDialog } from '../components/BillDialog';
import { PaymentDialog } from '../components/PaymentDialog';
import { QuotationDialog } from '../components/QuotationDialog';
import { MoreRow } from '../components/More';
import { Empty } from '../components/ui';
import { usePages } from '../lib/usePages';
import { useShop } from '../lib/useShop';
import { C, R, shadow } from '../theme';
import { HistoryIcon } from '../components/Icons';

type Row = { kind: 'bill'; at: string; bill: Bill } | { kind: 'pay'; at: string; pay: Payment } | { kind: 'quote'; quote: Quotation; head: boolean };
const rowKey = (r: Row) => (r.kind === 'bill' ? 'b' + r.bill.no : r.kind === 'pay' ? 'p' + r.pay.id : 'q' + r.quote.no);

export function HistoryScreen({ onOpenBill }: { onOpenBill?: () => void } = {}) {
  const shop = useShop();
  const t = shop.t;
  /** "Cash", "Digital" or both: how a bill or a payment was paid (build 121). */
  const howOf = (taken: number, digital?: number): string => {
    const how = howSaid(taken, digital, { cash: t('pay.cashWord'), digital: t('pay.digitalWord') }, money);
    return how ? ' · ' + how : '';
  };
  const [open, setOpen] = useState<Bill | null>(null);
  /** A payment tapped in the list (build 115): its details and slip. */
  const [openPay, setOpenPay] = useState<Payment | null>(null);
  /** Bills (and money received), or the quotations, which are never sales. */
  const [showing, setShowing] = useState<'bills' | 'quotations'>('bills');
  const [openQuote, setOpenQuote] = useState<Quotation | null>(null);
  const [quoteTick, setQuoteTick] = useState(0);
  const quotes = usePages<Quotation>({
    ask: (limit, skip) => api.listQuotations(limit, skip), keyOf: (q) => q.no,
    on: showing === 'quotations', again: [quoteTick, shop.bills, shop.dataVersion],
  });
  // Pull to refresh; "No bills yet" only after a load that worked, never because one failed.
  const [pulling, setPulling] = useState(false);
  const onPull = () => {
    setPulling(true);
    setQuoteTick((n) => n + 1);
    void shop.refresh().finally(() => setPulling(false));
  };
  const view = historyView(shop.loadState, shop.bills.length);
  /* Money received with no bill, shown among the bills at the time it was received. Fetched
     again whenever the bills move, which is also when a payment is likely to have been taken. */
  const pays = usePages<Payment>({
    ask: (limit, skip) => api.listPayments(limit, skip), keyOf: (p) => p.id, again: [shop.bills, shop.dataVersion],
  });
  // The shop keeps its newest bills at hand; older ones are read as the list is scrolled (build 118).
  const bills = usePages<Bill>({
    first: shop.bills, ask: (limit, skip) => api.listBills(limit, skip), keyOf: (b) => b.no, again: [shop.bills, shop.dataVersion],
  });

  const rows = useMemo((): Row[] => {
    if (showing === 'quotations') {
      const all = quotes.rows ?? [];
      // Open ones first; a quotation made into a bill (or cancelled) is closed, under its own heading.
      const closed = all.filter((q) => q.status !== 'open');
      return [
        ...all.filter((q) => q.status === 'open').map((quote): Row => ({ kind: 'quote', quote, head: false })),
        ...closed.map((quote, i): Row => ({ kind: 'quote', quote, head: i === 0 })),
      ];
    }
    if (view.body !== 'list') return [];
    const b = bills.rows ?? [];
    const p = pays.rows ?? [];
    // Only as far back as both have been read, so neither stands alone below the other's last row.
    const from = loadedFrom([{ rows: b, more: bills.more }, { rows: p, more: pays.more }]);
    return [
      ...b.map((bill) => ({ kind: 'bill' as const, at: bill.at, bill })),
      ...p.map((pay) => ({ kind: 'pay' as const, at: pay.at, pay })),
    ].filter((r) => r.at >= from).sort((x, y) => y.at.localeCompare(x.at));
  }, [showing, quotes.rows, bills.rows, bills.more, pays.rows, pays.more, view.body]);
  const left = showing === 'quotations' ? quotes.more : view.body === 'list' && (bills.more || pays.more);
  const busy = showing === 'quotations' ? quotes.busy : bills.busy || pays.busy;
  const loadMore = () => {
    if (showing === 'quotations') { quotes.loadMore(); return; }
    bills.loadMore();
    pays.loadMore();
  };

  const row = (r: Row) => {
    if (r.kind === 'quote') {
      const q = r.quote;
      return (
        <View style={q.status !== 'open' ? { opacity: 0.65 } : undefined}>
          {r.head ? <Text style={styles.closedHead}>{t('hist.closedQuotes')}</Text> : null}
          <Pressable style={styles.row} onPress={() => setOpenQuote(q)}>
            <View style={{ flex: 1 }}>
              <Text style={styles.no}>{t('hist.quoteNo', { no: q.no }) + (q.customer?.name ? ' · ' + q.customer.name : '')}</Text>
              <Text style={styles.when}>
                {stamp(q.at)} ·{' '}
                {q.lines.length === 1 ? t('hist.oneItem') : t('hist.nItems', { n: q.lines.length })}
                {' · '}
                {q.status === 'billed' ? t('hist.quoteBilled', { no: q.billNo ?? '?' }) : q.status === 'cancelled' ? t('hist.cancelled') : t('hist.quoteOpen')}
                {q.editedAt ? ' · ' + t('hist.quoteEdited', { when: stamp(q.editedAt) }) : ''}
              </Text>
            </View>
            <Text style={styles.total}>{q.status === 'cancelled' ? '—' : money(q.total)}</Text>
          </Pressable>
        </View>
      );
    }
    if (r.kind === 'pay') {
      const p = r.pay;
      return (
        <Pressable style={styles.row} onPress={() => setOpenPay(p)}>
          <View style={{ flex: 1 }}>
            <Text style={styles.no}>{(p.kind === 'oldBalance' ? t('pay.oldRow') : t('pay.row')) + (p.customerName ? ' · ' + p.customerName : '')}</Text>
            <Text style={styles.when}>
              {stamp(p.at)}
              {howOf(p.amount, p.digital)}
              {p.note ? ' · ' + p.note : ''}
              {p.cancelled ? ' · ' + t('pay.cancelled') : ''}
            </Text>
          </View>
          <Text style={styles.total}>{p.cancelled ? '—' : money(Math.abs(p.amount))}</Text>
        </Pressable>
      );
    }
    const { bill } = r;
    return (
      <Pressable style={styles.row} onPress={() => setOpen(bill)}>
        <View style={{ flex: 1 }}>
          <Text style={styles.no}>{t('hist.billNo', { no: bill.no }) + (bill.customer?.name ? ' · ' + bill.customer.name : '')}</Text>
          <Text style={styles.when}>
            {stamp(bill.at)} ·{' '}
            {bill.lines.length === 1 ? t('hist.oneItem') : t('hist.nItems', { n: bill.lines.length })}
            {bill.cancelled ? ' · ' + t('hist.cancelled') : howOf(bill.paid, bill.digital)}
          </Text>
        </View>
        {/* A cancelled bill shows no amount: it is not money the shop took. */}
        <Text style={styles.total}>{bill.cancelled ? '—' : money(bill.total)}</Text>
      </Pressable>
    );
  };

  /** What stands in for the list while it has no rows: still loading, or nothing there. */
  const nothing = showing === 'quotations' ? (
    quotes.rows == null
      ? <ActivityIndicator style={{ marginTop: 24 }} color={C.accent} accessibilityLabel={t('hist.loadingBills')} />
      : <Empty icon={<HistoryIcon size={26} color={C.faint} />}>{t('hist.noQuotations')}</Empty>
  ) : view.body === 'empty' ? (
    <Empty icon={<HistoryIcon size={26} color={C.faint} />}>{t('hist.noBills')}</Empty>
  ) : view.body === 'loading' ? (
    <ActivityIndicator style={{ marginTop: 24 }} color={C.accent} accessibilityLabel={t('hist.loadingBills')} />
  ) : null;

  const top = (
    <View>
      {/* Not a reports module -- the one number the shopkeeper counts the drawer against. */}
      <View style={styles.summary}>
        <Text style={styles.summaryLabel}>{t('hist.today')}</Text>
        <Text style={styles.summaryValue}>{money(shop.today.total)}</Text>
        <Text style={styles.summaryCount}>
          {shop.today.count === 1 ? t('hist.oneBill') : t('hist.nBills', { n: shop.today.count })}
        </Text>
        {/* What the drawer and the phone should each hold (build 121): bills and payments taken today. */}
        {shop.today.cash != null ? (
          <Text style={styles.summaryCount}>
            {t('hist.moneyIn', { cash: money(shop.today.cash), digital: money(shop.today.digital ?? 0) })}
          </Text>
        ) : null}
      </View>

      <View style={styles.switchRow} accessibilityRole="tablist">
        {(['bills', 'quotations'] as const).map((k) => (
          <Pressable
            key={k}
            style={[styles.chip, showing === k && styles.chipOn]}
            accessibilityRole="tab"
            accessibilityState={{ selected: showing === k }}
            onPress={() => setShowing(k)}
          >
            <Text style={[styles.chipText, showing === k && styles.chipTextOn]}>
              {k === 'bills' ? t('hist.bills') : '📝 ' + t('hist.quotations')}
            </Text>
          </Pressable>
        ))}
      </View>

      {showing === 'bills' && view.banner === 'failed' ? (
        <View style={styles.failed}>
          <Text style={styles.failedText}>{t('hist.loadFailed')}</Text>
          <Pressable style={styles.retry} onPress={onPull} accessibilityRole="button">
            <Text style={styles.retryText}>{t('hist.retry')}</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  return (
    <View style={styles.wrap}>
      {/* Only the rows near the screen are drawn (build 118), however long the list. */}
      <FlatList
        data={rows}
        keyExtractor={rowKey}
        renderItem={({ item }) => row(item)}
        contentContainerStyle={styles.content}
        refreshControl={<RefreshControl refreshing={pulling} onRefresh={onPull} colors={[C.accent]} tintColor={C.accent} />}
        ListHeaderComponent={top}
        ListEmptyComponent={nothing}
        ListFooterComponent={<MoreRow left={left} busy={busy} onMore={loadMore} />}
        onEndReached={loadMore}
        onEndReachedThreshold={0.6}
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
      />

      <BillDialog bill={open} onClose={() => setOpen(null)} onOpenBill={onOpenBill} />
      <PaymentDialog payment={openPay} onClose={() => setOpenPay(null)} />
      <QuotationDialog
        quotation={openQuote}
        onClose={() => setOpenQuote(null)}
        onChanged={() => setQuoteTick((n) => n + 1)}
        onMakeBill={onOpenBill}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flex: 1, backgroundColor: C.bg },
  content: { padding: 12, width: '100%', maxWidth: 820, alignSelf: 'center' },
  /* The takings block is the one thing on this screen the owner actually looks for, so it is the
     only surface in the app that is solid brand colour. */
  summary: {
    backgroundColor: C.accent, borderRadius: R.lg,
    paddingVertical: 22, paddingHorizontal: 18, alignItems: 'center', marginBottom: 14,
    ...shadow(2),
  },
  summaryLabel: { fontSize: 12, fontWeight: '700', color: 'rgba(255,255,255,0.75)', letterSpacing: 1.3 },
  summaryValue: { fontSize: 38, fontWeight: '800', color: '#fff', marginTop: 2, letterSpacing: -0.8 },
  summaryCount: { fontSize: 13, color: 'rgba(255,255,255,0.75)', marginTop: 2 },
  row: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: C.card, borderRadius: R.md,
    paddingHorizontal: 14, paddingVertical: 13, marginBottom: 8, borderWidth: 1, borderColor: C.line,
    ...shadow(1),
  },
  no: { fontSize: 17, fontWeight: '700', color: C.ink },
  when: { fontSize: 13, color: C.soft, marginTop: 1 },
  total: { fontSize: 18, fontWeight: '700', color: C.ink },
  failed: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: C.dangerWash, borderColor: C.dangerEdge,
    borderWidth: 1, borderRadius: R.md, paddingHorizontal: 14, paddingVertical: 10, marginBottom: 10,
  },
  failedText: { flex: 1, fontSize: 15, fontWeight: '600', color: C.danger },
  retry: { backgroundColor: C.card, borderColor: C.dangerEdge, borderWidth: 1, borderRadius: R.md, paddingHorizontal: 14, paddingVertical: 8 },
  retryText: { fontSize: 15, fontWeight: '700', color: C.danger },
  switchRow: { flexDirection: 'row', gap: 6, marginBottom: 10 },
  chip: {
    borderWidth: 1, borderColor: C.accentEdge, backgroundColor: C.accentWash,
    borderRadius: R.pill, paddingHorizontal: 14, paddingVertical: 8,
  },
  chipText: { fontSize: 14, fontWeight: '700', color: C.accentDeep },
  chipOn: { backgroundColor: C.accent, borderColor: C.accent },
  chipTextOn: { color: C.accentInk },
  closedHead: { fontSize: 12, fontWeight: '800', letterSpacing: 0.8, color: C.soft, marginTop: 14, marginBottom: 4, textTransform: 'uppercase' },
});
