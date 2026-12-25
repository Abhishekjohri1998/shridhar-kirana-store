import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { historyView, howSaid, loadedFrom, money, stamp, type Bill, type Payment, type Quotation } from '@shridhar/shared';
import { api } from '../lib/api';
import { BillDialog } from '../components/BillDialog';
import { PaymentDialog } from '../components/PaymentDialog';
import { QuotationDialog } from '../components/QuotationDialog';
import { useRows } from '../components/More';
import { usePages } from '../lib/usePages';
import { useKeepFresh, useShop } from '../lib/useShop';
import { Empty } from '../components/Empty';
import { HistoryIcon } from '../components/Icons';

export function HistoryPage() {
  const shop = useShop();

  const [open, setOpen] = useState<Bill | null>(null);
  /** A payment tapped in the list (build 115): its details and slip. */
  const [openPay, setOpenPay] = useState<Payment | null>(null);
  const navigate = useNavigate();
  /** Bills (and money received), or the quotations, which are never sales. */
  const [showing, setShowing] = useState<'bills' | 'quotations'>('bills');
  const [openQuote, setOpenQuote] = useState<Quotation | null>(null);
  const [quoteTick, setQuoteTick] = useState(0);
  const quotes = usePages<Quotation>({
    ask: (limit, skip) => api.listQuotations(limit, skip), keyOf: (q) => q.no,
    on: showing === 'quotations', again: [quoteTick, shop.bills, shop.dataVersion],
  });
  // Open ones first; a quotation made into a bill (or cancelled) is closed, under its own heading.
  const quoteList = useMemo(() => {
    const all = quotes.rows ?? [];
    return [...all.filter((q) => q.status === 'open'), ...all.filter((q) => q.status !== 'open')];
  }, [quotes.rows]);
  const quoteRows = useRows(quoteList, 'quotations', quotes);
  useKeepFresh();
  // "No bills yet" only after a load that worked, never because one failed.
  const view = historyView(shop.loadState, shop.bills.length);
  const [busy, setBusy] = useState(false);
  const refresh = () => {
    setBusy(true);
    void shop.refresh().finally(() => setBusy(false));
  };

  const t = shop.t;
  /** "Cash", "Digital" or both: how a bill or a payment was paid (build 121). */
  const howOf = (taken: number, digital?: number): string => {
    const how = howSaid(taken, digital, { cash: t('pay.cashWord'), digital: t('pay.digitalWord') }, money);
    return how ? ' · ' + how : '';
  };
  // Money received with no bill, listed among the bills at the time it was received.
  const pays = usePages<Payment>({
    ask: (limit, skip) => api.listPayments(limit, skip), keyOf: (p) => p.id, again: [shop.bills, shop.dataVersion],
  });
  // The shop keeps its newest bills at hand; older ones are read as the list is scrolled (build 118).
  const bills = usePages<Bill>({
    first: shop.bills, ask: (limit, skip) => api.listBills(limit, skip), keyOf: (b) => b.no, again: [shop.bills, shop.dataVersion],
  });
  const all = useMemo(() => {
    type Row = { at: string; bill?: Bill; pay?: Payment };
    const b = bills.rows ?? [];
    const p = pays.rows ?? [];
    // Only as far back as both have been read, so neither stands alone below the other's last row.
    const from = loadedFrom([{ rows: b, more: bills.more }, { rows: p, more: pays.more }]);
    const list: Row[] = [...b.map((bill) => ({ at: bill.at, bill })), ...p.map((pay) => ({ at: pay.at, pay }))];
    return list.filter((r) => r.at >= from).sort((x, y) => y.at.localeCompare(x.at));
  }, [bills.rows, bills.more, pays.rows, pays.more]);
  const billRows = useRows(all, 'bills', {
    more: bills.more || pays.more, busy: bills.busy || pays.busy, loadMore: () => { bills.loadMore(); pays.loadMore(); },
  });

  return (
    <div className="page">

      {/* Not a reports module -- just the one number the shopkeeper counts the cash drawer against. */}
      <div className="summary">
        <div className="muted small" style={{ letterSpacing: '0.1em', fontWeight: 700 }}>{t('hist.today')}</div>
        <div className="value">{money(shop.today.total)}</div>
        <div className="muted small">
          {shop.today.count === 1 ? t('hist.oneBill') : t('hist.nBills', { n: shop.today.count })}
        </div>
        {/* What the drawer and the phone should each hold (build 121): bills and payments taken today. */}
        {shop.today.cash != null ? (
          <div className="muted small today-in">
            {t('hist.moneyIn', { cash: money(shop.today.cash), digital: money(shop.today.digital ?? 0) })}
          </div>
        ) : null}
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, alignItems: 'center' }}>
        <div className="stock-chips" role="tablist" style={{ marginRight: 'auto' }}>
          <button type="button" role="tab" aria-selected={showing === 'bills'} className={'pay-all' + (showing === 'bills' ? ' on' : '')} onClick={() => setShowing('bills')}>
            {t('hist.bills')}
          </button>
          <button type="button" role="tab" aria-selected={showing === 'quotations'} className={'pay-all' + (showing === 'quotations' ? ' on' : '')} onClick={() => setShowing('quotations')}>
            📝 {t('hist.quotations')}
          </button>
        </div>
        <button className="btn plain" onClick={() => { refresh(); setQuoteTick((n) => n + 1); }} disabled={busy} title={t('hist.refresh')} aria-label={t('hist.refresh')}>
          ↻ {t('hist.refresh')}
        </button>
      </div>

      {view.banner === 'failed' ? (
        <div className="error" role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <span style={{ flex: 1 }}>{t('hist.loadFailed')}</span>
          <button className="btn plain" onClick={refresh} disabled={busy}>{t('hist.retry')}</button>
        </div>
      ) : null}

      {showing === 'quotations' ? (
        quotes.rows == null ? (
          <p className="muted small">{t('hist.loadingBills')}</p>
        ) : quotes.rows.length === 0 ? (
          <Empty icon={<HistoryIcon />}>{t('hist.noQuotations')}</Empty>
        ) : (
          <div className="list">
            {quoteRows.rows.map((q, i, all) => (
              <div key={q.no} style={q.status !== 'open' ? { opacity: 0.65 } : undefined}>
              {q.status !== 'open' && (i === 0 || all[i - 1]!.status === 'open') ? (
                <div className="muted small town-head">{t('hist.closedQuotes')}</div>
              ) : null}
              <button className="list-row" onClick={() => setOpenQuote(q)}>
                <span className="grow">
                  <span style={{ display: 'block', fontWeight: 700 }}>
                    {t('hist.quoteNo', { no: q.no })}{q.customer?.name ? ' · ' + q.customer.name : ''}
                  </span>
                  <span className="muted small">
                    {stamp(q.at)} ·{' '}
                    {q.lines.length === 1 ? t('hist.oneItem') : t('hist.nItems', { n: q.lines.length })}
                    {' · '}
                    {q.status === 'billed' ? t('hist.quoteBilled', { no: q.billNo ?? '?' }) : q.status === 'cancelled' ? t('hist.cancelled') : t('hist.quoteOpen')}
                  {q.editedAt ? ' · ' + t('hist.quoteEdited', { when: stamp(q.editedAt) }) : ''}
                  </span>
                </span>
                <span style={{ fontWeight: 700 }}>{q.status === 'cancelled' ? '—' : money(q.total)}</span>
              </button>
              </div>
            ))}
            {quoteRows.foot}
          </div>
        )
      ) : view.body === 'empty' ? (
        <Empty icon={<HistoryIcon />}>{t('hist.noBills')}</Empty>
      ) : view.body === 'loading' ? (
        <p className="muted small">{t('hist.loadingBills')}</p>
      ) : view.body === 'none' ? null : (
        <div className="list">
          {billRows.rows.map(({ bill, pay }) => pay ? (
            <button key={pay.id} type="button" className="list-row" onClick={() => setOpenPay(pay)}>
              <span className="grow">
                <span style={{ display: 'block', fontWeight: 700 }}>{(pay.kind === 'oldBalance' ? t('pay.oldRow') : t('pay.row')) + (pay.customerName ? ' · ' + pay.customerName : '')}</span>
                <span className="muted small">
                  {stamp(pay.at)}{howOf(pay.amount, pay.digital)}{pay.note ? ' · ' + pay.note : ''}{pay.cancelled ? ' · ' + t('pay.cancelled') : ''}
                </span>
              </span>
              <span style={{ fontWeight: 700 }}>{pay.cancelled ? '—' : money(Math.abs(pay.amount))}</span>
            </button>
          ) : bill ? (
            <button key={bill.no} className="list-row" onClick={() => setOpen(bill)}>
              <span className="grow">
                <span style={{ display: 'block', fontWeight: 700 }}>{t('hist.billNo', { no: bill.no }) + (bill.customer?.name ? ' · ' + bill.customer.name : '')}</span>
                <span className="muted small">
                  {stamp(bill.at)} ·{' '}
                  {bill.lines.length === 1 ? t('hist.oneItem') : t('hist.nItems', { n: bill.lines.length })}
                  {bill.cancelled ? ' · ' + t('hist.cancelled') : howOf(bill.paid, bill.digital)}
                </span>
              </span>
              {/* A cancelled bill shows no amount: it is not money the shop took. */}
              <span style={{ fontWeight: 700 }}>{bill.cancelled ? '—' : money(bill.total)}</span>
            </button>
          ) : null)}
          {billRows.foot}
        </div>
      )}

      {open ? <BillDialog bill={open} onClose={() => setOpen(null)} /> : null}
      {openPay ? <PaymentDialog payment={openPay} onClose={() => setOpenPay(null)} /> : null}
      {openQuote ? (
        <QuotationDialog
          quotation={openQuote}
          onClose={() => setOpenQuote(null)}
          onChanged={() => setQuoteTick((n) => n + 1)}
          onMakeBill={() => navigate('/bill')}
        />
      ) : null}
    </div>
  );
}
