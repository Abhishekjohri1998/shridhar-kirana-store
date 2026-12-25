import { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import {
  backTo, balanceAsOf, customerName, howSaid, money, stamp, whatsappNumber, type Customer, type Payment, type PaymentSlip,
} from '@shridhar/shared';
import { Dialog } from './Dialog';
import { Button, ErrorText, Notice } from './ui';
import { api } from '../lib/api';
import { useShop } from '../lib/useShop';
import { usePrint } from '../lib/usePrint';
import { C } from '../theme';

/*
 * A payment opened from History (build 115): who paid, how much, when, and their balance before and
 * after it, with the slip to print, share or WhatsApp -- as from the customer's own profile. The
 * customer is read when it opens: History knows only their id.
 */
export function PaymentDialog({ payment, onClose }: { payment: Payment | null; onClose: () => void }) {
  const shop = useShop();
  const t = shop.t;
  const printer = usePrint();
  const [who, setWho] = useState<{ customer: Customer; balance: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    setWho(null);
    setError(null);
    setDone(null);
    if (!payment) return undefined;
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

  const slip = (): PaymentSlip | null => (payment && who ? {
    amount: payment.amount,
    ...(payment.digital == null ? {} : { digital: payment.digital }),
    at: payment.at,
    note: payment.note,
    customer: { name: who.customer.name, nameKn: who.customer.nameKn, phone: who.customer.phone },
    balance: who.balance,
  } : null);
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
  const isOld = payment?.kind === 'oldBalance';
  const s = slip();
  const how = payment ? howSaid(payment.amount, payment.digital, { cash: t('pay.cashWord'), digital: t('pay.digitalWord') }, money) : '';
  const say = (n: number) => (n < 0 ? t('pay.advanceAmt', { amount: money(-n) }) : money(n));

  return (
    <Dialog
      visible={payment != null}
      title={who ? t('hist.payFrom', { name: customerName(who.customer, shop.lang) || who.customer.phone }) : t('pay.slip')}
      onClose={onClose}
      footer={
        <View style={{ flex: 1, gap: 8 }}>
          {s && !isOld && !payment?.cancelled ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <Button label={t('hist.share')} tone="plain" disabled={printer.busy} style={{ flex: 1 }}
                onPress={() => void run(() => printer.sharePayment(s, shop.settings), t('pay.couldNotShare'))} />
              <Button label={t('wa.send')} tone="plain" disabled={printer.busy} style={{ flex: 1 }}
                onPress={() => { if (who) void run(() => printer.whatsappPayment(s, shop.settings, whatsappNumber(who.customer)), t('wa.failed')); }} />
              <Button label={printer.busy ? t('hist.printing') : t('pay.print')} disabled={printer.busy} style={{ flex: 1.3 }}
                onPress={() => void run(() => printer.printPayment(s, shop.settings), t('hist.couldNotPrint'), t('pay.printed'))} />
            </View>
          ) : null}
          <Button label={t('common.close')} tone="plain" onPress={onClose} />
        </View>
      }
    >
      {payment ? (
        <View>
          {error ? <ErrorText>{error}</ErrorText> : null}
          {done ? <Notice>{done}</Notice> : null}
          <Text style={styles.kind}>{isOld ? t('pay.oldRow') : t('pay.row')}</Text>
          <Text style={styles.amount}>{money(Math.abs(payment.amount))}</Text>
          <Text style={styles.small}>
            {stamp(payment.at)}{how ? ' · ' + how : ''}{payment.note ? ' · ' + payment.note : ''}{payment.cancelled ? ' · ' + t('pay.cancelled') : ''}
          </Text>
          {who ? (
            !isOld ? <Text style={styles.small}>{t('pay.oldThenNew', { before: say(Math.round((who.balance + payment.amount) * 100) / 100), after: say(who.balance) })}</Text> : null
          ) : !error ? <ActivityIndicator color={C.accent} style={{ marginTop: 10 }} /> : null}
        </View>
      ) : null}
    </Dialog>
  );
}

const styles = StyleSheet.create({
  kind: { fontSize: 14, color: C.soft, fontWeight: '700' },
  amount: { fontSize: 30, fontWeight: '800', color: C.ink, marginVertical: 4 },
  small: { fontSize: 14, color: C.soft, marginTop: 4 },
});
