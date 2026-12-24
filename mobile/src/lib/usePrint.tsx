import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import {
  billPdfName, billPdfPages, buildBarcodeLabel, buildCustomerCard, buildPaymentReceipt, buildReceipt, customerCardName, paymentSlipName, pdfFromJpegs, receiptAsText, money, shopNameOnPaper,
  lineHasSomething, printSpeedOf, whatsappNumber,
  type Bill, type PaymentSlip, type ReceiptDoc, type Settings,
} from '@shridhar/shared';
import { api } from './api';
import { base64ToBytes, bytesToBase64 } from './base64';
import { shareFileToWhatsApp, shareToWhatsApp, whatsAppTakesPdf } from './native';
import { RasterBridge, type RasterHandle } from '../print/RasterBridge';
import { rasterToEscPos } from '../print/escpos';
import { type BarcodeLabel } from '../print/labels';
import {
  PrinterError, connectPrinter, isPrintingAvailable, listPairedPrinters, loadPrinterLetGo, loadSavedPrinter, printBytes, printerStatus,
  releasePrinterNow, savePrinterLetGo, saveSelectedPrinter, setPrinterLetGo, warmPrinter, type LetGoMode, type PairedPrinter,
} from '../print/bluetooth';

/** Why a quiet connect is asked for (build 110); which ones count depends on the let-go mode. */
export type WarmReason = 'line' | 'details' | 'front';

/** Whether a warm-up for `reason` is wanted in `mode`. */
export function warmWanted(mode: LetGoMode, reason: WarmReason): boolean {
  if (reason === 'details') return true;
  if (reason === 'line') return mode !== 'now';
  return mode === 'leave';
}

/**
 * What the Bill screen's printer chip says. 'ready' (build 99): it printed (or connected) here
 * since the app opened, and is let go between bills so other apps can print on it too.
 */
export type PrinterState = 'none' | 'checking' | 'connected' | 'ready' | 'disconnected' | 'off';
import { useShop } from './useShop';

type PrintApi = {
  available: boolean;
  busy: boolean;
  printer: PairedPrinter | null;
  choosePrinter: (printer: PairedPrinter | null) => Promise<void>;
  listPrinters: () => Promise<PairedPrinter[]>;
  printBill: (bill: Bill, settings: Settings) => Promise<void>;
  /** Hands the bill, as an A4 PDF, to whatever the phone can share with. */
  shareBill: (bill: Bill, settings: Settings) => Promise<void>;
  /**
   * The bill's PDF straight into the customer's WhatsApp chat; the shopkeeper taps Send. A build
   * before 90 cannot hand WhatsApp a PDF, and sends the slip's picture as it always did.
   * Falls back to the share sheet when WhatsApp is not installed or the build lacks the module.
   */
  whatsappBill: (bill: Bill, settings: Settings) => Promise<void>;
  /** A payment slip (build 102) on the receipt printer. */
  printPayment: (slip: PaymentSlip, settings: Settings) => Promise<void>;
  /** The payment slip's picture, to whatever the phone can share with. */
  sharePayment: (slip: PaymentSlip, settings: Settings) => Promise<void>;
  /** The payment slip's picture into the customer's WhatsApp chat; the share sheet without WhatsApp. */
  whatsappPayment: (slip: PaymentSlip, settings: Settings, number: string) => Promise<void>;
  /** A customer's QR card (build 105) on the receipt printer. */
  printCard: (customer: CardCustomer, settings: Settings, heightMm?: number) => Promise<void>;
  /** The customer's QR card as a picture, to share. */
  shareCard: (customer: CardCustomer, settings: Settings, heightMm?: number) => Promise<void>;
  /** Whether the chosen printer is connected, checked every little while. */
  printerState: PrinterState;
  /** The chip's tap: connect now (or check again). */
  connectNow: () => Promise<void>;
  /** Barcode labels from the Stock tab, on the receipt printer. */
  printLabels: (labels: BarcodeLabel[], copies: number, heightMm?: number) => Promise<void>;
  /** When the printer is let go for other apps, on this device (build 110). */
  letGo: LetGoMode;
  setLetGo: (mode: LetGoMode) => void;
  /**
   * A quiet connect ahead of Print (build 110): the bill's first line, its details opening, the app
   * back in front with a bill on it. Never says an error; the chip shows how it went.
   */
  warmUp: (reason: WarmReason) => void;
};

/** Who a QR card is for. */
type CardCustomer = { id: string; name: string; nameKn?: string; phone?: string };

const Ctx = createContext<PrintApi | null>(null);

export function PrintProvider({ children }: { children: ReactNode }) {
  const shop = useShop();
  const raster = useRef<RasterHandle | null>(null);
  const [busy, setBusy] = useState(false);
  const [printer, setPrinter] = useState<PairedPrinter | null>(null);
  const [printerState, setPrinterStateRaw] = useState<PrinterState>('none');
  /** It printed or connected here since the app opened, and has not failed since. */
  const reachable = useRef(false);
  // Let go between bills (releasePrinterLater), a printer that worked reads as ready, not lost.
  const setPrinterState = useCallback((s: PrinterState) => {
    setPrinterStateRaw(s === 'disconnected' && reachable.current ? 'ready' : s);
  }, []);

  // Checked now and every 20 seconds: a printer switched off or out of range shows at once.
  useEffect(() => {
    if (!printer) { setPrinterState('none'); return; }
    let alive = true;
    const check = () => { void printerStatus(printer.address).then((s) => { if (alive) setPrinterState(s); }); };
    setPrinterState('checking');
    check();
    const timer = setInterval(check, 20000);
    return () => { alive = false; clearInterval(timer); };
  }, [printer, setPrinterState]);

  const connectNow = useCallback(async () => {
    if (!printer) return;
    setPrinterState('checking');
    try {
      await connectPrinter(printer.address);
      reachable.current = true;
    } catch {
      reachable.current = false;
    }
    setPrinterState(await printerStatus(printer.address));
  }, [printer, setPrinterState]);

  /** A slip sent: the chip says how it went, and whether the printer counts as reachable. */
  const sent = useCallback(async (job: () => Promise<void>) => {
    try {
      await job();
      reachable.current = true;
      setPrinterStateRaw('connected');
    } catch (e) {
      reachable.current = false;
      setPrinterStateRaw('disconnected');
      throw e;
    }
  }, []);

  useEffect(() => {
    let alive = true;
    void loadSavedPrinter().then((saved) => {
      if (alive) setPrinter(saved);
    });
    return () => {
      alive = false;
    };
  }, []);

  /*
   * Build 110: when the printer is let go for other apps, a choice kept on this device. Held while
   * the app is in front (by default), it is let go the moment the app goes to the background, and
   * connected again quietly when the app comes back with a bill on it.
   */
  const [letGo, setLetGoState] = useState<LetGoMode>('leave');
  const letGoRef = useRef<LetGoMode>('leave');
  const printerRef = useRef<PairedPrinter | null>(null);
  printerRef.current = printer;
  const billOn = useRef(false);
  billOn.current = shop.cart.some(lineHasSomething);
  useEffect(() => {
    let alive = true;
    void loadPrinterLetGo().then((mode) => {
      if (!alive) return;
      letGoRef.current = mode;
      setLetGoState(mode);
      setPrinterLetGo(mode, printerRef.current?.address);
    });
    return () => { alive = false; };
  }, []);
  const setLetGo = useCallback((mode: LetGoMode) => {
    letGoRef.current = mode;
    setLetGoState(mode);
    setPrinterLetGo(mode, printerRef.current?.address);
    void savePrinterLetGo(mode);
  }, []);

  const warmUp = useCallback((reason: WarmReason) => {
    const p = printerRef.current;
    if (!p || !isPrintingAvailable() || !warmWanted(letGoRef.current, reason)) return;
    void (async () => {
      // Quiet: a failed warm-up is not an error, only the chip says how the printer is.
      if (await warmPrinter(p.address)) {
        reachable.current = true;
        setPrinterStateRaw('connected');
      } else {
        setPrinterState(await printerStatus(p.address));
      }
    })();
  }, [setPrinterState]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      const p = printerRef.current;
      if (!p) return;
      if (next === 'background' || next === 'inactive') {
        // For the app the shop switched to: let go now, after any slip under way.
        releasePrinterNow(p.address);
        setPrinterState('disconnected');
      } else if (next === 'active') {
        if (billOn.current) warmUp('front');
        else void printerStatus(p.address).then(setPrinterState);
      }
    });
    return () => sub.remove();
  }, [setPrinterState, warmUp]);

  const choosePrinter = useCallback(async (next: PairedPrinter | null) => {
    setPrinter(next);
    await saveSelectedPrinter(next);
  }, []);

  /** Any slip -- a bill, a quotation, a payment -- on the chosen printer. */
  const printDoc = useCallback(
    async (doc: ReceiptDoc, settings: Settings) => {
      if (!printer) throw new PrinterError(shop.t('set.printerNone'));
      if (busy) throw new PrinterError(shop.t('bill.printing'));
      setBusy(true);
      try {
        const speed = printSpeedOf(settings);
        // A typed English bill goes out as the printer's own text: no image, prints at once.
        // Handwriting or Kannada anywhere needs the picture.
        let bytes = receiptAsText(doc);
        if (!bytes) {
          const dots = await raster.current?.rasterize(doc);
          if (!dots) throw new PrinterError('The receipt renderer is not ready yet. Try once more.');
          bytes = rasterToEscPos(dots, speed, doc.height != null);
        }
        await sent(() => printBytes(printer.address, bytes, speed));
      } finally {
        setBusy(false);
      }
    },
    [busy, printer, shop],
  );

  const printBill = useCallback(
    (bill: Bill, settings: Settings) => printDoc(buildReceipt(bill, settings, shop.receiptLabels), settings),
    [printDoc, shop],
  );

  const printPayment = useCallback(
    (slip: PaymentSlip, settings: Settings) => printDoc(buildPaymentReceipt(slip, settings, shop.receiptLabels), settings),
    [printDoc, shop],
  );

  const printCard = useCallback(
    (customer: CardCustomer, settings: Settings, heightMm?: number) => printDoc(buildCustomerCard(customer, settings, heightMm), settings),
    [printDoc],
  );

  /** The payment slip as a picture in the cache: it is one short slip, so no PDF is needed. */
  const writeSlipPicture = useCallback(async (slip: PaymentSlip, settings: Settings): Promise<string> => {
    const picture = await raster.current?.imageOf(buildPaymentReceipt(slip, settings, shop.receiptLabels));
    if (!picture) throw new PrinterError('The receipt renderer is not ready yet. Try once more.');
    const file = FileSystem.cacheDirectory + paymentSlipName(slip);
    await FileSystem.writeAsStringAsync(file, picture.image.replace(/^data:image\/png;base64,/, ''), {
      encoding: FileSystem.EncodingType.Base64,
    });
    return file;
  }, [shop]);

  /**
   * The bill as an A4 PDF in the cache, ready to share: billPdfPages drawn in the receipt
   * WebView, a picture per page. Replaces the slip picture, which a forty-line bill turned into
   * a strip too thin to read.
   */
  const printLabels = useCallback(async (labels: BarcodeLabel[], copies: number, heightMm?: number) => {
    if (!printer) throw new PrinterError(shop.t('set.printerNone'));
    if (busy) throw new PrinterError(shop.t('bill.printing'));
    setBusy(true);
    try {
      const speed = printSpeedOf(shop.settings);
      // Each sticker is one picture of the label's exact height (build 107), sent once per copy.
      const n = Math.max(1, Math.min(200, Math.floor(copies)));
      const parts: Uint8Array[] = [];
      for (const label of labels) {
        const dots = await raster.current?.rasterize(buildBarcodeLabel(label, shop.settings, heightMm));
        if (!dots) throw new PrinterError('The receipt renderer is not ready yet. Try once more.');
        const one = rasterToEscPos(dots, speed, true);
        for (let k = 0; k < n; k++) parts.push(one);
      }
      const all = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
      let at = 0;
      for (const p of parts) { all.set(p, at); at += p.length; }
      await sent(() => printBytes(printer.address, all, speed));
    } finally {
      setBusy(false);
    }
  }, [busy, printer, shop]);

  const writePdf = useCallback(async (bill: Bill, settings: Settings): Promise<string> => {
    const handle = raster.current;
    if (!handle) throw new PrinterError('The receipt renderer is not ready yet. Try once more.');
    const drawn = await handle.pdfPages(billPdfPages(bill, settings, shop.receiptLabels));
    const pdf = pdfFromJpegs(drawn.map((p) => ({ jpeg: base64ToBytes(p.jpeg), width: p.w, height: p.h })));
    const file = FileSystem.cacheDirectory + billPdfName(bill);
    await FileSystem.writeAsStringAsync(file, bytesToBase64(pdf), { encoding: FileSystem.EncodingType.Base64 });
    return file;
  }, [shop]);

  /**
   * The slip as a picture (kept for WhatsApp on builds before 90).
   *
   * The same document the printer gets, through the same renderer, so what lands in a chat is
   * what came out of the machine -- handwriting included, which is the whole reason this is an
   * image and not a typed summary. Drawn larger than the print head's 384 dots so it is legible
   * on a screen.
   *
   * Written to the cache rather than anywhere permanent: the share sheet needs a file to hand
   * over, and the phone can reclaim it whenever it likes once the sheet has closed.
   */
  const shareBill = useCallback(
    async (bill: Bill, settings: Settings) => {
      if (busy) throw new PrinterError(shop.t('bill.printing'));
      setBusy(true);
      try {
        if (!(await Sharing.isAvailableAsync())) {
          throw new PrinterError(shop.t('hist.cannotShare'));
        }
        const file = await writePdf(bill, settings);
        await Sharing.shareAsync(file, {
          mimeType: 'application/pdf',
          dialogTitle: (bill.kind === 'quotation' ? shop.t('hist.quoteNo', { no: bill.no }) : shop.t('hist.billNo', { no: bill.no })),
          UTI: 'com.adobe.pdf',
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, shop, writePdf],
  );

  const whatsappBill = useCallback(
    async (bill: Bill, settings: Settings) => {
      if (busy) throw new PrinterError(shop.t('bill.printing'));
      // The customer's WhatsApp number lives on their record, not on the bill's frozen copy.
      let number = bill.customer ? whatsappNumber(bill.customer) : '';
      if (bill.customer) {
        try {
          const detail = await api.getCustomer(bill.customer.id);
          number = whatsappNumber(detail.customer) || number;
        } catch { /* the bill's own copy of the phone will do */ }
      }
      setBusy(true);
      let file = '';
      try {
        const name = shopNameOnPaper(settings);
        const text = (name ? name + ' · ' : '')
          + (bill.kind === 'quotation' ? shop.t('hist.quoteNo', { no: bill.no }) : shop.t('hist.billNo', { no: bill.no })) + ' · ' + money(bill.total);
        // The PDF where this build can hand WhatsApp one; the slip's picture where it cannot.
        const pdf = whatsAppTakesPdf();
        if (pdf) {
          file = await writePdf(bill, settings);
        } else {
          const doc = buildReceipt(bill, settings, shop.receiptLabels);
          const picture = await raster.current?.imageOf(doc);
          if (!picture) throw new PrinterError('The receipt renderer is not ready yet. Try once more.');
          file = FileSystem.cacheDirectory + (bill.kind === 'quotation' ? 'quotation-' : 'bill-') + bill.no + '.png';
          await FileSystem.writeAsStringAsync(file, picture.image.replace(/^data:image\/png;base64,/, ''), {
            encoding: FileSystem.EncodingType.Base64,
          });
        }
        try {
          if (pdf) await shareFileToWhatsApp(number, file, text, 'application/pdf');
          else await shareToWhatsApp(number, file, text);
          return;
        } catch {
          // No WhatsApp, or a build without the module: the ordinary share sheet below.
        }
        if (!(await Sharing.isAvailableAsync())) throw new PrinterError(shop.t('wa.failed'));
        await Sharing.shareAsync(file, {
          mimeType: pdf ? 'application/pdf' : 'image/png',
          dialogTitle: number ? shop.t('wa.send') : shop.t('wa.noNumber'),
          UTI: pdf ? 'com.adobe.pdf' : 'public.png',
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, shop, writePdf],
  );

  const sharePayment = useCallback(
    async (slip: PaymentSlip, settings: Settings) => {
      if (busy) throw new PrinterError(shop.t('bill.printing'));
      setBusy(true);
      try {
        if (!(await Sharing.isAvailableAsync())) throw new PrinterError(shop.t('hist.cannotShare'));
        const file = await writeSlipPicture(slip, settings);
        await Sharing.shareAsync(file, { mimeType: 'image/png', dialogTitle: shop.t('pay.slip'), UTI: 'public.png' });
      } finally {
        setBusy(false);
      }
    },
    [busy, shop, writeSlipPicture],
  );

  /** The customer's card as a picture, through the share sheet (WhatsApp, Bluetooth, Files...). */
  const shareCard = useCallback(
    async (customer: CardCustomer, settings: Settings, heightMm?: number) => {
      if (busy) throw new PrinterError(shop.t('bill.printing'));
      setBusy(true);
      try {
        if (!(await Sharing.isAvailableAsync())) throw new PrinterError(shop.t('hist.cannotShare'));
        const picture = await raster.current?.imageOf(buildCustomerCard(customer, settings, heightMm));
        if (!picture) throw new PrinterError('The receipt renderer is not ready yet. Try once more.');
        const file = FileSystem.cacheDirectory + customerCardName(customer);
        await FileSystem.writeAsStringAsync(file, picture.image.replace(/^data:image\/png;base64,/, ''), {
          encoding: FileSystem.EncodingType.Base64,
        });
        await Sharing.shareAsync(file, { mimeType: 'image/png', dialogTitle: shop.t('cs.qr'), UTI: 'public.png' });
      } finally {
        setBusy(false);
      }
    },
    [busy, shop],
  );

  const whatsappPayment = useCallback(
    async (slip: PaymentSlip, settings: Settings, number: string) => {
      if (busy) throw new PrinterError(shop.t('bill.printing'));
      setBusy(true);
      try {
        const file = await writeSlipPicture(slip, settings);
        const name = shopNameOnPaper(settings);
        const text = (name ? name + ' · ' : '') + shop.t('pay.slip') + ' · '
          + money(slip.amount);
        try {
          await shareToWhatsApp(number, file, text);
          return;
        } catch {
          // No WhatsApp, or a build without the module: the ordinary share sheet below.
        }
        if (!(await Sharing.isAvailableAsync())) throw new PrinterError(shop.t('wa.failed'));
        await Sharing.shareAsync(file, {
          mimeType: 'image/png',
          dialogTitle: number ? shop.t('wa.send') : shop.t('wa.noNumber'),
          UTI: 'public.png',
        });
      } finally {
        setBusy(false);
      }
    },
    [busy, shop, writeSlipPicture],
  );

  const value = useMemo<PrintApi>(
    () => ({
      available: isPrintingAvailable(),
      busy,
      printer,
      choosePrinter,
      listPrinters: listPairedPrinters,
      printBill,
      shareBill,
      whatsappBill,
      printPayment,
      sharePayment,
      whatsappPayment,
      printCard,
      shareCard,
      printerState,
      connectNow,
      printLabels,
      letGo,
      setLetGo,
      warmUp,
    }),
    [busy, printer, choosePrinter, printBill, shareBill, whatsappBill, printPayment, sharePayment, whatsappPayment, printCard, shareCard,
      printerState, connectNow, printLabels, letGo, setLetGo, warmUp],
  );

  return (
    <Ctx.Provider value={value}>
      {children}
      <RasterBridge ref={raster} />
    </Ctx.Provider>
  );
}

/** As ShopGate: a tab that is not showing keeps the printer as it last saw it. */
export function PrintGate({ active, children }: { active: boolean; children: ReactNode }) {
  const live = useContext(Ctx);
  const held = useRef(live);
  if (active) held.current = live;
  return <Ctx.Provider value={held.current}>{children}</Ctx.Provider>;
}

export function usePrint(): PrintApi {
  const api = useContext(Ctx);
  if (!api) throw new Error('usePrint must be used inside PrintProvider');
  return api;
}
