import { useEffect, useMemo, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { buildReceipt, stamp, historyViewSettings, hiddenLinesText, howSaid, money, type Bill } from '@shridhar/shared';
import { Dialog } from './Dialog';
import { ReceiptView } from './ReceiptView';
import { Button, ErrorText, Notice } from './ui';
import { api } from '../lib/api';
import { usePrint } from '../lib/usePrint';
import { useShop } from '../lib/useShop';
import { C } from '../theme';

/**
 * One bill, as it printed -- with the option to print it again or cancel it.
 *
 * Shared by History and the customer's own list, because they are the same question asked from
 * two places, and a destructive action written twice is a destructive action that will diverge.
 *
 * Cancelling asks first, in the dialog that is already open rather than a second one on top: the
 * footer becomes the question. Nothing in this app nests a Modal inside a Modal.
 */
export function BillDialog({
  bill: listed, onClose, onCancelled, onDeleted, onOpenBill,
}: {
  bill: Bill | null;
  onClose: () => void;
  /** Takes the app to the Bill screen, where "Edit bill" opens the bill in a tab. */
  onOpenBill?: () => void;
  /** Called with the cancelled bill so the list behind can be brought up to date. */
  onCancelled?: (bill: Bill) => void;
  /** Called with the bill that has been removed, so the list behind can drop it. */
  onDeleted?: (bill: Bill) => void;
}) {
  const shop = useShop();
  const printer = usePrint();
  const t = shop.t;
  const [error, setError] = useState<string | null>(null);
  /** Which question the footer is asking, if any: cancelling it, or removing it for good. */
  const [asking, setAsking] = useState<'cancel' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  /** "Edit bill": the saved bill in a tab of its own on the Bill screen; Save updates it. */
  const startEdit = async () => {
    if (!bill) return;
    if (await shop.editBill(bill)) {
      onClose();
      onOpenBill?.();
    } else {
      setError(t('hist.tooManyTabs'));
    }
  };

  /*
   * A bill from the list comes without its handwriting (`lite`). The receipt, a reprint and the
   * shared picture all need the strokes, so a written bill is fetched whole before anything is
   * drawn; until it arrives the buttons wait.
   */
  const [full, setFull] = useState<Bill | null>(null);
  useEffect(() => {
    setFull(null);
    if (!listed?.hasInk) return;
    let alive = true;
    void api.getBill(listed.no)
      .then((b) => { if (alive) setFull(b); })
      .catch((e) => { if (alive) setError(t('hist.couldNotLoad') + ': ' + (e instanceof Error ? e.message : String(e))); });
    return () => { alive = false; };
  }, [listed]);
  const loaded = listed?.hasInk ? full : listed;
  /*
   * Item descriptions on the customer's copy, as set here; null until touched, then the bill's
   * own flag. Every reprint, share and the receipt go through `bill`, so they all agree.
   */
  const [hide, setHide] = useState<boolean | null>(null);
  useEffect(() => setHide(null), [listed]);
  const bill = useMemo(
    () => (loaded && hide != null ? { ...loaded, hideNames: hide } : loaded),
    [loaded, hide],
  );
  const toggleNames = async (next: boolean) => {
    if (!listed) return;
    setError(null);
    setHide(next);
    try {
      await shop.setBillHideNames(listed.no, next);
    } catch (e) {
      setHide(!next);
      setError(t('hist.couldNotSave') + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  };
  const loading = listed != null && bill == null;

  const doc = useMemo(
    // History's on-screen view is always the normal layout; Print again and Share follow the
    // shop's receipt style (receiptLayout), through usePrint with the real settings.
    () => (bill ? buildReceipt(bill, historyViewSettings(shop.settings), shop.receiptLabels) : null),
    [bill, shop.settings, shop.receiptLabels],
  );

  const close = () => {
    setAsking(null);
    setError(null);
    onClose();
  };

  const share = async () => {
    if (!bill) return;
    setError(null);
    try {
      await printer.shareBill(bill, shop.settings);
    } catch (e) {
      setError(t('hist.couldNotShare') + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const whatsapp = async () => {
    if (!bill) return;
    setError(null);
    try {
      await printer.whatsappBill(bill, shop.settings);
    } catch (e) {
      setError(t('wa.failed') + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const reprint = async () => {
    if (!bill) return;
    setError(null);
    try {
      await printer.printBill(bill, shop.settings);
      close();
    } catch (e) {
      setError(t('hist.couldNotPrint') + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const cancel = async () => {
    if (!bill) return;
    setError(null);
    setBusy(true);
    try {
      const cancelled = await api.cancelBill(bill.no);
      // The customer's totals and today's takings both moved, and both are server-derived.
      await shop.reload();
      onCancelled?.(cancelled);
      close();
    } catch (e) {
      setError(t('hist.couldNotCancel') + ': ' + (e instanceof Error ? e.message : String(e)));
      setAsking(null);
    } finally {
      setBusy(false);
    }
  };

  /**
   * Gone for good, which the server allows only for a bill that is already cancelled.
   *
   * Cancelling is what takes a bill's money back out of the customer's figures, so this moves no
   * money at all -- it clears a mistake out of the history list and nothing more.
   */
  const remove = async () => {
    if (!bill) return;
    setError(null);
    setBusy(true);
    try {
      // A live bill goes in one step: the server cancels it -- moving the money back out
      // of the customer's totals -- and then deletes it.
      await api.deleteBill(bill.no, !bill.cancelled);
      await shop.reload();
      onDeleted?.(bill);
      close();
    } catch (e) {
      setError(t('hist.couldNotDelete') + ': ' + (e instanceof Error ? e.message : String(e)));
      setAsking(null);
    } finally {
      setBusy(false);
    }
  };

  const how = bill ? howSaid(bill.paid, bill.digital, { cash: t('pay.cashWord'), digital: t('pay.digitalWord') }, money) : '';
  const footer = asking ? (
    <>
      <Button
        label={t('hist.keepBill')}
        tone="plain"
        disabled={busy}
        onPress={() => setAsking(null)}
        style={{ flex: 1 }}
      />
      <Button
        label={
          asking === 'delete'
            ? (busy ? t('hist.deleting') : t('hist.deleteYes'))
            : (busy ? t('hist.cancelling') : t('hist.cancelYes'))
        }
        tone="danger"
        disabled={busy}
        onPress={() => void (asking === 'delete' ? remove() : cancel())}
        style={{ flex: 1 }}
      />
    </>
  ) : (
    /*
     * Two rows, not four buttons in one.
     *
     * Cancelling sits on its own line above the rest: four labels across a phone leaves none of
     * them readable, and a destructive action does not belong shoulder to shoulder with the one
     * pressed a hundred times a day.
     */
    <View style={{ flex: 1, gap: 8 }}>
      {/* Cancel while it is live; remove it once it is not. Never both: a bill has to be
          cancelled before it can go, which is what keeps the customer's balance right. */}
      {bill?.cancelled ? (
        <Button label={t('hist.deleteBill')} tone="danger" onPress={() => setAsking('delete')} />
      ) : (
        /* Both, for a bill that is still live: cancelling keeps it in the book as a cancelled
           bill, deleting takes it out altogether. The second asks first and says that the
           customer's balance moves with it. */
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button
            label={t('hist.cancelBill')}
            tone="plain"
            onPress={() => setAsking('cancel')}
            style={{ flex: 1 }}
          />
          <Button
            label={t('hist.deleteBill')}
            tone="danger"
            onPress={() => setAsking('delete')}
            style={{ flex: 1 }}
          />
          <Button
            label={'✎ ' + t('hist.edit')}
            tone="plain"
            onPress={() => void startEdit()}
            disabled={loading}
            style={{ flex: 1 }}
          />
        </View>
      )}
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Button label={t('common.close')} tone="plain" onPress={close} style={{ flex: 1 }} />
        {/* A picture of the slip, for a customer who wants a copy on their phone. Offered for a
            cancelled bill too: what it said is still what it said. */}
        <Button
          label={printer.busy ? t('hist.sharing') : t('hist.share')}
          tone="plain"
          onPress={() => void share()}
          disabled={printer.busy || loading}
          style={{ flex: 1 }}
        />
        <Button
          label={t('wa.send')}
          tone="plain"
          onPress={() => void whatsapp()}
          disabled={printer.busy || loading}
          style={{ flex: 1 }}
        />
        <Button
          label={printer.busy ? t('hist.printing') : t('hist.printAgain')}
          onPress={() => void reprint()}
          disabled={printer.busy || loading || bill?.cancelled === true}
          style={{ flex: 1.3 }}
        />
      </View>
    </View>
  );

  return (
    <Dialog
      visible={listed != null}
      title={listed ? t('hist.billNo', { no: listed.no }) : ''}
      onClose={close}
      footer={footer}
    >
      {error ? <ErrorText>{error}</ErrorText> : null}

      {/* Said before the receipt, not after it: this is the thing that changes what follows. */}
      {bill?.cancelled ? <Notice>{t('hist.cancelled')}</Notice> : null}
      {bill?.editedAt ? <Text style={{ color: C.soft, fontSize: 13, marginBottom: 6 }}>{t('hist.edited')} · {stamp(bill.editedAt)}</Text> : null}
      {how ? <Text style={{ color: C.soft, fontSize: 14, marginBottom: 6 }}>{t('hist.paidHow', { how })}</Text> : null}
      {asking === 'cancel' ? <Notice>{t('hist.cancelNote')}</Notice> : null}
      {asking === 'delete' && bill ? (
        <Notice>
          {bill.cancelled
            ? t('hist.deleteAsk', { no: bill.no })
            : t('hist.deleteLiveAsk', { no: bill.no })}
        </Notice>
      ) : null}

      {bill && !bill.cancelled ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 8 }}>
          <Switch
            value={bill.hideNames === true}
            onValueChange={(v) => void toggleNames(v)}
            trackColor={{ true: C.accent, false: C.line }}
          />
          <Text style={{ flex: 1, color: C.ink }}>{t('bill.hideNames')}</Text>
        </View>
      ) : null}
      {bill?.hideNames ? <Notice>{t('bill.namesHidden')}</Notice> : null}
      {doc ? <ReceiptView doc={doc} /> : null}
      {loading ? <Notice>{t('hist.loading')}</Notice> : null}
      {/* Left off the paper, still in the total: said here so the arithmetic is explained. */}
      {bill && hiddenLinesText(bill) ? (
        <Notice>{t('hist.hiddenLines', { lines: hiddenLinesText(bill) })}</Notice>
      ) : null}
    </Dialog>
  );
}
