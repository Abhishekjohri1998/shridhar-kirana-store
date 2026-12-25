import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { billAsText, howSaid, money, stamp, historyViewSettings, receiptStyleOf, buildReceipt, hiddenLinesText, shopNameOnPaper, whatsappNumber, type Bill } from '@shridhar/shared';
import { api as billingApi } from '../lib/api';
import { Dialog } from './Dialog';
import { ReceiptView } from './ReceiptView';
import { api } from '../lib/api';
import { usePrint } from '../lib/usePrint';
import { useShop } from '../lib/useShop';

/**
 * One bill, as it printed -- with the option to print it again or cancel it.
 *
 * Shared by History and the customer's own list, because they are the same question asked from
 * two places, and a destructive action written twice is a destructive action that will diverge.
 *
 * Cancelling asks first, in the dialog that is already open rather than a second one on top: the
 * footer becomes the question. Nothing here nests a dialog inside a dialog, and the phone app
 * cannot.
 */
export function BillDialog({
  bill: listed, onClose, onCancelled, onDeleted,
}: {
  bill: Bill;
  onClose: () => void;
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
  const navigate = useNavigate();
  /** "Edit bill": the saved bill in a tab of its own on the Bill screen; Save updates it. */
  const startEdit = async () => {
    if (await shop.editBill(bill)) {
      onClose();
      navigate('/bill');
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
  // Until the whole bill arrives the lite one stands in for the title and the cancel buttons;
  // printing, sharing and the receipt wait for `loading` to clear.
  const loaded: Bill = (listed.hasInk ? full : null) ?? listed;
  /*
   * Item descriptions on the customer's copy, as set here; null until touched, then the bill's
   * own flag. Every reprint, share and the receipt below go through `bill`, so they all agree.
   */
  const [hide, setHide] = useState<boolean | null>(null);
  const bill: Bill = hide == null ? loaded : { ...loaded, hideNames: hide };
  const toggleNames = async (next: boolean) => {
    setError(null);
    setHide(next);
    try {
      await shop.setBillHideNames(listed.no, next);
    } catch (e) {
      setHide(!next);
      setError(t('hist.couldNotSave') + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  };
  const loading = listed.hasInk === true && full == null;

  /* WhatsApp from the website: wa.me with the bill as text, in the customer's chat when we
     know their number. The tablet sends the picture instead. */
  const whatsapp = async () => {
    let number = bill.customer ? whatsappNumber(bill.customer) : '';
    if (bill.customer) {
      try {
        number = whatsappNumber((await billingApi.getCustomer(bill.customer.id)).customer) || number;
      } catch { /* the bill's own copy of the phone will do */ }
    }
    const text = billAsText({ ...bill, showRate: shop.settings.showRate, receiptStyle: receiptStyleOf(shop.settings) }, shopNameOnPaper(shop.settings), shop.receiptLabels);
    window.open('https://wa.me/' + number + '?text=' + encodeURIComponent(text), '_blank', 'noopener');
  };

  const share = async () => {
    setError(null);
    try {
      await printer.shareBill(bill, shop.settings);
    } catch (e) {
      setError(t('hist.couldNotShare') + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const reprint = async () => {
    setError(null);
    try {
      await printer.printBill(bill, shop.settings);
      onClose();
    } catch (e) {
      setError(t('hist.couldNotPrint') + ': ' + (e instanceof Error ? e.message : String(e)));
    }
  };

  const cancel = async () => {
    setError(null);
    setBusy(true);
    try {
      const cancelled = await api.cancelBill(bill.no);
      // The customer's totals and today's takings both moved, and both are server-derived.
      await shop.reload();
      onCancelled?.(cancelled);
      onClose();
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

  const how = howSaid(bill.paid, bill.digital, { cash: t('pay.cashWord'), digital: t('pay.digitalWord') }, money);
  const footer = asking ? (
    <>
      <button className="btn plain" disabled={busy} onClick={() => setAsking(null)}>
        {t('hist.keepBill')}
      </button>
      <button
        className="btn danger"
        disabled={busy}
        onClick={() => void (asking === 'delete' ? remove() : cancel())}
      >
        {asking === 'delete'
          ? (busy ? t('hist.deleting') : t('hist.deleteYes'))
          : (busy ? t('hist.cancelling') : t('hist.cancelYes'))}
      </button>
    </>
  ) : (
    /* Cancelling sits apart from the buttons pressed a hundred times a day. */
    <>
      {/* Cancel while it is live; remove it once it is not. Never both: a bill has to be
          cancelled before it can go, which is what keeps the customer's balance right. */}
      {bill.cancelled ? (
        <button className="btn danger grow" onClick={() => setAsking('delete')}>
          {t('hist.deleteBill')}
        </button>
      ) : (
        /* Both, for a bill that is still live: cancelling keeps it in the book as a cancelled
           bill, deleting takes it out altogether. */
        <>
          <button className="btn plain grow" onClick={() => setAsking('cancel')}>{t('hist.cancelBill')}</button>
          <button className="btn danger" onClick={() => setAsking('delete')}>{t('hist.deleteBill')}</button>
          <button className="btn plain" disabled={loading} onClick={() => void startEdit()}>✎ {t('hist.edit')}</button>
        </>
      )}
      <button className="btn plain" onClick={onClose}>{t('common.close')}</button>
      {/* A picture of the slip, for a customer who wants a copy on their phone. Offered for a
          cancelled bill too: what it said is still what it said. */}
      <button className="btn plain" disabled={printer.busy || loading} onClick={() => void share()}>
        {printer.busy ? t('hist.sharing') : t('hist.share')}
      </button>
      <button className="btn plain" disabled={loading} onClick={() => void whatsapp()}>{t('wa.send')}</button>
      <button className="btn" disabled={printer.busy || loading || bill.cancelled} onClick={() => void reprint()}>
        {printer.busy ? t('hist.printing') : t('hist.printAgain')}
      </button>
    </>
  );

  return (
    <Dialog title={t('hist.billNo', { no: bill.no })} onClose={onClose} footer={footer}>
      {error ? <p className="error" role="alert">{error}</p> : null}

      {/* Said before the receipt, not after it: this is the thing that changes what follows. */}
      {bill.cancelled ? <p className="notice">{t('hist.cancelled')}</p> : null}
      {bill.editedAt ? <p className="muted small">{t('hist.edited')} · {stamp(bill.editedAt)}</p> : null}
      {how ? <p className="muted small">{t('hist.paidHow', { how })}</p> : null}
      {asking === 'cancel' ? <p className="notice">{t('hist.cancelNote')}</p> : null}
      {asking === 'delete' ? (
        <p className="notice">
          {bill.cancelled
            ? t('hist.deleteAsk', { no: bill.no })
            : t('hist.deleteLiveAsk', { no: bill.no })}
        </p>
      ) : null}

      {!bill.cancelled ? (
        <label className="row" style={{ marginBottom: 8, cursor: 'pointer' }}>
          <input type="checkbox" checked={bill.hideNames === true} onChange={(e) => void toggleNames(e.target.checked)} />
          <span className="small">{t('bill.hideNames')}</span>
        </label>
      ) : null}
      {bill.hideNames ? <p className="muted small" style={{ margin: '0 0 8px' }}>{t('bill.namesHidden')}</p> : null}
      {loading
        ? <p className="notice">{t('hist.loading')}</p>
        : <ReceiptView doc={buildReceipt(bill, historyViewSettings(shop.settings), shop.receiptLabels)} inkAlt={t('ink.alt')} />}
      {/* Left off the paper, still in the total: said here so the arithmetic is explained. */}
      {hiddenLinesText(bill) ? <p className="notice">{t('hist.hiddenLines', { lines: hiddenLinesText(bill) })}</p> : null}
    </Dialog>
  );
}
