import qrcode from 'qrcode-generator';

/*
 * A QR code for each customer (build 105). It holds "SSBC-" and their id, nothing else: scanned on
 * the Bill screen -- by the tablet's camera, or a scanner that reads QR -- it puts that customer on
 * the bill. Letters, digits and dashes only, so a keyboard-type scanner types it as a scan.
 */
const PREFIX = 'SSBC-';

export function customerQrText(customerId: string): string {
  return PREFIX + customerId;
}

/** The customer id in a scanned code, or null for anything else (an item's barcode). */
export function customerIdFromScan(code: string): string | null {
  const s = String(code ?? '').trim();
  if (s.length <= PREFIX.length || s.slice(0, PREFIX.length).toUpperCase() !== PREFIX) return null;
  const id = s.slice(PREFIX.length);
  return /^[0-9A-Za-z-]{1,80}$/.test(id) ? id : null;
}

/**
 * The code's modules, one string per row, '1' dark and '0' light: plain data, so a receipt row can
 * carry it to every renderer (and through the WebView rasteriser as JSON). Error correction M, so a
 * smudged or creased printout still reads.
 */
export function qrBits(text: string): string[] {
  const qr = qrcode(0, 'M');
  qr.addData(text, 'Byte');
  qr.make();
  const n = qr.getModuleCount();
  const rows: string[] = [];
  for (let r = 0; r < n; r += 1) {
    let row = '';
    for (let c = 0; c < n; c += 1) row += qr.isDark(r, c) ? '1' : '0';
    rows.push(row);
  }
  return rows;
}

/** Light modules kept round the code on paper, so a reader finds its edge. */
export const QR_QUIET = 3;

/** How many dots a module is on a slip `width` dots wide: about half the roll across. */
export function qrDot(width: number, modules: number): number {
  return Math.max(3, Math.min(10, Math.floor((width * 0.55) / (modules + 2 * QR_QUIET))));
}
