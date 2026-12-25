import { useEffect, useState } from 'react';
import {
  backTo, balanceAsOf, customerName, howSaid, money, paymentAsText, shopNameOnPaper, stamp, whatsappNumber, type Customer, type Payment, type PaymentSlip,
} from '@shridhar/shared';
import { Dialog } from './Dialog';
import { api } from '../lib/api';
import { useShop } from '../lib/useShop';
import { usePrint } from '../lib/usePrint';

/*
 * A payment opened from History (build 115): who paid, how much, when, and their balance before and
 * after it, with the slip to print, share or WhatsApp -- as from the customer's own profile.
 */
export function PaymentDialog({ payment, onClose }: { payment: Payment; onClose: () => void }) {
  const shop = useShop();
  const t = shop.t;
  const printer = usePrint();
  const [who, setWho] = useState<{ customer: Customer; balance: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    api.getCustomer(payment.customerId)
      .then(async (got) => {
        // An old payment of a regular: every bill and payment since it, not only the last hundred.
        const id = payment.customerId;
        const [bills, payments] = await Promise.all([
          backTo(got.bills, payment.at, (b) => b.no, (skip) => api.listBills(100, skip, id)),
          backTo(got.payments ?? [], payment.at, (p) => p.id, (skip) => api.listPayments(100, skip, id)),
        ]);
        if (!alive) return;
        setWho({ customer: got.customer, balance: balanceAsOf(got.customer.balance, bills, payments, payment.at) });
      })
      .catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [payment]);

  const slip: PaymentSlip | null = who ? {
    amount: payment.amount,
    ...(payment.digital == null ? {} : { digital: payment.digital }),
    at: payment.at,
    note: payment.note,
    customer: { name: who.customer.name, nameKn: who.customer.nameKn, phone: who.customer.phone },
    balance: who.balance,
  } : null;
  const run = async (job: () => Promise<void>, failed: string, ok?: string) => {
    setError(null);
    setDone(null);
    try {
      await job();
      if (ok) setDone(ok);
    } catch (e) {
      setError(failed + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  };
  const isOld = payment.kind === 'oldBalance';
  const how = howSaid(payment.amount, payment.digital, { cash: t('pay.cashWord'), digital: t('pay.digitalWord') }, money);
  const say = (n: number) => (n < 0 ? t('pay.advanceAmt', { amount: money(-n) }) : money(n));

  return (
    <Dialog
      title={who ? t('hist.payFrom', { name: customerName(who.customer, shop.lang) || who.customer.phone }) : t('pay.slip')}
      onClose={onClose}
      footer={
        <>
          {slip && !isOld && !payment.cancelled ? (
            <>
              <button className="btn" disabled={printer.busy}
                onClick={() => void run(() => printer.printPayment(slip, shop.settings), t('hist.couldNotPrint'), t('pay.printed'))}>
                {printer.busy ? t('hist.printing') : t('pay.print')}
              </button>
              <button className="btn plain" disabled={printer.busy}
                onClick={() => void run(() => printer.sharePayment(slip, shop.settings), t('pay.couldNotShare'))}>
                {t('hist.share')}
              </button>
              <button className="btn plain" onClick={() => {
                if (!who) return;
                const text = paymentAsText(slip, shopNameOnPaper(shop.settings), shop.receiptLabels);
                window.open('https://wa.me/' + whatsappNumber(who.customer) + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
              }}>
                {t('wa.send')}
              </button>
            </>
          ) : null}
          <button className="btn plain" onClick={onClose}>{t('common.close')}</button>
        </>
      }
    >
      {error ? <p className="error">{error}</p> : null}
      {done ? <p className="muted small">{done}</p> : null}
      <p className="muted" style={{ margin: 0, fontWeight: 700 }}>{isOld ? t('pay.oldRow') : t('pay.row')}</p>
      <p style={{ margin: '4px 0', fontSize: 28, fontWeight: 800 }}>{money(Math.abs(payment.amount))}</p>
      <p className="muted small" style={{ margin: 0 }}>
        {stamp(payment.at)}{how ? ' · ' + how : ''}{payment.note ? ' · ' + payment.note : ''}{payment.cancelled ? ' · ' + t('pay.cancelled') : ''}
      </p>
      {who && !isOld ? (
        <p className="muted small">{t('pay.oldThenNew', { before: say(Math.round((who.balance + payment.amount) * 100) / 100), after: say(who.balance) })}</p>
      ) : null}
      {!who && !error ? <p className="muted small">…</p> : null}
    </Dialog>
  );
}
