import { promises as fsp } from 'node:fs';
import path from 'node:path';
import express, { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { ERASE_WORD, RESTORE_WORD, INK_LIMITS, type LiveDraft, balanceStep, keepsBalanceDate, checkGstin, setBalanceAt, customerPhones, inkPointCount, lineHasInk, roundedRate, notSeenFor, type BillLine, type Customer, type Quotation } from '@shridhar/shared';
import { issueToken, phoneOf, pinMatches, requireAdmin, requireAuth, roleOf, secretMatches } from './auth';
import { SAFETY_NAME, buildBackup, readBackup, safetyDir, sameShop, shopNamed, writeSafetyBackup } from './backup';
import { env } from './env';
import { HttpError, handler } from './http';
import { checkSignInBrake, noteSignInFailure } from './rateLimit';
import { getRepo } from './store';
import {
  STOCK_BIG_TIMEOUT_MS, bigAsk, stockAuth, stockBarcode, stockDraft, stockErrorOf, stockItems, stockItemsById, stockLinkOn, stockQuote, stockSession, stockShopAuth,
} from './stockLink';
import { ensureRoundTo } from './roundTo';
import { dropLiveDraft, listLiveDrafts, putLiveDraft, takeLiveDraft } from './liveDrafts';
import { DuplicateClientId, cleanAliases } from './store/types';


/** Handwriting arrives as pen paths. Capped so one bill cannot carry a megabyte of scribble. */
const inkBody = z
  .object({
    w: z.coerce.number().finite().positive().max(10_000),
    h: z.coerce.number().finite().positive().max(10_000),
    strokes: z
      .array(z.array(z.coerce.number().finite()).max(INK_LIMITS.maxPointsPerStroke * 2))
      .max(INK_LIMITS.maxStrokes),
  })
  .refine((ink) => ink.strokes.every((s) => s.length % 2 === 0), {
    message: 'each stroke must hold an even number of coordinates',
  })
  .refine((ink) => inkPointCount(ink) <= INK_LIMITS.maxTotalPoints, {
    message: 'too much handwriting on one line',
  });

const lineBody = z.object({
  itemId: z.string().trim().min(1).max(80),
  // All three descriptions are optional: a line can be a catalogue item, handwriting, or a bare
  // price with no description at all -- the shop bills all three ways.
  nameKn: z.string().trim().max(120).default(''),
  nameEn: z.string().trim().max(120).default(''),
  ink: inkBody.optional(),
  qty: z.coerce.number().finite().positive().max(100_000),
  rate: z.coerce.number().finite().nonnegative().max(1_000_000),
  /** Handed over, as against merely listed. Reaches the saved bill so a reprint shows it. */
  given: z.boolean().default(false),
  // A two-line item. Only 1 or 2; anything else is a client bug, not a third size.
  inkRows: z.union([z.literal(1), z.literal(2)]).optional(),
  // Lines of writing continued on strips added under the first. Two at most.
  moreInk: z.array(inkBody).max(2).optional(),
  // Which way the line was last written, when it is both written and typed.
  lastMode: z.enum(['ink', 'text']).optional(),
  // Picked from the stock app's suggestions: the unit prints beside the quantity, and the id
  // lets stock match the line exactly. Short and bounded, like every other field here.
  unit: z.string().trim().max(24).optional(),
  stockItemId: z.string().trim().max(80).optional(),
  // The picked item's stock category, which keeps the bill's lines grouped. Kept only beside a
  // stockItemId (savedLines); absent on every older bill.
  category: z.string().trim().max(80).optional(),
  // Left off the paper and the WhatsApp text; still counted.
  hidden: z.boolean().optional(),
});

/**
 * The bill being written, as the worker screen in the stock app sees it.
 *
 * Validated here although billing only passes it on: this is still billing's API, and an
 * unbounded body would be a way to fill stock's memory through billing's door. Handwriting travels
 * (the device keeps a draft near 40 KB); each line is held to the same ink limits as a saved bill,
 * and the whole body to express's 256 KB. `ink: true` is what older apps send, and still accepted.
 */
const draftBody = z.object({
  draftId: z.string().trim().min(1).max(80),
  // Cut to length rather than refused: a long typed name must never stop the draft reaching
  // the worker screen, and a shortened name on a rack screen loses nothing that matters.
  customerName: z.string().max(10_000).transform((v) => v.trim().slice(0, 80)).optional(),
  closed: z.boolean().optional(),
  lines: z.array(z.object({
    key: z.string().trim().min(1).max(80),
    nameEn: z.string().max(10_000).default('').transform((v) => v.trim().slice(0, 120)),
    nameKn: z.string().max(10_000).default('').transform((v) => v.trim().slice(0, 120)),
    qty: z.coerce.number().finite().nonnegative().max(100_000),
    unit: z.string().trim().max(24).optional(),
    rate: z.coerce.number().finite().nonnegative().max(1_000_000),
    stockItemId: z.string().trim().max(80).optional(),
    given: z.boolean().default(false),
    givenAt: z.coerce.number().finite().nonnegative().optional(),
    ink: z.union([z.boolean(), inkBody]).default(false),
    moreInk: z.array(inkBody).max(2).optional(),
  })).max(200),
});

const settingsBody = z.object({
  // Empty (build 120): no shop name on the paper.
  shopName: z.string().trim().max(80).optional(),
  footer: z.string().trim().max(120).optional(),
  paper: z.enum(['58mm', '80mm']).optional(),
  printSpeed: z.enum(['fast', 'normal', 'safe']).optional(),
  language: z.enum(['en', 'kn']).optional(),
  // Accepted as typed and normalised by checkGstin on the way in: a number the shop insists on
  // is the shop's business, and a settings screen that refuses to save is not a validator.
  gstin: z.string().trim().max(24).optional(),
  shopNameKn: z.string().trim().max(80).optional(),
  shopAddress: z.string().trim().max(200).optional(),
  shopAddressKn: z.string().trim().max(200).optional(),
  // Digits, spaces, + and - and commas: "98860 12345, 08394-226655".
  shopPhone: z.string().trim().max(40).regex(/^[0-9+\-\s,/()]*$/, 'Only digits, spaces, + - and commas in the phone number').optional(),
  footerKn: z.string().trim().max(120).optional(),
  showRate: z.boolean().optional(),
  receiptStyle: z.enum(['normal', 'compact']).optional(),
  receiptKannada: z.boolean().optional(),
  // The old name, from an app that predates receiptStyle: accepted and moved across below.
  hiddenReceipt: z.enum(['list', 'compact']).optional(),
  showGstin: z.boolean().optional(),
  inactiveAfterDays: z.coerce.number().int().min(1).max(3650).optional(),
  // "Haven't come back" notices dismissed, customer id -> when (build 71). Whole map each time.
  dismissedInactive: z.record(z.string().min(1).max(80), z.string().max(40)).refine((m) => Object.keys(m).length <= 5000).optional(),
  // Each bill's total lands on this many rupees: 0 (none), 1, 5 or 10.
  roundTo: z.coerce.number().refine((v) => v === 0 || v === 1 || v === 5 || v === 10, {
    message: 'Round to 0, 1, 5 or 10',
  }).optional(),
});

const customerBody = z.object({
  id: z.string().trim().min(1).max(80).optional(),
  name: z.string().trim().max(80).default(''),
  nameKn: z.string().trim().max(80).default(''),
  phone: z.string().trim().max(24).default(''),
  // More numbers, the first being `phone`. Optional, so an older app that sends only `phone`
  // saves exactly as before.
  phones: z.array(z.string().trim().max(24)).max(8).optional(),
  whatsapp: z.string().trim().max(24).optional(),
  address: z.string().trim().max(400).default(''),
  notes: z.string().trim().max(1000).default(''),
  // Other names and town. Optional, no default: an older app that sends neither keeps them.
  aliases: z.array(z.string().max(80)).max(20).optional(),
  town: z.string().trim().max(60).optional(),
  // What the shop calls them (build 115). Optional: an older app leaves it as it is.
  preferredName: z.string().trim().max(60).optional(),
});

/**
 * The same fields, but nothing defaulted.
 *
 * An edit must not be able to erase a field it never mentioned. With `.default('')` an older app
 * -- or one with a bug, which is how this was found -- that sends only a name and a phone has the
 * schema hand the route an empty `nameKn`, and the customer's Kannada name is written away. Left
 * `undefined`, the route can tell "not mentioned" from "cleared on purpose" and keep what is
 * stored.
 */
const customerPatch = z.object({
  name: z.string().trim().max(80).optional(),
  nameKn: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(24).optional(),
  phones: z.array(z.string().trim().max(24)).max(8).optional(),
  whatsapp: z.string().trim().max(24).optional(),
  address: z.string().trim().max(400).optional(),
  notes: z.string().trim().max(1000).optional(),
  aliases: z.array(z.string().max(80)).max(20).optional(),
  town: z.string().trim().max(60).optional(),
  preferredName: z.string().trim().max(60).optional(),
});

/** Money received with no bill. */
const paymentBody = z.object({
  amount: z.coerce.number().finite().positive().max(10_000_000),
  // How much of it was digital (build 121); an older app does not say.
  digital: z.coerce.number().finite().nonnegative().max(10_000_000).optional(),
  // When it was received; now when absent. Anything parseable, stored as ISO.
  at: z.string().trim().max(40).optional()
    .refine((v) => v == null || v === '' || Number.isFinite(Date.parse(v)), { message: 'not a date' }),
  note: z.string().trim().max(200).optional(),
});

/** Phones listed with `phone` first: what the store takes. */
function phoneList(phone: string, phones: string[] | undefined): string[] {
  return customerPhones({ phones: [phone, ...(phones ?? [])] });
}

/** Readable ids, so the data stays legible if anyone ever looks at the collection directly. */

export const api = Router();

api.get('/health', handler(async (_req, res) => {
  res.json({ ok: true, storage: getRepo().kind });
}));

api.post('/auth/login', handler(async (req, res) => {
  checkSignInBrake(req);
  const { pin } = z.object({ pin: z.string().min(1).max(64) }).parse(req.body);
  if (!pinMatches(pin)) {
    noteSignInFailure(req);
    throw new HttpError(401, 'That PIN is not right');
  }
  // The Stock tab opens as the shop's admin too. Stock down or slow never fails the login.
  const stockToken = await stockShopAuth();
  res.json({ token: issueToken(), ...(stockToken ? { stockToken } : {}) });
}));

/**
 * A person signing in with their own phone and PIN, checked against the stock app's accounts.
 *
 * Every person gets a stock session, so the Stock side of the tablet opens already signed in.
 * Only an admin also gets a billing token: a shop worker or the godown sees stock's screens and
 * nothing of billing. When stock cannot be asked, the answer says to use the shop PIN, which
 * still works exactly as before.
 */
api.post('/auth/person', handler(async (req, res) => {
  checkSignInBrake(req);
  const { phone, pin } = z.object({
    phone: z.string().trim().min(1).max(24),
    pin: z.string().min(1).max(64),
  }).parse(req.body);
  const said = await stockAuth(phone, pin);
  if (said.kind === 'off' || said.kind === 'down') {
    res.status(503).json({
      off: true,
      error: said.kind === 'off'
        ? 'Personal sign-in is not set up on this server. Use "Sign in with shop PIN".'
        : 'The stock server cannot be reached just now. Use "Sign in with shop PIN".',
    });
    return;
  }
  if (said.kind === 'denied') {
    if (said.status === 401) {
      noteSignInFailure(req);
      throw new HttpError(401, 'That phone number or PIN is not right');
    }
    if (said.status === 429) throw new HttpError(429, said.error || 'Too many wrong tries. Wait a few minutes.');
    throw new HttpError(403, said.error || 'This account can no longer sign in');
  }
  res.json({
    role: said.role,
    name: said.name,
    stockToken: said.token,
    ...(said.role === 'admin' ? { token: issueToken('admin', phone) } : {}),
  });
}));

/**
 * A shop worker or the godown has no billing token, only stock's session. When that runs out the
 * Stock tab asks here with the session it held; stock renews it unless the person's PIN was reset
 * or they were switched off since (then 401, and the app asks them to sign in again).
 */
api.post('/stock/renew', handler(async (req, res) => {
  const { stockToken } = z.object({ stockToken: z.string().min(1).max(4000) }).parse(req.body ?? {});
  const said = await stockSession({ token: stockToken });
  if (said.kind === 'ok') {
    res.json({ stockToken: said.token, role: said.role, name: said.name });
    return;
  }
  if (said.kind === 'denied') throw new HttpError(401, 'Stock does not know this sign-in any more. Sign in again.');
  throw new HttpError(503, 'The stock server cannot give a session just now');
}));

api.use(requireAuth);

/*
 * The book's stamp: changes whenever anything in it is written, so other devices can ask "has
 * anything changed?" every few seconds for a few bytes, and reload only when it has. Kept in
 * memory: a restart gives a new stamp, which costs every device one extra reload, nothing more.
 * `wipe` changes only on an erase or a restore, when other devices must drop what they hold.
 */
const BOOT = Date.now().toString(36);
let bookWrites = 0;
let bookWipes = 0;
api.use((req, res, next) => {
  // Bill drafts shown to stock or to the other devices, sign-ins and sessions are not the book.
  // `live` since build 121: a device tells its open bill every few seconds while it is written, and
  // each of those made every device, that one too, load the whole book again.
  if (req.method !== 'GET' && !/^\/(auth|stock|live)\//.test(req.path)) {
    res.on('finish', () => {
      if (res.statusCode >= 400) return;
      bookWrites++;
      if (req.path === '/reset' || req.path === '/restore') bookWipes++;
    });
  }
  next();
});
api.get('/stamp', (_req, res) => {
  res.set('cache-control', 'no-store');
  res.json({ v: BOOT + '.' + bookWrites, wipe: BOOT + '.' + bookWipes });
});

/**
 * A fresh stock session for a shop-PIN sign-in, asked quietly on app start when none is saved or
 * it is near its end. 503 when stock cannot give one; the app just tries again next start.
 */
api.post('/stock/session', handler(async (req, res) => {
  /*
   * One sign-in for the app: the Stock tab asks here whenever its session is missing or over, so
   * stock's own sign-in never shows. The shop PIN gets the shop's admin, as at sign-in. An admin who
   * signed in by phone gets their own session back: from the one the device held, else by the phone
   * their billing token carries.
   */
  const { stockToken } = z.object({ stockToken: z.string().max(4000).optional() }).parse(req.body ?? {});
  const role = roleOf(res);
  let token: string | null = null;
  if (role === 'admin') {
    let said = stockToken ? await stockSession({ token: stockToken }) : null;
    const phone = phoneOf(res);
    if ((!said || said.kind === 'denied') && phone) said = await stockSession({ phone });
    if (said?.kind === 'ok') token = said.token;
    else if (said?.kind === 'denied') throw new HttpError(401, 'Stock does not know this sign-in any more. Sign in again.');
  } else {
    token = await stockShopAuth();
  }
  if (!token) throw new HttpError(503, 'The stock server cannot give a session just now');
  res.json({ stockToken: token });
}));

/**
 * A fresh 30-day token for a session that still works (build 77). The tablet asks quietly in the
 * last week of its token, so one sign-in lasts until somebody presses Sign out.
 */
api.post('/auth/refresh', handler(async (_req, res) => {
  // The same role again: a refresh must never turn one kind of session into another.
  // And the same phone: an admin's refreshed token must still let erase and restore ask their PIN,
  // and still renew their stock session.
  res.json({ token: issueToken(roleOf(res) || 'shop', phoneOf(res) || undefined) });
}));

// ---------------------------------------------------------------------------- settings

api.get('/settings', handler(async (_req, res) => {
  res.json(await getRepo().getSettings());
}));

api.put('/settings', handler(async (req, res) => {
  const patch = settingsBody.parse(req.body);
  if (Object.keys(patch).length === 0) throw new HttpError(400, 'Nothing to change');
  // Normalised here rather than trusted from the browser, like every other figure: the number
  // prints on paper, so it should read the same whichever app typed it and however it was spaced.
  if (patch.gstin != null) patch.gstin = checkGstin(patch.gstin).value;
  // A speed picked now is the shop's choice: marked, so the one-time Safe -> Fast move
  // (migrateSettings) never overrides it.
  const marked: typeof patch & { printSpeedV?: number; shopNameWas?: string } = patch;
  if (patch.printSpeed != null) marked.printSpeedV = 2;
  // The name being emptied is kept aside: with no GST number it is how a backup is known as this shop's.
  if (patch.shopName === '') {
    const had = (await getRepo().getSettings()).shopName;
    if (had) marked.shopNameWas = had;
  }
  if (patch.hiddenReceipt != null) {
    if (patch.receiptStyle == null) patch.receiptStyle = patch.hiddenReceipt === 'compact' ? 'compact' : 'normal';
    delete patch.hiddenReceipt;
  }
  res.json(await getRepo().updateSettings(patch));
}));

// ---------------------------------------------------------------------------- customers

/**
 * Each customer with `oldBalance` (build 110): their old balances added up, 0 when none, from every
 * payment of theirs in one pass, so the list shows the same total transaction as the profile.
 */
async function withOldBalances(customers: Customer[], customerId?: string): Promise<Customer[]> {
  if (customers.length === 0) return customers;
  const [old, paid] = await Promise.all([getRepo().oldBalances(customerId), getRepo().lastPaidAt(customerId)]);
  // Build 115: a payment or a balance update is a visit, also those taken before lastVisit followed them.
  return customers.map((c) => {
    const p = paid[c.id];
    return { ...c, oldBalance: old[c.id] ?? 0, ...(p && (!c.lastVisit || p > c.lastVisit) ? { lastVisit: p } : {}) };
  });
}

api.get('/customers', handler(async (_req, res) => {
  res.json(await withOldBalances(await getRepo().listCustomers()));
}));

/** Feeds the suggestions under the name and phone fields at the top of the bill. */
api.get('/customers/search', handler(async (req, res) => {
  const q = z.string().trim().max(80).default('').parse(req.query.q ?? '');
  const limit = z.coerce.number().int().min(1).max(20).default(8).parse(req.query.limit ?? 8);
  res.json(await withOldBalances(await getRepo().searchCustomers(q, limit)));
}));

api.get('/customers/inactive', handler(async (req, res) => {
  const settings = await getRepo().getSettings();
  const days = z.coerce.number().int().min(1).max(3650).default(settings.inactiveAfterDays)
    .parse(req.query.days ?? settings.inactiveAfterDays);
  // never=1: the "not come for N days" filter, which also lists customers with no bill at all,
  // longest gone first. Without it, the nudge list as before (billed customers only).
  if (req.query.never === '1') {
    res.json({ days, customers: notSeenFor(await getRepo().listCustomers(), days) });
    return;
  }
  res.json({ days, customers: await getRepo().inactiveCustomers(days) });
}));

api.get('/customers/:id', handler(async (req, res) => {
  const found = await getRepo().getCustomer(String(req.params.id));
  if (!found) throw new HttpError(404, 'No such customer');
  // With the old balance from all their payments (build 110), not only the hundred listed below.
  const [customer] = await withOldBalances([found], found.id) as [Customer];
  // Their bills come with them: this is the "customer total transaction" view.
  // Without the handwriting (build 118): a regular's hundred bills were megabytes of pen strokes,
  // fetched each time they were put on a bill. BillDialog asks for the one bill it opens in full.
  const bills = await getRepo().listBills(100, customer.id, { lite: true });
  /*
   * When their balance was last added to. Free here -- these bills are already sorted newest
   * first -- which is why it is answered by this one endpoint rather than put on the customer
   * record: a date on a field that four other endpoints could not fill honestly is a trap.
   * The bill screen asks for it when it attaches a customer who owes something, so the preview
   * shows the same date the paper will.
   */
  const payments = await getRepo().listPayments(100, customer.id);
  // Build 107: the day they were last in -- their newest bill or payment -- not the newest unpaid bill.
  // Build 122: but not a bill the old balance was left out of; it keeps the date it had.
  let balanceAt: string | null = null;
  // Nothing owed (or held): no old balance, so no date for one.
  if (customer.balance !== 0) {
    for (const x of [...bills.filter((b) => !keepsBalanceDate(b)), ...payments]) if (!x.cancelled && (balanceAt == null || x.at > balanceAt)) balanceAt = x.at;
    // Left out of every one of those: it is older than the hundred listed here.
    if (balanceAt == null) balanceAt = await getRepo().balanceSince(customer.id);
  }
  res.json({ customer, bills, payments, balanceAt });
}));

/* Money received with no bill: the khata settled, or part of it, in cash. */
api.post('/customers/:id/payments', handler(async (req, res) => {
  const id = z.string().trim().min(1).max(80).parse(req.params.id);
  const body = paymentBody.parse(req.body);
  const payment = await getRepo().createPayment(id, {
    amount: body.amount,
    ...(body.digital == null ? {} : { digital: body.digital }),
    ...(body.at ? { at: new Date(body.at).toISOString() } : {}),
    ...(body.note ? { note: body.note } : {}),
  });
  if (!payment) throw new HttpError(404, 'No such customer');
  const customer = await getRepo().getCustomer(id);
  res.status(201).json({ payment, customer });
}));

/*
 * What a customer owed before the shop used this book (build 101): added to their balance as a
 * payment of minus that much (Payment.kind 'oldBalance'), so it cancels like a payment does.
 */
api.post('/customers/:id/old-balance', handler(async (req, res) => {
  const id = z.string().trim().min(1).max(80).parse(req.params.id);
  const body = paymentBody.parse(req.body);
  const payment = await getRepo().createPayment(id, {
    amount: -body.amount,
    kind: 'oldBalance',
    ...(body.at ? { at: new Date(body.at).toISOString() } : {}),
    ...(body.note ? { note: body.note } : {}),
  });
  if (!payment) throw new HttpError(404, 'No such customer');
  const customer = await getRepo().getCustomer(id);
  res.status(201).json({ payment, customer });
}));

/*
 * "Update balance" (build 105): what they owe in all on a day. The difference from what the book
 * had on that day goes in as an old-balance entry (it went up) or a payment (it went down), so it
 * shows, prints and cancels like those. Worked out here from every bill and payment of theirs, not
 * from the screen's copy, which holds only the newest hundred and may be stale.
 */
const setBalanceBody = z.object({
  balance: z.coerce.number().finite().min(-10_000_000).max(10_000_000),
  at: z.string().trim().max(40).optional()
    .refine((v) => v == null || v === '' || Number.isFinite(Date.parse(v)), { message: 'not a date' }),
  note: z.string().trim().max(200).optional(),
});
api.post('/customers/:id/set-balance', handler(async (req, res) => {
  const id = z.string().trim().min(1).max(80).parse(req.params.id);
  const body = setBalanceBody.parse(req.body);
  const repo = getRepo();
  const customer = await repo.getCustomer(id);
  if (!customer) throw new HttpError(404, 'No such customer');
  const at = setBalanceAt(body.at ? new Date(body.at).toISOString() : new Date().toISOString());
  // From the balance now (build 108), so the total afterwards is exactly what was typed.
  const step = balanceStep(customer.balance, Math.round(body.balance * 100) / 100);
  if (step.change === 0) {
    res.json({ payment: null, customer, before: step.before });
    return;
  }
  const payment = await repo.createPayment(id, {
    // Up: a payment of minus that much, as an old balance is. Down: money they paid.
    amount: -step.change,
    ...(step.change > 0 ? { kind: 'oldBalance' as const } : {}),
    at,
    ...(body.note ? { note: body.note } : {}),
  });
  if (!payment) throw new HttpError(404, 'No such customer');
  res.status(201).json({ payment, customer: await repo.getCustomer(id), before: step.before });
}));

/* A Diwali gift given (build 106), or taken back with given: false. */
const giftBody = z.object({
  year: z.coerce.number().int().min(2020).max(2100),
  given: z.boolean(),
  note: z.string().trim().max(120).optional(),
});
api.post('/customers/:id/gift', handler(async (req, res) => {
  const id = z.string().trim().min(1).max(80).parse(req.params.id);
  const body = giftBody.parse(req.body);
  const customer = await getRepo().setCustomerGift(
    id, body.year, body.given ? { at: new Date().toISOString(), ...(body.note ? { note: body.note } : {}) } : null,
  );
  if (!customer) throw new HttpError(404, 'No such customer');
  res.json({ customer });
}));

api.post('/customers', handler(async (req, res) => {
  const body = customerBody.parse(req.body);
  if (!body.name && !body.nameKn && !body.phone) {
    throw new HttpError(400, 'Give the customer a name or a phone number');
  }
  res.status(201).json(await getRepo().upsertCustomer({
    ...body,
    aliases: cleanAliases(body.aliases),
    phones: phoneList(body.phone, body.phones),
    ...(body.whatsapp != null ? { whatsapp: body.whatsapp } : {}),
  }));
}));

/**
 * A town renamed on every customer in it (build 117, the shop's asking): a spelling fixed, or two
 * spellings of one place made one. Matched without regard to case or extra spaces; nothing else
 * about the customers changes.
 */
api.post('/customers/towns/rename', handler(async (req, res) => {
  const { from, to } = z.object({ from: z.string().trim().min(1).max(60), to: z.string().trim().min(1).max(60) }).parse(req.body);
  const tidy = (s: string) => s.replace(/\s+/g, ' ').trim();
  const key = tidy(from).toLowerCase();
  const repo = getRepo();
  const inTown = (await repo.listCustomers()).filter((c) => tidy(String(c.town ?? '')).toLowerCase() === key);
  for (const c of inTown) {
    await repo.upsertCustomer({
      id: c.id, name: c.name, nameKn: c.nameKn ?? '', phone: c.phone,
      ...(c.phones ? { phones: c.phones } : {}),
      whatsapp: c.whatsapp ?? '', address: c.address ?? '', notes: c.notes ?? '', aliases: c.aliases ?? [],
      town: tidy(to), preferredName: c.preferredName ?? '',
    });
  }
  res.json({ renamed: inTown.length });
}));

api.put('/customers/:id', handler(async (req, res) => {
  const id = z.string().trim().min(1).parse(req.params.id);
  const patch = customerPatch.parse(req.body);
  const existing = await getRepo().getCustomer(id);
  if (!existing) throw new HttpError(404, 'No such customer');

  // Whatever the request did not mention keeps the value it already had. An older app that
  // sends only `phone` changes the first number and keeps the rest.
  const had = customerPhones(existing);
  const phones = patch.phones != null
    ? phoneList(patch.phone ?? '', patch.phones)
    : patch.phone != null ? phoneList(patch.phone, had.slice(1)) : had;
  const body = {
    name: patch.name ?? existing.name,
    nameKn: patch.nameKn ?? existing.nameKn ?? '',
    phone: phones[0] ?? '',
    phones,
    whatsapp: patch.whatsapp ?? existing.whatsapp ?? '',
    address: patch.address ?? existing.address ?? '',
    notes: patch.notes ?? existing.notes ?? '',
    aliases: cleanAliases(patch.aliases) ?? existing.aliases ?? [],
    town: patch.town ?? existing.town ?? '',
    // Build 115: what the shop calls them; '' clears it, left out keeps it.
    preferredName: patch.preferredName ?? existing.preferredName ?? '',
  };
  if (!body.name && !body.nameKn && !body.phone) {
    throw new HttpError(400, 'Give the customer a name or a phone number');
  }
  res.json(await getRepo().upsertCustomer({ ...body, id }));
}));

/* Taken back out of the customer's figures. Kept, marked cancelled, like a bill. */
api.post('/payments/:id/cancel', handler(async (req, res) => {
  const id = z.string().trim().min(1).max(80).parse(req.params.id);
  const payment = await getRepo().cancelPayment(id);
  if (!payment) throw new HttpError(404, 'No such payment');
  res.json(payment);
}));

/** `?skip=`: the page after that many of the newest (build 118). Absent is the first page, as ever. */
const skipOf = (req: Request): number => z.coerce.number().int().min(0).max(1_000_000).default(0).parse(req.query.skip || 0);

api.get('/payments', handler(async (req, res) => {
  const limit = z.coerce.number().int().min(1).max(500).default(100).parse(req.query.limit ?? 100);
  const customerId = z.string().trim().min(1).max(80).optional().parse(req.query.customerId || undefined);
  const payments = await getRepo().listPayments(limit, customerId, { skip: skipOf(req) });
  // History names whose each one is (build 117); one customer's own list needs no names.
  if (customerId || !payments.length) return res.json(payments);
  const names = new Map((await getRepo().listCustomers()).map((c) => [c.id, c.name || c.nameKn || c.phone]));
  res.json(payments.map((p) => (names.get(p.customerId) ? { ...p, customerName: names.get(p.customerId) } : p)));
}));

api.delete('/customers/:id', handler(async (req, res) => {
  const removed = await getRepo().deleteCustomer(String(req.params.id));
  if (!removed) throw new HttpError(404, 'No such customer');
  res.status(204).end();
}));

// ---------------------------------------------------------------------------- bills

/*
 * Newest first. Two options, both off by default so an older app gets exactly what it always did:
 *  - `lite=1` leaves the handwriting out. Each bill and each written line says `hasInk: true`
 *    instead; `GET /bills/:no` has the strokes. The full list was 880 KB and eight seconds.
 *  - `skip=<n>` the page after the newest n (build 118).
 *  - `since=<no>` only bills numbered above it: the `limit` just after it, newest first. For the
 *    stock app catching up without reading the whole book every few seconds.
 */
api.get('/bills', handler(async (req, res) => {
  const limit = z.coerce.number().int().min(1).max(500).default(100).parse(req.query.limit ?? 100);
  const customerId = z.string().trim().min(1).max(80).optional().parse(req.query.customerId || undefined);
  const lite = req.query.lite === '1' || req.query.lite === 'true';
  const since = z.coerce.number().int().nonnegative().optional().parse(req.query.since || undefined);
  // Stock asks for bills edited since its last look, so an edit of an older bill reaches it too.
  const editedAfter = z.string().trim().max(40).optional().parse(req.query.editedAfter || undefined);
  res.json(await getRepo().listBills(limit, customerId, {
    lite, skip: skipOf(req), ...(since != null ? { since } : {}), ...(editedAfter ? { editedAfter } : {}),
  }));
}));

/*
 * The rate an item last sold at, for a typed line to start from: this customer's last bill with
 * it, else anyone's. 404-free -- no history is `{ rate: null }`, and the line keeps its own rate.
 */
api.get('/items/last-price', handler(async (req, res) => {
  const name = z.string().trim().max(120).default('').parse(req.query.name ?? '');
  const stockItemId = z.string().trim().max(80).optional().parse(req.query.stockId || undefined);
  const customerId = z.string().trim().max(80).optional().parse(req.query.customer || undefined);
  if (!name && !stockItemId) throw new HttpError(400, 'A name or a stock id is needed');
  const found = await getRepo().lastPrice({ name, stockItemId, customerId });
  res.json(found ?? { rate: null });
}));

api.get('/bills/:no', handler(async (req, res) => {
  const no = z.coerce.number().int().positive().parse(req.params.no);
  const bill = await getRepo().getBill(no);
  if (!bill) throw new HttpError(404, 'No such bill');
  res.json(bill);
}));

/*
 * One line of a saved bill handed over, or taken back. The stock app calls this when a worker
 * ticks an item fetched after the bill was printed; nothing else moves, money least of all.
 */
api.patch('/bills/:no/lines/:i/given', handler(async (req, res) => {
  const no = z.coerce.number().int().positive().parse(req.params.no);
  const index = z.coerce.number().int().nonnegative().max(1000).parse(req.params.i);
  const { given } = z.object({ given: z.boolean() }).parse(req.body);
  const outcome = await getRepo().setLineGiven(no, index, given);
  if (outcome === 'missing') throw new HttpError(404, 'No such bill or line');
  if (outcome === 'cancelled') throw new HttpError(400, 'That bill is cancelled');
  res.json({ ok: true });
}));

/*
 * The item descriptions left off, or put back on, the customer's copy of a saved bill: History's
 * reprint and share. Only that flag moves -- strict, so nothing else can ride along.
 */
api.patch('/bills/:no', handler(async (req, res) => {
  const no = z.coerce.number().int().positive().parse(req.params.no);
  const { hideNames } = z.object({ hideNames: z.boolean() }).strict().parse(req.body);
  const bill = await getRepo().setBillHideNames(no, hideNames);
  if (!bill) throw new HttpError(404, 'No such bill');
  res.json(bill);
}));

/*
 * A saved bill edited: lines, customer, payment, note -- the same body as a new bill, bar the
 * device's ids. It keeps its number and date; the customer's figures follow (Repo.editBill), and
 * stock, reading `rev`, takes the old sales back and posts the new ones.
 */
api.put('/bills/:no', handler(async (req, res) => {
  const no = z.coerce.number().int().positive().parse(req.params.no);
  const body = z
    .object({
      lines: z.array(lineBody).min(1).max(200),
      customerId: z.string().trim().min(1).max(80).optional(),
      paid: z.coerce.number().finite().nonnegative().max(10_000_000).optional(),
      digital: z.coerce.number().finite().nonnegative().max(10_000_000).optional(),
      showBalance: z.boolean().optional(),
      // The old balance left out of this bill (build 122).
      balanceOut: z.boolean().optional(),
      hideNames: z.boolean().optional(),
      note: z.string().trim().max(200).optional(),
      // A new date for the bill: written on the wrong day, or entered late.
      at: z.string().datetime({ offset: true }).optional(),
    })
    .parse(req.body);
  if (body.customerId && !(await getRepo().getCustomer(body.customerId))) {
    throw new HttpError(400, 'That customer is not on file');
  }
  if (body.showBalance && !body.customerId) {
    throw new HttpError(400, 'A balance can only be printed for a named customer');
  }
  if (body.at && (Date.parse(body.at) > Date.now() + 5 * 60_000 || Date.parse(body.at) < Date.parse('2020-01-01'))) {
    throw new HttpError(400, 'A bill cannot be dated later than now');
  }
  const roundTo = await ensureRoundTo();
  const outcome = await getRepo().editBill(no, {
    ...(body.at ? { at: new Date(body.at).toISOString() } : {}),
    lines: savedLines(body.lines, roundTo),
    ...(body.customerId ? { customerId: body.customerId } : {}),
    ...(body.paid == null ? {} : { paid: body.paid }),
    ...(body.digital == null ? {} : { digital: body.digital }),
    showBalance: body.showBalance ?? false,
    ...(body.balanceOut ? { balanceOut: true } : {}),
    ...(body.hideNames ? { hideNames: true } : {}),
    ...(body.note ? { note: body.note } : {}),
    roundTo,
  });
  if (outcome === 'missing') throw new HttpError(404, 'No such bill');
  if (outcome === 'cancelled') throw new HttpError(400, 'That bill is cancelled');
  if (outcome === 'stale') throw new HttpError(409, 'Someone else changed this bill just now. Open it again.');
  res.json(outcome);
}));

/* Cancelled, not deleted: see Repo.cancelBill. A POST rather than a DELETE because the bill is
   still there afterwards -- it is a state change, not a removal. */
api.post('/bills/:no/cancel', handler(async (req, res) => {
  const no = z.coerce.number().int().positive().parse(req.params.no);
  const bill = await getRepo().cancelBill(no);
  if (!bill) throw new HttpError(404, 'No such bill');
  res.json(bill);
}));

/* The removal the cancel above is not. Only ever of an already-cancelled bill: see
   Repo.deleteBill for why a live one may not go this way. */
api.delete('/bills/:no', handler(async (req, res) => {
  const no = z.coerce.number().int().positive().parse(req.params.no);
  // Without it, a live bill is refused and has to be cancelled first -- which keeps that path
  // honest for anything talking to the API directly. With it, the two steps are one ask.
  const force = req.query.force === '1' || req.query.force === 'true';
  const outcome = await getRepo().deleteBill(no, force);
  if (outcome === 'missing') throw new HttpError(404, 'No such bill');
  if (outcome === 'live') {
    throw new HttpError(409, 'Cancel the bill before deleting it, so the customer’s balance stays right');
  }
  res.status(204).end();
}));

/* ------------------------------------------------------------------ erasing everything */

/**
 * Everything in the book, as one file, for keeping before a reset.
 *
 * The free Atlas tier takes no backups of its own, so this is the only copy that will exist.
 */
api.get('/backup', requireAdmin, handler(async (_req, res) => {
  // Every record, not the first 5000: a backup that quietly stops is worse than none, because
  // it is trusted. With the last bill number, so a restored book carries on where it was.
  res.json(buildBackup(await getRepo().snapshot()));
}));

/**
 * Erases every bill and customer. Settings survive.
 *
 * Two different proofs, because they answer two different questions: the password says you are
 * allowed to, and the word says you meant to. Switched off entirely when no password is
 * configured, so a server nobody has set one on cannot be wiped at all.
 */
api.post('/reset', requireAdmin, handler(async (req, res) => {
  const body = z.object({
    password: z.string().max(200).default(''),
    confirm: z.string().max(20).default(''),
    // Sparing the names makes it no less of an erase, so both proofs are still required.
    keepCustomers: z.boolean().default(false),
    // The app's whole-shop erase: stock's half too, all of it or the stock keeping the items.
    // Absent (older apps, the website): billing alone, as before.
    stock: z.enum(['everything', 'stock']).optional(),
  }).parse(req.body);

  await checkOwnerPin(req, res, body.password);
  if (body.confirm !== ERASE_WORD) {
    throw new HttpError(400, 'Type ' + ERASE_WORD + ' to confirm');
  }

  // No safety copy here: erasing asks for the whole-shop backup taken in the same sitting
  // (the app keeps the button off until it is), and stock saves its own copy first.
  const repo = getRepo();

  // Stock first (it saves its own safety copy). If it fails, billing has not been touched.
  let stock: { mode: string; safety: string } | null = null;
  if (body.stock) {
    const got = await bigAsk('POST', '/erase', { mode: body.stock });
    const b = got.kind === 'answer' ? got.body : null;
    if (got.kind !== 'answer' || got.status !== 200 || !isRecord(b)) {
      const why = got.kind === 'answer' ? stockErrorOf(b) || 'stock answered ' + got.status : stockDownWords(got.kind === 'off');
      throw new HttpError(502, 'Nothing was erased: the stock half failed (' + why + '). Billing was left as it was too.');
    }
    stock = { mode: body.stock, safety: typeof b.safety === 'string' ? b.safety : '' };
  }

  try {
    testFailBilling();
    await repo.eraseAll(body.keepCustomers);
  } catch (e) {
    console.error('[reset] billing half failed:', e);
    res.status(500).json({
      partial: !!stock,
      error: stock
        ? 'Only half was erased. STOCK WAS ERASED (its previous data is saved on the stock server as ' + stock.safety
          + '). BILLING WAS NOT ERASED: it failed (' + (e instanceof Error ? e.message : String(e)) + ').'
        : 'Billing was not erased: ' + (e instanceof Error ? e.message : String(e)) + '. Nothing was changed.',
      halves: { billing: false, stock: !!stock },
      stock,
    });
    return;
  }
  // 204 for the website and older apps, which ask billing alone; the app's whole erase hears both.
  if (!body.stock) {
    res.status(204).end();
    return;
  }
  res.json({ halves: { billing: true, stock: true }, stock });
}));

/**
 * Erasing and restoring ask for the same PIN the owner signs in with: the shop PIN, or an admin's
 * own login PIN (checked with stock, using the phone on their token). The server's reset password,
 * where one is set, still works too. Wrong tries count against the same brake as signing in.
 */
async function checkOwnerPin(req: Request, res: Response, pin: string): Promise<void> {
  checkSignInBrake(req);
  if (pin && pinMatches(pin)) return;
  if (pin && env.resetPassword && secretMatches(pin, env.resetPassword)) return;
  const phone = phoneOf(res);
  if (pin && phone && roleOf(res) === 'admin') {
    const said = await stockAuth(phone, pin);
    if (said.kind === 'ok' && said.role === 'admin') return;
    if (said.kind === 'off' || said.kind === 'down') {
      throw new HttpError(503, 'The PIN cannot be checked just now. Try again in a minute, or use the shop PIN.');
    }
  }
  noteSignInFailure(req);
  throw new HttpError(401, 'That PIN is not right. Use the PIN you sign in with.');
}

/** A backup carries every bill with its handwriting: far past the 256 KB every other route gets. */
export const RESTORE_BODY_LIMIT = '100mb';

/**
 * Puts a downloaded backup back over the book: bills, customers, payments, settings, the bill
 * numbering and the item catalogue, exactly as they were (an older file without items leaves the
 * shop's items as they are).
 *
 * The same two proofs as erasing, since it replaces the book just as completely. The file has to
 * be one of ours and from this shop. Before anything changes, the book as it stands is saved to a
 * file on the server, and the answer says where to download it -- a restore of the wrong file is
 * then one more restore away from undone.
 */
api.post('/restore', requireAdmin, express.json({ limit: RESTORE_BODY_LIMIT }), handler(async (req, res) => {
  const body = z.object({
    password: z.string().max(200).default(''),
    confirm: z.string().max(20).default(''),
    backup: z.unknown(),
  }).parse(req.body ?? {});
  await checkOwnerPin(req, res, body.password);
  if (body.confirm !== RESTORE_WORD) {
    throw new HttpError(400, 'Type ' + RESTORE_WORD + ' to confirm');
  }

  // The whole-shop file, or an old one with billing's or stock's half alone.
  const halves = splitBackup(body.backup);
  if (halves.billing == null && halves.stock == null) {
    throw new HttpError(400, 'This file holds neither billing nor stock. Nothing was restored.');
  }

  // Every check first, on both halves, before anything changes anywhere.
  const repo = getRepo();
  let billing: ReturnType<typeof readBackup> | null = null;
  let current: Awaited<ReturnType<typeof repo.snapshot>> | null = null;
  if (halves.billing != null) {
    billing = readBackup(halves.billing);
    current = await repo.snapshot();
    if (!sameShop(current.settings, billing.book.settings)) {
      throw new HttpError(409, 'This backup is from "' + shopNamed(billing.book.settings)
        + '", not "' + shopNamed(current.settings) + '". Nothing was restored.');
    }
  }
  const stockRaw = halves.stock != null ? JSON.stringify(halves.stock) : null;
  if (stockRaw != null) {
    const checked = await bigAsk('POST', '/restore', undefined, STOCK_BIG_TIMEOUT_MS, '{"check":true,"backup":' + stockRaw + '}');
    if (checked.kind !== 'answer') {
      throw new HttpError(503, 'The stock half cannot be restored: ' + stockDownWords(checked.kind === 'off') + ' Nothing was restored.');
    }
    if (checked.status !== 200) {
      throw new HttpError(400, 'The stock half of this file cannot be restored: '
        + (stockErrorOf(checked.body) || 'stock answered ' + checked.status) + ' Nothing was restored.');
    }
  }

  // Billing's safety copy before anything changes, so a failure here changes nothing at all.
  const safety = billing && current ? await writeSafetyBackup(buildBackup(current)) : null;

  // Stock first (it saves its own safety copy). If it fails, billing has not been touched.
  let stock: { counts: Record<string, number>; safety: string } | null = null;
  if (stockRaw != null) {
    const got = await bigAsk('POST', '/restore', undefined, STOCK_BIG_TIMEOUT_MS, '{"backup":' + stockRaw + '}');
    const b = got.kind === 'answer' ? got.body : null;
    if (got.kind !== 'answer' || got.status !== 200 || !isRecord(b)) {
      const why = got.kind === 'answer' ? stockErrorOf(b) || 'stock answered ' + got.status : stockDownWords(got.kind === 'off');
      throw new HttpError(502, 'Nothing was restored: the stock half failed (' + why + '). '
        + (billing ? 'Billing was left as it was too.' : ''));
    }
    stock = {
      counts: isRecord(b.counts) ? (b.counts as Record<string, number>) : {},
      safety: typeof b.safety === 'string' ? b.safety : '',
    };
  }

  if (billing) {
    try {
      testFailBilling();
      await repo.replaceAll(billing.book);
    } catch (e) {
      console.error('[restore] billing half failed after stock was restored:', e);
      // Said in full: one half is back and the other is not, and which is which.
      res.status(500).json({
        partial: !!stock,
        error: stock
          ? 'Only half was restored. STOCK WAS RESTORED from this file (its previous data is saved on the stock server as '
            + stock.safety + '). BILLING WAS NOT RESTORED: it failed (' + (e instanceof Error ? e.message : String(e))
            + ') and billing is as it was before. Restore the same file again to finish.'
          : 'Billing was not restored: ' + (e instanceof Error ? e.message : String(e)) + '. Nothing was changed.',
        halves: { billing: false, stock: !!stock },
        stock,
      });
      return;
    }
  }

  const at = billing?.at ?? null;
  console.log('[restore] ' + (billing ? 'billing (' + billing.book.bills.length + ' bills) ' : '')
    + (stock ? 'stock ' : '') + 'restored from ' + (at ?? 'a file') + (safety ? '; previous book saved as ' + safety : ''));
  res.json({
    halves: { billing: !!billing, stock: !!stock },
    // Null when the file had no billing half (a stock-only file): billing was left as it was.
    restored: billing ? {
      bills: billing.book.bills.length,
      customers: billing.book.customers.length,
      payments: billing.book.payments.length,
      // Null when the file had no items (version 1 or 2), and the shop's own were left in place.
      items: billing.book.items ? billing.book.items.length : null,
      // Null when the file is from before quotations, and the shop's own were left in place.
      quotations: billing.book.quotations ? billing.book.quotations.length : null,
      nextBillNo: billing.book.billNo + 1,
      from: billing.at,
      version: billing.version,
    } : null,
    safety: safety ? { file: safety, url: '/api/restore/safety/' + encodeURIComponent(safety) } : null,
    stock,
  });
}));

/* ------------------------------------------------------------- the whole shop: billing + stock */

/**
 * One file for the whole shop: billing's book and stock's store side by side. Each half is that
 * program's own backup, unchanged, so either can still be read (and restored) on its own.
 */
export const WHOLE_FORMAT = 'shridhar-backup';
export const WHOLE_VERSION = 1;
const STOCK_FORMAT = 'shridhar-stock-backup';

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Which halves a restore file carries: the whole-shop file, a stock-only file, or billing's own. */
export function splitBackup(raw: unknown): { billing: unknown | null; stock: unknown | null } {
  if (isRecord(raw) && raw.format === WHOLE_FORMAT) {
    return { billing: raw.billing ?? null, stock: raw.stock ?? null };
  }
  if (isRecord(raw) && raw.format === STOCK_FORMAT) return { billing: null, stock: raw };
  return { billing: raw, stock: null };
}

/** NODE_ENV=test only: makes billing's half fail after stock's, to prove the message says so. */
function testFailBilling(): void {
  if (process.env.NODE_ENV === 'test' && process.env.WHOLE_TEST_FAIL_BILLING === '1') {
    throw new Error('test: billing half made to fail');
  }
}

/** Plain words for stock not answering, by what was being done. */
function stockDownWords(off: boolean): string {
  return off
    ? 'Stock is not linked on this server (STOCK_URL and LINK_KEY).'
    : 'The stock server did not answer.';
}

/**
 * Settings → Backup in the app: both books in one file. With the stock link switched off on this
 * server the file says so (`stock: null`) and the app tells the owner it holds billing only; with
 * the link on but stock not answering, no file at all, so a half backup is never taken for whole.
 */
api.get('/backup/whole', requireAdmin, handler(async (_req, res) => {
  const billing = buildBackup(await getRepo().snapshot());
  let stock: unknown = null;
  if (stockLinkOn()) {
    const got = await bigAsk('GET', '/backup');
    if (got.kind !== 'answer' || got.status !== 200 || !isRecord(got.body) || got.body.format !== STOCK_FORMAT) {
      const why = got.kind === 'answer' ? stockErrorOf(got.body) || 'it answered ' + got.status : stockDownWords(got.kind === 'off');
      throw new HttpError(503, 'The stock half could not be fetched (' + why + '). No backup was made. Try again in a minute.');
    }
    stock = got.body;
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json({ format: WHOLE_FORMAT, version: WHOLE_VERSION, at: billing.at, billing, stock });
}));

/** The copy of the book taken just before a restore, to download and keep. */
api.get('/restore/safety/:file', requireAdmin, handler(async (req, res) => {
  const name = String(req.params.file);
  if (!SAFETY_NAME.test(name)) throw new HttpError(404, 'No such safety backup');
  const full = path.join(safetyDir(), name);
  try {
    await fsp.access(full);
  } catch {
    throw new HttpError(404, 'No such safety backup');
  }
  res.setHeader('content-disposition', 'attachment; filename="shridhar-' + name + '"');
  res.type('application/json');
  res.sendFile(full);
}));

api.post('/bills', handler(async (req, res) => {
  const body = z
    .object({
      lines: z.array(lineBody).min(1).max(200),
      customerId: z.string().trim().min(1).max(80).optional(),
      paid: z.coerce.number().finite().nonnegative().max(10_000_000).optional(),
      digital: z.coerce.number().finite().nonnegative().max(10_000_000).optional(),
      showBalance: z.boolean().optional(),
      // The old balance left out of this bill (build 122).
      balanceOut: z.boolean().optional(),
      hideNames: z.boolean().optional(),
      // Capped because a note is a line or two. Unbounded, it is a way to fill the database and
      // a way to print a hundred lines of paper by one leaning tablet.
      note: z.string().trim().max(200).optional(),
      // The id the stock app knew this bill by while it was being written.
      draftId: z.string().trim().min(1).max(80).optional(),
      // The device's id for this save. Sent again on a retry, it gets the first bill back.
      clientId: z.string().trim().min(1).max(80).optional(),
      // The quotation this bill was made from ("Make bill"), marked billed once this is saved.
      fromQuotation: z.number().int().positive().optional(),
    })
    .parse(req.body);

  /*
   * Already saved: a retry after a timeout, or a second tap. Answered with the bill that exists,
   * 200 rather than 201, and nothing is recorded again -- the server may well have saved the
   * first copy while the tablet gave up waiting for the answer.
   */
  const already = async (): Promise<boolean> => {
    if (!body.clientId) return false;
    const had = await getRepo().getBillByClientId(body.clientId);
    if (had) res.status(200).json(had);
    return had != null;
  };
  if (await already()) return;

  if (body.customerId && !(await getRepo().getCustomer(body.customerId))) {
    throw new HttpError(400, 'That customer is not on file');
  }
  if (body.showBalance && !body.customerId) {
    throw new HttpError(400, 'A balance can only be printed for a named customer');
  }

  // The number, the total and the balance are the server's to decide. A browser that sends its
  // own figures, whether by bug or by hand, cannot change what gets recorded.
  // Billing's own rounding step. Never set on a server that predates it: then stock's old setting
  // is copied across once (see roundTo.ts), and until that works the bill is simply not rounded.
  const roundTo = await ensureRoundTo();

  let bill;
  try {
    bill = await getRepo().createBill({
      lines: savedLines(body.lines, roundTo),
      ...(body.customerId ? { customerId: body.customerId } : {}),
      ...(body.paid == null ? {} : { paid: body.paid }),
      ...(body.digital == null ? {} : { digital: body.digital }),
      showBalance: body.showBalance ?? false,
      ...(body.balanceOut ? { balanceOut: true } : {}),
      ...(body.hideNames ? { hideNames: true } : {}),
      ...(body.note ? { note: body.note } : {}),
      ...(body.draftId ? { draftId: body.draftId } : {}),
      ...(body.clientId ? { clientId: body.clientId } : {}),
      roundTo,
    });
  } catch (err) {
    // The same save, raced in twice: the store refused the second copy.
    if (err instanceof DuplicateClientId && (await already())) return;
    throw err;
  }

  // Made from a quotation: that one is now billed, with this bill's number. The bill is saved
  // whatever happens here; a quotation left open is the shopkeeper's to tidy, never a lost sale.
  if (body.fromQuotation) {
    await getRepo().setQuotationStatus(body.fromQuotation, 'billed', bill.no).catch(() => null);
  }

  res.status(201).json(bill);
}));

/**
 * Lines from a device as the store keeps them: both names filled from each other, empty
 * handwriting dropped, and each line's amount rounded on billing's step (110.04 to 110), the
 * rate being the one that makes qty x rate come to it -- the total is then their sum, with
 * nothing to round off. Copied field by field, so every new field has to be named here; `given`
 * was once lost exactly this way.
 */
function savedLines(lines: z.infer<typeof lineBody>[], roundTo: number): BillLine[] {
  return lines.map((l) => ({
    itemId: l.itemId,
    nameKn: l.nameKn || l.nameEn,
    nameEn: l.nameEn || l.nameKn,
    ...(l.ink && l.ink.strokes.length > 0 ? { ink: l.ink } : {}),
    ...(l.moreInk && l.moreInk.some((i) => i.strokes.length > 0)
      ? { moreInk: l.moreInk.filter((i) => i.strokes.length > 0) } : {}),
    ...(l.lastMode ? { lastMode: l.lastMode } : {}),
    qty: l.qty,
    rate: roundedRate(l.qty, l.rate, roundTo),
    given: l.given,
    ...(l.inkRows === 2 ? { inkRows: 2 as const } : {}),
    ...(l.unit ? { unit: l.unit } : {}),
    ...(l.stockItemId ? { stockItemId: l.stockItemId } : {}),
    ...(l.stockItemId && l.category ? { category: l.category } : {}),
    ...(l.hidden ? { hidden: true } : {}),
  }));
}

// ---------------------------------------------------------------------------- quotations
/*
 * Estimates for a customer (Quotation in shared/src/types.ts). Their own numbers and their own
 * collection: nothing here moves money or a customer's figures, nothing here is a bill, and the
 * stock app -- which reads /bills -- never sees one. Named "quotations" because /stock/quote is
 * already stock's price for a quantity.
 */

api.get('/quotations', handler(async (req, res) => {
  const limit = z.coerce.number().int().min(1).max(500).default(100).parse(req.query.limit ?? 100);
  const customerId = z.string().trim().min(1).max(80).optional().parse(req.query.customerId || undefined);
  res.json(await getRepo().listQuotations(limit, customerId, { lite: true, skip: skipOf(req) }));
}));

api.get('/quotations/:no', handler(async (req, res) => {
  const no = z.coerce.number().int().positive().parse(req.params.no);
  const q = await getRepo().getQuotation(no);
  if (!q) throw new HttpError(404, 'No such quotation');
  res.json(q);
}));

api.post('/quotations', handler(async (req, res) => {
  const body = z
    .object({
      lines: z.array(lineBody).min(1).max(200),
      customerId: z.string().trim().min(1).max(80).optional(),
      hideNames: z.boolean().optional(),
      note: z.string().trim().max(200).optional(),
      clientId: z.string().trim().min(1).max(80).optional(),
    })
    .parse(req.body);
  const already = async (): Promise<boolean> => {
    if (!body.clientId) return false;
    const had = await getRepo().getQuotationByClientId(body.clientId);
    if (had) res.status(200).json(had);
    return had != null;
  };
  if (await already()) return;
  if (body.customerId && !(await getRepo().getCustomer(body.customerId))) {
    throw new HttpError(400, 'That customer is not on file');
  }
  // Rounded the way the bill it may become would be, so the two agree.
  const roundTo = await ensureRoundTo();
  let q: Quotation;
  try {
    q = await getRepo().createQuotation({
      lines: savedLines(body.lines, roundTo),
      ...(body.customerId ? { customerId: body.customerId } : {}),
      ...(body.hideNames ? { hideNames: true } : {}),
      ...(body.note ? { note: body.note } : {}),
      ...(body.clientId ? { clientId: body.clientId } : {}),
      roundTo,
    });
  } catch (err) {
    if (err instanceof DuplicateClientId && (await already())) return;
    throw err;
  }
  res.status(201).json(q);
}));

/*
 * A quotation changed in place: the customer asked for another price, one more item, one less.
 * Same number, so the shop does not end up with a quotation for every round of talks. Only an
 * open one: a quotation already billed is the bill now, and a cancelled one stays as it was.
 */
api.put('/quotations/:no', handler(async (req, res) => {
  const no = z.coerce.number().int().positive().parse(req.params.no);
  const body = z
    .object({
      lines: z.array(lineBody).min(1).max(200),
      customerId: z.string().trim().min(1).max(80).optional(),
      hideNames: z.boolean().optional(),
      note: z.string().trim().max(200).optional(),
    })
    .parse(req.body);
  if (body.customerId && !(await getRepo().getCustomer(body.customerId))) {
    throw new HttpError(400, 'That customer is not on file');
  }
  const roundTo = await ensureRoundTo();
  const outcome = await getRepo().editQuotation(no, {
    lines: savedLines(body.lines, roundTo),
    ...(body.customerId ? { customerId: body.customerId } : {}),
    ...(body.hideNames ? { hideNames: true } : {}),
    ...(body.note ? { note: body.note } : {}),
    roundTo,
  });
  if (outcome === 'missing') throw new HttpError(404, 'No such quotation');
  if (outcome === 'closed') {
    const q = await getRepo().getQuotation(no);
    throw new HttpError(409, q?.status === 'billed'
      ? 'This quotation is already a bill (#' + (q.billNo ?? '?') + ')'
      : 'This quotation was cancelled');
  }
  res.json(outcome);
}));

api.post('/quotations/:no/cancel', handler(async (req, res) => {
  const no = z.coerce.number().int().positive().parse(req.params.no);
  const q = await getRepo().getQuotation(no);
  if (!q) throw new HttpError(404, 'No such quotation');
  // Billed is final: the bill exists, and cancelling the quotation would not undo it.
  if (q.status === 'billed') throw new HttpError(409, 'This quotation is already a bill (#' + (q.billNo ?? '?') + ')');
  if (q.status === 'cancelled') { res.json(q); return; }
  res.json(await getRepo().setQuotationStatus(no, 'cancelled'));
}));

api.delete('/quotations/:no', handler(async (req, res) => {
  const no = z.coerce.number().int().positive().parse(req.params.no);
  if (!(await getRepo().deleteQuotation(no))) throw new HttpError(404, 'No such quotation');
  res.status(204).end();
}));

// ---------------------------------------------------------------------------- stock link
/*
 * The stock app, asked on the device's behalf. The tablet and the website only ever talk to this
 * server; this server talks to stock on the same box. Every answer is stock's, passed through --
 * see stockLink.ts -- and every failure is a quiet empty answer, never an error on the bill.
 */

api.get('/stock/status', handler(async (_req, res) => {
  res.json({ on: stockLinkOn() });
}));

api.get('/stock/items', handler(async (req, res) => {
  const q = z.string().trim().max(80).default('').parse(req.query.q ?? '');
  // Up to 50 (build 105): a group's name typed ("biscuits") lists every item in it.
  const limit = z.coerce.number().int().min(1).max(50).default(8).parse(req.query.limit ?? 8);
  // By id (build 118): the units of items already on a bill, to colour them.
  const ids = z.string().max(5000).optional().parse(req.query.ids || undefined);
  if (ids) {
    res.json({ items: await stockItemsById(ids.split(',').map((s) => s.trim()).filter(Boolean).slice(0, 60)) });
    return;
  }
  res.json({ items: q ? await stockItems(q, limit) : [] });
}));

api.get('/stock/quote', handler(async (req, res) => {
  const item = z.string().trim().min(1).max(80).parse(req.query.item);
  const unit = z.string().trim().min(1).max(24).parse(req.query.unit);
  const qty = z.coerce.number().finite().positive().max(100_000).parse(req.query.qty);
  const quote = await stockQuote(item, unit, qty);
  if (!quote) {
    // 503 rather than 404: the device keeps the rate it has, whether stock is off, down or
    // simply does not know the item.
    res.status(503).json({ off: true, error: 'Stock has no rate for that just now' });
    return;
  }
  res.json(quote);
}));

/*
 * A barcode the counter's scanner read. Stock knows every code (billing keeps none): the item in
 * the unit the code is printed on, or 404 when no item has it yet -- stock then lists it for the
 * admin to link -- or 503 when stock is off or slow, so the counter says so instead of guessing.
 */
api.get('/stock/barcode', handler(async (req, res) => {
  const code = z.string().trim().regex(/^[0-9A-Za-z -]{4,40}$/).parse(req.query.code);
  const got = await stockBarcode(code.replace(/\s+/g, ''));
  if (got.kind === 'found') {
    res.json({ item: got.item });
    return;
  }
  if (got.kind === 'unknown') {
    res.status(404).json({ unknown: true, error: 'No item has that barcode yet' });
    return;
  }
  res.status(503).json({ off: true, error: 'Stock did not answer' });
}));

/*
 * Bills being written on the shop's devices (build 111): each device sends its open bills and
 * lists the others', and one can take another's over. In memory only (liveDrafts.ts).
 */
const liveDevice = z.string().trim().min(4).max(80);
const liveName = z.string().trim().min(1).max(60);
const liveDraftBody = z.object({
  device: liveDevice,
  deviceName: liveName,
  total: z.coerce.number().finite(),
  draft: z.object({
    draftId: z.string().trim().min(1).max(80),
    lines: z.array(z.record(z.string(), z.unknown())).max(300),
  }).passthrough(),
});
api.get('/live/drafts', handler(async (req, res) => {
  res.json(listLiveDrafts(liveDevice.parse(req.query.device)));
}));
api.put('/live/drafts/:draftId', handler(async (req, res) => {
  const body = liveDraftBody.parse(req.body);
  if (body.draft.draftId !== String(req.params.draftId)) throw new HttpError(400, 'Draft id does not match');
  res.json(putLiveDraft(body.device, body.deviceName, body.total, body.draft as unknown as LiveDraft));
}));
api.delete('/live/drafts/:draftId', handler(async (req, res) => {
  dropLiveDraft(String(req.params.draftId), liveDevice.parse(req.query.device));
  res.status(204).end();
}));
api.post('/live/drafts/:draftId/take', handler(async (req, res) => {
  const body = z.object({ device: liveDevice, deviceName: liveName }).parse(req.body);
  const draft = takeLiveDraft(String(req.params.draftId), body.device, body.deviceName);
  if (!draft) throw new HttpError(409, 'That bill is no longer open on the other device');
  res.json({ draft });
}));

api.post('/stock/draft', handler(async (req, res) => {
  const body = draftBody.parse(req.body);
  res.json({ ticks: await stockDraft(body) });
}));

api.get('/summary/today', handler(async (_req, res) => {
  res.json(await getRepo().todaySummary());
}));
