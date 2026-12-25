import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import {
  billPdfName, buildCustomerCard, buildPaymentReceipt, buildReceipt, customerCardName, paperProfile, paymentSlipName, printSpeedOf,
  type Bill, type LabelRoll, type PaymentSlip, type ReceiptDoc, type Settings,
} from '@shridhar/shared';
import { ReceiptView } from '../components/ReceiptView';
import {
  applyPaperToPrintSheet,
  chooseBluetoothPrinter, chooseSerialPrinter, connectedPrinterName, connectedSerialName,
  isWebBluetoothAvailable, isWebSerialAvailable, loadBaudRate, loadPrintMode,
  billPdf, printViaBluetooth, printViaSerial, printViaSystem, receiptPng, saveBaudRate, savePrintMode,
  type PrintMode,
} from '../print';
import { useShop } from './useShop';

type PrintApi = {
  mode: PrintMode;
  setMode: (mode: PrintMode) => void;
  busy: boolean;

  bluetoothAvailable: boolean;
  bluetoothPrinter: string | null;
  connectBluetooth: () => Promise<void>;

  serialAvailable: boolean;
  serialPrinter: string | null;
  connectSerial: () => Promise<void>;
  baudRate: number;
  setBaudRate: (rate: number) => void;

  /** Renders the receipt and sends it to whichever printer the shop is set up for. */
  printBill: (bill: Bill, settings: Settings) => Promise<void>;
  /** Hands the bill as an A4 PDF to the browser's share sheet, or saves it if there is none. */
  shareBill: (bill: Bill, settings: Settings) => Promise<void>;
  /** A payment slip (build 102) on the shop's printer. */
  printPayment: (slip: PaymentSlip, settings: Settings) => Promise<void>;
  /** The payment slip's picture to the share sheet, or saved where there is none. */
  sharePayment: (slip: PaymentSlip, settings: Settings) => Promise<void>;
  /** A customer's QR card (build 105) on the receipt printer. */
  printCard: (customer: CardCustomer, settings: Settings, roll?: LabelRoll) => Promise<void>;
  /** The customer's QR card as a picture, to share. */
  shareCard: (customer: CardCustomer, settings: Settings, roll?: LabelRoll) => Promise<void>;
};

/** Who a QR card is for. */
type CardCustomer = { id: string; name: string; nameKn?: string; phone?: string };

const Ctx = createContext<PrintApi | null>(null);

export function PrintProvider({ children }: { children: ReactNode }) {
  const shop = useShop();
  const [doc, setDoc] = useState<ReceiptDoc | null>(null);
  const [mode, setModeState] = useState<PrintMode>(() => loadPrintMode());
  const [busy, setBusy] = useState(false);
  const [bluetoothPrinter, setBluetoothPrinter] = useState<string | null>(() => connectedPrinterName());
  const [serialPrinter, setSerialPrinter] = useState<string | null>(() => connectedSerialName());
  const [baudRate, setBaudRateState] = useState<number>(() => loadBaudRate());

  const paper = paperProfile(shop.settings.paper);

  // The print stylesheet has to describe the roll the shop actually loads, and that is a setting.
  useEffect(() => {
    applyPaperToPrintSheet(paper);
  }, [paper]);

  const setMode = useCallback((next: PrintMode) => {
    setModeState(next);
    savePrintMode(next);
  }, []);

  const setBaudRate = useCallback((rate: number) => {
    setBaudRateState(rate);
    saveBaudRate(rate);
  }, []);

  const connectBluetooth = useCallback(async () => {
    const name = await chooseBluetoothPrinter();
    setBluetoothPrinter(name);
    setMode('bluetooth');
  }, [setMode]);

  const connectSerial = useCallback(async () => {
    const name = await chooseSerialPrinter(baudRate);
    setSerialPrinter(name);
    setMode('serial');
  }, [baudRate, setMode]);

  /** Any slip -- a bill, a quotation, a payment -- to whichever printer the shop is set up for. */
  const printDoc = useCallback(
    async (built: ReceiptDoc, settings: Settings) => {
      setBusy(true);
      // Mounted into #print-root either way: the system path prints that element, and having it
      // in hidden markup costs nothing on the direct paths.
      setDoc(built);
      try {
        if (mode === 'bluetooth') await printViaBluetooth(built, printSpeedOf(settings));
        else if (mode === 'serial') await printViaSerial(built, printSpeedOf(settings));
        else await printViaSystem();
      } finally {
        setBusy(false);
      }
    },
    [mode],
  );

  const printBill = useCallback(
    (bill: Bill, settings: Settings) => printDoc(buildReceipt(bill, settings, shop.receiptLabels), settings),
    [printDoc, shop.receiptLabels],
  );

  const printPayment = useCallback(
    (slip: PaymentSlip, settings: Settings) => printDoc(buildPaymentReceipt(slip, settings, shop.receiptLabels), settings),
    [printDoc, shop.receiptLabels],
  );

  const printCard = useCallback(
    (customer: CardCustomer, settings: Settings, roll?: LabelRoll) => printDoc(buildCustomerCard(customer, settings, roll), settings),
    [printDoc],
  );

  /** A slip as a picture: shared where the browser can, saved where it cannot. */
  const sharePicture = useCallback(
    async (doc: ReceiptDoc, name: string, title: string) => {
      setBusy(true);
      try {
        const blob = await receiptPng(doc);
        const file = new File([blob], name, { type: 'image/png' });
        if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title });
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      } finally {
        setBusy(false);
      }
    },
    [],
  );
  const shareCard = useCallback(
    (customer: CardCustomer, settings: Settings, roll?: LabelRoll) =>
      sharePicture(buildCustomerCard(customer, settings, roll), customerCardName(customer), shop.t('cs.qr')),
    [sharePicture, shop],
  );

  /** The payment slip as a picture: shared where the browser can, saved where it cannot. */
  const sharePayment = useCallback(
    async (slip: PaymentSlip, settings: Settings) => {
      setBusy(true);
      try {
        const blob = await receiptPng(buildPaymentReceipt(slip, settings, shop.receiptLabels));
        const name = paymentSlipName(slip);
        const file = new File([blob], name, { type: 'image/png' });
        if (typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title: shop.t('pay.slip') });
          return;
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 0);
      } finally {
        setBusy(false);
      }
    },
    [shop],
  );

  /**
   * The bill as an A4 PDF, shared or saved.
   *
   * It used to be a picture of the slip, which a forty-line bill turned into a strip nobody could
   * read. The PDF is a table on A4 pages (billPdfPages), handwriting included.
   *
   * navigator.share with a file is the good path and it exists on Android Chrome, which is what
   * the counter would use. Where it does not -- a desktop browser, or one that will not take
   * files -- the picture is saved instead, and the shopkeeper attaches it themselves. Failing
   * outright because the browser is the wrong one would be the worst of the three.
   */
  const shareBill = useCallback(
    async (bill: Bill, settings: Settings) => {
      setBusy(true);
      try {
        const blob = await billPdf(bill, settings, shop.receiptLabels);
        const name = billPdfName(bill);
        const file = new File([blob], name, { type: 'application/pdf' });

        const canShareFile =
          typeof navigator.canShare === 'function' && navigator.canShare({ files: [file] });
        if (canShareFile) {
          await navigator.share({ files: [file], title: (bill.kind === 'quotation' ? shop.t('hist.quoteNo', { no: bill.no }) : shop.t('hist.billNo', { no: bill.no })) });
          return;
        }

        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        a.click();
        // Revoked on the next turn, so the click has had the URL before it goes.
        setTimeout(() => URL.revokeObjectURL(url), 0);
      } finally {
        setBusy(false);
      }
    },
    [shop],
  );

  const value = useMemo<PrintApi>(
    () => ({
      mode, setMode, busy,
      bluetoothAvailable: isWebBluetoothAvailable(),
      bluetoothPrinter,
      connectBluetooth,
      serialAvailable: isWebSerialAvailable(),
      serialPrinter,
      connectSerial,
      baudRate,
      setBaudRate,
      printBill,
      shareBill,
      printPayment,
      sharePayment,
      printCard,
      shareCard,
    }),
    [mode, setMode, busy, bluetoothPrinter, connectBluetooth, serialPrinter, connectSerial, baudRate, setBaudRate, printBill, shareBill,
      printPayment, sharePayment, printCard, shareCard],
  );

  const printRoot = typeof document === 'undefined' ? null : document.getElementById('print-root');

  return (
    <Ctx.Provider value={value}>
      {children}
      {doc && printRoot ? createPortal(<ReceiptView doc={doc} forPrint inkAlt={shop.t('ink.alt')} />, printRoot) : null}
    </Ctx.Provider>
  );
}

export function usePrint(): PrintApi {
  const api = useContext(Ctx);
  if (!api) throw new Error('usePrint must be used inside PrintProvider');
  return api;
}
