import { receiptLayout } from './doc';
import { howSaid } from './pay';
import { printedUnit } from './stock';
import type { Ink } from './types';
/**
 * One canonical form for a phone number, used by the browser and the server alike.
 *
 * A shop enters the same regular as "9886012345" one week and "+91 98860 12345" the next. Keeping
 * only the digits is not enough: those two differ by the country code, so they became two
 * customers with the khata split between them. Folding the Indian country code and the old trunk
 * zero away makes them one person.
 *
 * The trade-off is deliberate: a 12-digit foreign number that happens to start 91 would be folded
 * too. For a kirana shop in Karnataka that is the right way round.
 */
export function normalisePhone(raw: string): string {
  let digits = String(raw ?? '').replace(/\D/g, '');
  // "00" is the international prefix, and only when something follows it that looks like a
  // country code. Stripping it unconditionally turned ten zeros into eight and called the result
  // a phone number.
  if (digits.startsWith('00') && digits.length >= 12) digits = digits.slice(2); // 0091 98860 12345
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1); // 0 98860 12345
  return digits;
}

/**
 * Every number a customer has, primary first, normalised and without repeats.
 *
 * Customers saved before the list existed carry only `phone`; this reads them as a list of one,
 * so nothing has to be migrated.
 */
export function customerPhones(c: { phone?: string; phones?: string[] }): string[] {
  const out: string[] = [];
  for (const raw of [...(c.phones ?? []), c.phone ?? '']) {
    const d = normalisePhone(raw);
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

/**
 * The number WhatsApp knows a customer by, with the country code: their WhatsApp number if one
 * is saved, else their first phone. A ten-digit Indian number gets 91 in front. Empty when there
 * is none.
 */
export function whatsappNumber(c: { phone?: string; phones?: string[]; whatsapp?: string }): string {
  const d = normalisePhone(c.whatsapp || customerPhones(c)[0] || '');
  if (!d) return '';
  return d.length === 10 ? '91' + d : d;
}

/**
 * A payment slip as plain text, for a wa.me link from the website (the tablet sends the picture).
 * The same lines as the paper: heading and time, who, what came in, what is left, the remarks.
 */
export function paymentAsText(
  slip: {
    amount: number; digital?: number; at: string; note?: string;
    customer?: { name: string; nameKn?: string } | null;
    balance?: number | null;
    before?: number | null;
  },
  shopName: string,
  labels: { payTitle: string; received: string; balance: string; oldBalance: string; advance: string; note: string; cash: string; digital: string },
): string {
  const rupees = (n: number) => '₹' + (Math.round(n * 100) / 100).toLocaleString('en-IN');
  // No shop name to show (its box is empty): the message starts with the slip itself.
  const out = [...(shopName ? [shopName] : []), labels.payTitle + ' · ' + new Date(slip.at).toLocaleString('en-IN'), ''];
  const name = slip.customer ? (slip.customer.name || slip.customer.nameKn || '').trim() : '';
  if (name) out.push(name);
  const known = slip.balance != null && Number.isFinite(slip.balance);
  if (known) {
    const before = slip.before != null && Number.isFinite(slip.before) ? slip.before : (slip.balance as number) + slip.amount;
    out.push((before < 0 ? labels.advance : labels.oldBalance) + ': ' + rupees(Math.abs(before)));
  }
  out.push(labels.received + ': ' + rupees(slip.amount) + howText(slip.amount, slip.digital, labels, rupees));
  if (known) {
    const after = slip.balance as number;
    out.push((after < 0 ? labels.advance : labels.balance) + ': ' + rupees(Math.abs(after)));
  }
  const note = (slip.note ?? '').trim();
  if (note) out.push(labels.note + ': ' + note);
  return out.join('\n');
}

/** " (Cash)", " (Digital)" or " (Cash ₹200 + Digital ₹300)" after an amount; '' when nobody said. */
function howText(taken: number, digital: number | undefined, labels: { cash: string; digital: string }, rupees: (n: number) => string): string {
  const how = howSaid(taken, digital, labels, rupees);
  return how ? ' (' + how + ')' : '';
}

/**
 * A bill as plain text, for a wa.me link from the website (the tablet sends the picture).
 * Handwritten lines have no typed name and read as a dash.
 */
export function billAsText(
  bill: {
    no: number; at: string; total: number; paid: number; digital?: number; balance: number; showBalance: boolean; balanceOut?: boolean; hideNames?: boolean;
    /** The shop's "show item rate under each item". Off (or missing): no "x rate", only the amount. */
    showRate?: boolean;
    /** The shop's receipt style; compact (per receiptLayout) sends "1)110, 2)170 · Total 280" on one line. */
    receiptStyle?: 'normal' | 'compact';
    /** The old name of receiptStyle ('list' = normal), still accepted. */
    hiddenReceipt?: 'list' | 'compact';
    lines: { nameEn: string; nameKn: string; qty: number; rate: number; unit?: string; hidden?: boolean; ink?: Ink; moreInk?: Ink[] }[];
  },
  shopName: string,
  labels: { bill: string; total: string; paid: string; balance: string; cash: string; digital: string; billLeft?: string },
): string {
  const rupees = (n: number) => '₹' + (Math.round(n * 100) / 100).toLocaleString('en-IN');
  // What was paid and what is left: of all they owe, or of this bill alone when the old balance was left out of it.
  const paidLines = (): string[] => {
    if (!bill.showBalance && !bill.balanceOut) return [];
    const paid = labels.paid + ': ' + rupees(bill.paid) + howText(bill.paid, bill.digital, labels, rupees);
    if (bill.showBalance) return [paid, labels.balance + ': ' + rupees(bill.balance)];
    const own = Math.round((bill.total - bill.paid) * 100) / 100;
    return own > 0 ? [paid, (labels.billLeft ?? labels.balance) + ': ' + rupees(own)] : [paid];
  };
  const out = [...(shopName ? [shopName] : []), labels.bill + bill.no + ' · ' + new Date(bill.at).toLocaleString('en-IN'), ''];
  const layout = receiptLayout(bill, bill);
  if (layout === 'compact') {
    const plain = (n: number) => String(Math.round(n * 100) / 100);
    const runs = bill.lines.filter((x) => x.hidden !== true).map((l, i) => (i + 1) + ')' + plain(l.qty * l.rate));
    out.push(runs.join(', ') + ' · ' + labels.total + ' ' + plain(bill.total));
    out.push(...paidLines());
    return out.join('\n');
  }
  // Hidden lines stay off the text as they stay off the paper; the total still counts them.
  bill.lines.filter((x) => x.hidden !== true).forEach((l, i) => {
    // Descriptions hidden: the line's number and price only -- no name, quantity or rate.
    if (layout === 'normal-hidden') { out.push((i + 1) + '. ' + rupees(l.qty * l.rate)); return; }
    const name = (l.nameKn || l.nameEn || '—').trim();
    if (bill.showRate !== true) {
      // As on the paper: the quantity and unit only where the slip prints them, before the name.
      const unit = printedUnit(l);
      out.push((unit ? l.qty + ' ' + unit + ' ' : '') + name + ' = ' + rupees(l.qty * l.rate));
      return;
    }
    out.push(name + ' ' + l.qty + (printedUnit(l) ? ' ' + printedUnit(l) : '') + ' × ' + rupees(l.rate) + ' = ' + rupees(l.qty * l.rate));
  });
  out.push('', labels.total + ': ' + rupees(bill.total));
  out.push(...paidLines());
  return out.join('\n');
}
