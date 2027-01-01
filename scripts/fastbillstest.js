/**
 * The client feedback rounds on APK 59 and 61: a bill list that is fast, an honest offline flag,
 * saves that cannot be recorded twice, lines hidden from the printout, rounding as billing's own
 * setting -- each item rounded, not the total -- the whole-bill hide printing number and price
 * only, no per-line eye, and Enter in an item name going to its quantity.
 *
 * Against a scratch server on the JSON file store in a temporary folder; no MongoDB is touched.
 * The offline flag and the receipt are pure functions and are checked directly.
 *
 *   node scripts/fastbillstest.js
 */
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const PIN = '9137';
const PORT = 6100 + Math.floor(Math.random() * 300);
const DATA = path.join(os.tmpdir(), 'shridhar-fastbillstest-' + Date.now().toString(36));
const shared = require(path.join(ROOT, 'shared', 'dist', 'cjs', 'index.js'));

let failures = 0;
let passes = 0;
function check(name, ok, detail) {
  if (ok) { passes++; console.log('  ok   ' + name); }
  else {
    failures++;
    console.log('  FAIL ' + name + (detail ? ' -- ' + detail : ''));
  }
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected),
    'got ' + JSON.stringify(actual) + ', wanted ' + JSON.stringify(expected));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const INK = { w: 300, h: 60, strokes: [[10, 10, 20, 20, 30, 15], [40, 40, 50, 45]] };

function offlineFlag() {
  console.log('\nThe offline flag (createLinkWatch)');
  const seen = [];
  const watch = shared.createLinkWatch((v) => seen.push(v));
  eq('starts online', watch.offline, false);
  watch.fail();
  eq('one miss is not an outage', watch.offline, false);
  watch.ok();
  watch.fail();
  eq('an answer in between resets the count', watch.offline, false);
  watch.fail();
  eq('two misses in a row raise it', watch.offline, true);
  watch.fail();
  eq('and it is said once, not per miss', seen, [true]);
  watch.ok();
  eq('any answer clears it at once', watch.offline, false);
  eq('and that is said too', seen, [true, false]);
  eq('the miss count is back to zero', watch.failures, 0);
  eq('loads wait 15 s', shared.LOAD_TIMEOUT_MS, 15000);
  eq('saves wait 20 s', shared.SAVE_TIMEOUT_MS, 20000);
  eq('a missing server is knocked every 15 s', shared.LINK_RETRY_MS, 15000);
}

function receipt() {
  console.log('\nHidden lines: off the paper and the text, in the total');
  const bill = {
    no: 7, at: '2026-10-11T10:00:00.000Z', total: 150, paid: 150, balance: 0, showBalance: false,
    lines: [
      { itemId: 'a', nameKn: 'Rice', nameEn: 'Rice', qty: 1, rate: 100 },
      { itemId: 'b', nameKn: 'Secret', nameEn: 'Secret', qty: 1, rate: 40, hidden: true },
      { itemId: 'c', nameKn: 'Salt', nameEn: 'Salt', qty: 1, rate: 10 },
    ],
  };
  const settings = { ...shared.DEFAULT_SETTINGS };
  const doc = shared.buildReceipt(bill, settings);
  const items = doc.rows.filter((r) => r.t === 'item' && r.no !== shared.EN_RECEIPT_LABELS.no);
  eq('the receipt prints the two shown lines', items.length, 2);
  check('and not the hidden one', !JSON.stringify(doc).includes('Secret'));
  eq('numbered without a gap', items.map((r) => r.no), ['1', '2']);
  const totalRow = doc.rows.find((r) => r.t === 'kv' && r.left === shared.EN_RECEIPT_LABELS.total);
  eq('the TOTAL still counts it', totalRow && totalRow.right, shared.money(150));
  const text = shared.billAsText(bill, 'Shop', { bill: 'Bill ', total: 'Total', paid: 'Paid', balance: 'Balance' });
  check('the WhatsApp text leaves it out', !text.includes('Secret'), text);
  check('and keeps the others', text.includes('Rice') && text.includes('Salt'));
  check('and its total counts it', text.includes('₹150'), text);
  eq('History can say what was hidden', shared.hiddenLinesText(bill), '2. Secret ' + shared.money(40));
  eq('nothing hidden says nothing', shared.hiddenLinesText({ lines: [bill.lines[0]] }), '');
  {
    const nb = { ...bill, hideNames: true, lines: [{ ...bill.lines[0], qty: 2, rate: 50, unit: 'kg', ink: INK }, bill.lines[1], bill.lines[2]] };
    const nd = shared.buildReceipt(nb, settings);
    const s = JSON.stringify(nd);
    check('hideNames: no names on the slip', !s.includes('Rice') && !s.includes('Salt') && !s.includes('Secret'), s);
    check('hideNames: no handwriting on the slip', !nd.rows.some((r) => r.t === 'ink'));
    const its = nd.rows.filter((r) => r.t === 'item' && r.no !== shared.EN_RECEIPT_LABELS.no);
    eq('hideNames: each line is its number and price only', its.map((r) => [r.no, r.name, r.note, r.amount]),
      [['1', '', undefined, shared.money(100)], ['2', '', undefined, shared.money(10)]]);
    check('hideNames: no quantity, unit or rate anywhere on the slip', !s.includes('kg') && !s.includes('@ '), s);
    check('hideNames: not even with the shop\'s show-rate on',
      !JSON.stringify(shared.buildReceipt(nb, { ...settings, showRate: true })).includes('@ '));
    const totalRow2 = nd.rows.find((r) => r.t === 'kv' && r.left === shared.EN_RECEIPT_LABELS.total);
    eq('hideNames: TOTAL unchanged', totalRow2 && totalRow2.right, shared.money(150));
    const t2 = shared.billAsText(nb, 'Shop', { bill: 'Bill ', total: 'Total', paid: 'Paid', balance: 'Balance' });
    check('hideNames: WhatsApp text is number and price only',
      t2.includes('1. ₹100') && t2.includes('2. ₹10') && !t2.includes('Rice') && !t2.includes('kg') && !t2.includes('×'), t2);
    check('hideNames off: names still print', JSON.stringify(shared.buildReceipt({ ...nb, hideNames: false }, settings)).includes('Salt'));
  }
  {
    console.log('\nShow item rate under each item');
    const rb = { ...bill, lines: [{ itemId: 'a', nameKn: 'Rice', nameEn: 'Rice', qty: 3, rate: 500 / 3, unit: 'kg' }, bill.lines[2]] };
    const its = (st) => shared.buildReceipt(rb, { ...settings, showRate: st }).rows.filter((r) => r.t === 'item' && r.no !== shared.EN_RECEIPT_LABELS.no);
    eq('off: nothing under any item, not even a rate typed over a total', its(false).map((r) => r.note), [undefined, undefined]);
    check('on: "@ rate" under each item', its(true).every((r) => typeof r.note === 'string' && r.note.startsWith('@ ')));
    const L = { bill: 'Bill ', total: 'Total', paid: 'Paid', balance: 'Balance' };
    const off = shared.billAsText(rb, 'Shop', L);
    check('WhatsApp off: no rate, just the amount', off.includes('3 kg Rice = ₹500') && !off.includes('×'), off);
    const on = shared.billAsText({ ...rb, showRate: true }, 'Shop', L);
    check('WhatsApp on: qty × rate as before', on.includes('×'), on);
  }
  {
    console.log('\nCompact hidden-items receipt (Settings.receiptStyle)');
    const L = { bill: 'Bill ', total: 'Total', paid: 'Paid', balance: 'Balance' };
    const b79 = {
      no: 79, at: '2026-10-11T10:00:00.000Z', total: 830, paid: 830, balance: 0, showBalance: false, hideNames: true,
      customer: { id: 'k', name: 'Ravi', phone: '9876543210' },
      lines: [
        { itemId: 'a', nameKn: 'Rice', nameEn: 'Rice', qty: 1, rate: 110 },
        { itemId: 'b', nameKn: 'Dal', nameEn: 'Dal', qty: 1, rate: 170 },
        { itemId: 'c', nameKn: 'Oil', nameEn: 'Oil', qty: 1, rate: 550 },
      ],
    };
    const cs = { ...settings, receiptStyle: 'compact' };
    const cd = shared.buildReceipt(b79, cs);
    const strip = (d) => d.rows.filter((r) => r.t !== 'space');
    const seps = cd.rows.map((r, i) => (r.t === 'sep' ? i : -1)).filter((i) => i >= 0);
    check('compact: no item rows and no table header', !cd.rows.some((r) => r.t === 'item'), JSON.stringify(cd.rows));
    const runs = cd.rows.filter((r) => r.t === 'center' && /^\d+\)/.test(r.text)).map((r) => r.text);
    eq('compact: one block "1)110, 2)170, 3)550"', runs, ['1)110, 2)170, 3)550']);
    const at = cd.rows.findIndex((r) => r.t === 'center' && r.text === runs[0]);
    const totalAt = cd.rows.findIndex((r) => r.t === 'kv' && r.left === shared.EN_RECEIPT_LABELS.total);
    check('compact: dashed rule between the block and TOTAL', seps.some((i) => i > at && i < totalAt));
    eq('compact: TOTAL 830', cd.rows[totalAt] && cd.rows[totalAt].right, shared.money(830));
    check('compact: customer block and bill number kept',
      cd.rows.some((r) => r.t === 'kv' && r.left === 'Ravi' && r.right === '9876543210') && cd.rows.some((r) => r.t === 'kv' && r.left === shared.EN_RECEIPT_LABELS.bill + 79),
      JSON.stringify(cd.rows));
    check('compact: thank-you last', strip(cd).slice(-1)[0].text === settings.footer);
    check('compact: no names', !JSON.stringify(cd).match(/Rice|Dal|Oil/));
    // 58 mm: many entries wrap, never inside one, each line within the paper.
    const many = { ...b79, lines: Array.from({ length: 14 }, (_, i) => ({ itemId: 'x' + i, nameKn: 'N', nameEn: 'N', qty: 1, rate: 1000 + i * 11 })) };
    const md = shared.buildReceipt(many, { ...cs, paper: '58mm' });
    const mruns = md.rows.filter((r) => r.t === 'center' && /^\d+\)/.test(r.text)).map((r) => r.text);
    check('58mm: wraps onto several lines', mruns.length > 1, JSON.stringify(mruns));
    const entries = mruns.join(' ').split(' ').map((e) => e.replace(/,$/, ''));
    eq('58mm: every entry whole, in order', entries, many.lines.map((l, i) => (i + 1) + ')' + shared.money(l.rate)));
    const room = md.width - 2 * shared.RASTER.pad;
    check('58mm: every line fits the paper', mruns.every((t) => t.length * shared.RASTER.itemSize * 0.6 <= room), JSON.stringify(mruns));
    const wide = shared.buildReceipt(many, { ...cs, paper: '80mm' }).rows.filter((r) => r.t === 'center' && /^\d+\)/.test(r.text));
    check('80mm: fewer lines than 58mm', wide.length < mruns.length);
    // List mode and hideNames off are untouched.
    eq('normal style unchanged', JSON.stringify(shared.buildReceipt(b79, { ...settings, receiptStyle: 'normal' })), JSON.stringify(shared.buildReceipt(b79, settings)));
    check('list mode still has its rows', shared.buildReceipt(b79, settings).rows.filter((r) => r.t === 'item').length === 4);
    const shown = { ...b79, hideNames: false };
    eq('compact with hideNames off: no change', JSON.stringify(shared.buildReceipt(shown, cs)), JSON.stringify(shared.buildReceipt(shown, settings)));
    const wt = shared.billAsText({ ...b79, hiddenReceipt: 'compact' }, 'Shop', L);
    check('WhatsApp compact: "1)110, 2)170, 3)550 · Total 830"', wt.includes('1)110, 2)170, 3)550 · Total 830'), wt);
    eq('WhatsApp list unchanged', shared.billAsText({ ...b79, hiddenReceipt: 'list' }, 'Shop', L), shared.billAsText(b79, 'Shop', L));
    eq('WhatsApp compact with hideNames off unchanged',
      shared.billAsText({ ...shown, hiddenReceipt: 'compact' }, 'Shop', L), shared.billAsText(shown, 'Shop', L));
  }
  eq('printedLines drops only hidden ones', shared.printedLines(bill.lines).map((l) => l.itemId), ['a', 'c']);
}

/*
 * Receipt style (APK 69): the client's six cases. Compact applies when the style is Compact AND
 * (hide is on OR the bill is price-only). Print, reprint and WhatsApp all follow receiptLayout;
 * History's on-screen view is always normal.
 */
const L6 = { bill: 'Bill ', total: 'Total', paid: 'Paid', balance: 'Balance' };
const PRICE_ONLY = [
  { itemId: 'p1', nameKn: '', nameEn: '', qty: 1, rate: 110 },
  { itemId: 'p2', nameKn: '', nameEn: '', qty: 1, rate: 170 },
];
const WITH_DESC = [
  { itemId: 'd1', nameKn: 'Rice', nameEn: 'Rice', qty: 1, rate: 110 },
  { itemId: 'd2', nameKn: '', nameEn: '', qty: 1, rate: 170 },
];
const SIX = [
  // [label, style, lines, hideNames, expected layout]
  ['1 Normal, price-only', 'normal', PRICE_ONLY, false, 'normal'],
  ['2 Normal, description, hide on', 'normal', WITH_DESC, true, 'normal-hidden'],
  ['3 Normal, description, hide off', 'normal', WITH_DESC, false, 'normal'],
  ['4 Compact, price-only (auto on)', 'compact', PRICE_ONLY, true, 'compact'],
  ['5 Compact, description, hide on', 'compact', WITH_DESC, true, 'compact'],
  ['6 Compact, description, hide off', 'compact', WITH_DESC, false, 'normal'],
];
function sixBill(lines, hideNames) {
  return {
    no: 90, at: '2026-10-15T10:00:00.000Z', total: 280, paid: 280, balance: 0, showBalance: false,
    ...(hideNames ? { hideNames: true } : {}), lines,
  };
}
/** What a built slip shows: 'compact', 'numbered' (number and price, no names) or 'named'. */
function slipShape(doc) {
  const items = doc.rows.filter((r) => r.t === 'item');
  if (items.length === 0 && doc.rows.some((r) => r.t === 'center' && /^\d+\)/.test(r.text))) return 'compact';
  const body = items.slice(1); // past the column heads
  if (body.some((r) => /Rice/.test(r.name))) return 'named';
  return body.length === 2 && body.every((r) => r.name === '') ? 'numbered' : '?';
}
function textShape(text) {
  if (/1\)110, 2\)170 · Total 280/.test(text)) return 'compact';
  if (/Rice/.test(text)) return 'normal';
  if (/^1\. ₹110$/m.test(text)) return 'normal-hidden';
  if (/— = ₹110/.test(text)) return 'normal';
  return '?';
}
/** The slip expected for a layout: a price-only bill has no names to show either way. */
function slipFor(want, lines) {
  if (want === 'compact') return 'compact';
  if (want === 'normal-hidden' || lines === PRICE_ONLY) return 'numbered';
  return 'named';
}
function receiptStyleRules() {
  console.log('\nReceipt style: the six cases (receiptLayout)');
  const base = shared.DEFAULT_SETTINGS;
  check('isPriceOnly: prices only', shared.isPriceOnly({ lines: PRICE_ONLY }));
  check('isPriceOnly: a name is a description', !shared.isPriceOnly({ lines: WITH_DESC }));
  check('isPriceOnly: handwriting is a description',
    !shared.isPriceOnly({ lines: [{ ...PRICE_ONLY[0], ink: INK }] }));
  check('isPriceOnly: a zero price is not', !shared.isPriceOnly({ lines: [{ ...PRICE_ONLY[0], rate: 0 }] }));
  check('isPriceOnly: an empty bill is not', !shared.isPriceOnly({ lines: [] }));
  check('isPriceOnly: still answers for one line', shared.isPriceOnly(PRICE_ONLY[0]));
  for (const [label, style, lines, hide, want] of SIX) {
    const settings = { ...base, receiptStyle: style };
    const bill = sixBill(lines, hide);
    eq(label + ': receiptLayout', shared.receiptLayout(bill, settings), want);
    eq(label + ': print', slipShape(shared.buildReceipt(bill, settings)), slipFor(want, lines));
    // A reprint is the saved bill through the same builder, with the shop's settings of today.
    const saved = JSON.parse(JSON.stringify(bill));
    eq(label + ': print again', slipShape(shared.buildReceipt(saved, settings)), slipFor(want, lines));
    const wa = shared.billAsText({ ...saved, receiptStyle: style }, 'Shop', L6);
    eq(label + ': WhatsApp', textShape(wa), want, wa);
    // History's on-screen view: always the normal layout, whatever the style.
    const view = slipShape(shared.buildReceipt(saved, shared.historyViewSettings(settings)));
    eq(label + ': History screen is normal', view, slipFor(hide && lines !== PRICE_ONLY ? 'normal-hidden' : 'normal', lines));
  }
  eq('Normal, price-only, hide on: still normal', shared.receiptLayout(sixBill(PRICE_ONLY, true), { receiptStyle: 'normal' }), 'normal');
  eq('Compact, price-only, hide off (an old bill): compact', shared.receiptLayout(sixBill(PRICE_ONLY, false), { receiptStyle: 'compact' }), 'compact');

  console.log('\nAuto hide on the bill screen (shouldAutoHide)');
  const blank = { itemId: 'z', nameKn: '', nameEn: '', qty: 1, rate: 0 };
  check('Compact + price-only: turns on', shared.shouldAutoHide([...PRICE_ONLY, blank], { receiptStyle: 'compact' }));
  check('Compact + a description: does not', !shared.shouldAutoHide(WITH_DESC, { receiptStyle: 'compact' }));
  check('Normal + price-only: does not', !shared.shouldAutoHide(PRICE_ONLY, { receiptStyle: 'normal' }));
  check('an empty bill: does not', !shared.shouldAutoHide([blank], { receiptStyle: 'compact' }));

  console.log('\nThe old hiddenReceipt setting migrates');
  eq('list -> normal', shared.migrateSettings({ hiddenReceipt: 'list' }).receiptStyle, 'normal');
  eq('compact -> compact', shared.migrateSettings({ hiddenReceipt: 'compact' }).receiptStyle, 'compact');
  eq('absent -> normal', shared.migrateSettings({}).receiptStyle, 'normal');
  eq('the new field wins', shared.migrateSettings({ hiddenReceipt: 'compact', receiptStyle: 'normal' }).receiptStyle, 'normal');
  check('the old field is dropped', !('hiddenReceipt' in shared.migrateSettings({ hiddenReceipt: 'compact' })));
  eq('receiptLayout reads the old field too',
    shared.receiptLayout(sixBill(WITH_DESC, true), { hiddenReceipt: 'compact' }), 'compact');
  eq('billAsText accepts the old field',
    textShape(shared.billAsText({ ...sixBill(WITH_DESC, true), hiddenReceipt: 'compact' }, 'Shop', L6)), 'compact');
}

function perItemRounding() {
  console.log('\nRounding each item, not the total (roundLine)');
  eq('110.04 to 110 on a step of 1', shared.roundLine(110.04, 1), 110);
  eq('110.5 up to 111', shared.roundLine(110.5, 1), 111);
  eq('112.5 to 115 on a step of 5', shared.roundLine(112.5, 5), 115);
  eq('112.49 to 110 on a step of 5', shared.roundLine(112.49, 5), 110);
  eq('115 to 120 on a step of 10', shared.roundLine(115, 10), 120);
  eq('114.99 to 110 on a step of 10', shared.roundLine(114.99, 10), 110);
  eq('step 0 leaves it to the paisa', shared.roundLine(110.04, 0), 110.04);
  eq('a slab line, 12 at 9.17, shows 110', shared.roundedLineAmount(12, 9.17, 1), 110);
  const rate = shared.roundedRate(12, 9.17, 1);
  eq('and the rate saved makes qty x rate come to 110', shared.lineAmount(12, rate), 110);
  eq('a round line keeps its rate', shared.roundedRate(2, 50, 5), 50);
  eq('step 0 keeps the rate', shared.roundedRate(12, 9.17, 0), 9.17);
  const lines = [{ itemId: 'a', nameKn: '', nameEn: '', qty: 12, rate: 9.17 }, { itemId: 'b', nameKn: '', nameEn: '', qty: 1, rate: 33.4 }];
  eq('the bill total is the sum of the rounded lines', shared.billTotal(shared.roundLines(lines, 1)), 143);
  eq('roundLines with step 0 changes nothing', shared.roundLines(lines, 0), lines);

  console.log('\nThe Round off line');
  const settings = { ...shared.DEFAULT_SETTINGS };
  const base = { no: 1, at: '2026-10-11T10:00:00.000Z', paid: 110, balance: 0, showBalance: false,
    lines: [{ itemId: 'a', nameKn: 'Soap', nameEn: 'Soap', qty: 1, rate: 110 }] };
  const isRound = (r) => r.t === 'kv' && r.left === shared.EN_RECEIPT_LABELS.roundOff;
  check('a new bill (no roundOff) prints no Round off line',
    !shared.buildReceipt({ ...base, total: 110, roundTo: 1 }, settings).rows.some(isRound));
  check('an old bill with a roundOff still prints it',
    shared.buildReceipt({ ...base, total: 110, roundOff: -0.04 }, settings).rows.some(isRound));
}

/*
 * The bill screens, read as source: the per-line eye is gone, and Enter in an item name goes
 * to that line's quantity through a focus wish that waits for the box, never to the price.
 */
function screens() {
  console.log('\nThe bill screens');
  const mobile = fs.readFileSync(path.join(ROOT, 'mobile', 'src', 'screens', 'BillScreen.tsx'), 'utf8');
  const web = fs.readFileSync(path.join(ROOT, 'client', 'src', 'pages', 'BillPage.tsx'), 'utf8');
  for (const [name, src] of [['tablet', mobile], ['web', web]]) {
    check(name + ': no per-line eye', !src.includes('setLineHidden') && !src.includes('bill.hideLine'));
    // Build 115: the one 👁️ is the whole bill's "hide item descriptions" switch.
    check(name + ': the eye hides the whole bill\'s descriptions', /shop\.setHideNames\(!shop\.hideNames\)[\s\S]{0,400}👁/.test(src));
    check(name + ': Enter on a picked name goes to the next line\'s name', /pickBest\(index, line, typed\)\.then\(\(\) => goToNextName\(index\)\)/.test(src));
    check(name + ': an already matched name too', /stock\.close\(\); goToNextName\(index\); return; \}\s*clearTyped/.test(src));
    {
      const at = src.indexOf('const submitName');
      check(name + ': Enter no longer goes to the quantity', !src.slice(at, at + 700).includes('goToQty'));
    }
    check(name + ': an unpriced line shows an empty quantity, "1" as its hint, a typed one stays (build 115)',
      src.includes("value={qtyText[line.itemId] ?? (line.rate > 0 || line.qty !== 1 ? String(line.qty) : '')}") && src.includes('placeholder="1"'));
    check(name + ': F4 goes to the top typed line showing', /nameShortcutLine\(rowBoxes\(\)/.test(src) && /lineHasInk\(cart\[i\]!\)/.test(src));
    check(name + ': F5-F8 ignore the cursor\'s line', /shortcutLine\(rowBoxes\(\), /.test(src) && !/shortcutLine\(\s*cursorAt/.test(src));
    check(name + ': no straight jump to the price from a name', !/submitName[\s\S]{0,600}prices\.current/.test((() => { const lf = src.replace(/\r\n/g, '\n'); const at = lf.indexOf('const submitName'); return lf.slice(at, lf.indexOf('\n  };', at)); })()));
  }
  check('tablet: the quantity focus waits for the box', /kind === 'qty' \? qtys\.current\[target\]/.test(mobile));
  check('web: the quantity focus waits for the box', /wantQty\.current = id/.test(web) && /const field = qtys\.current\[id\]/.test(web));
  check('tablet: a hardware Enter is handled once, by the focused box', /hwEnter\.current\(\)/.test(mobile) && /firstSubmit\('name:'/.test(mobile));
  {
    const fs2 = require('node:fs');
    const path2 = require('node:path');
    for (const p of ['client/src/lib/useShop.tsx', 'mobile/src/lib/useShop.tsx']) {
      const src = fs2.readFileSync(path2.join(__dirname, '..', p), 'utf8');
      check(p + ': a quotation\'s ticks stay on the bill made from it', !src.includes('given: _g'));
    }
    check('web: Enter in a rate goes to the next line\'s item box', /stock-rate[\s\S]{0,1200}goToNextName\(index\)/.test(web));
    check('tablet: Enter in a rate goes to the next line\'s item box', /const submitRate[\s\S]{0,300}goToNextName\(index\)/.test(mobile));
  }
  // Name, quantity, rate (build 90) and price.
  check('tablet: the bill boxes claim Enter natively', (mobile.match(/setTakeEnter\(true\)/g) || []).length === 4
    && (mobile.match(/setTakeEnter\(false\)/g) || []).length >= 4);
  check('web: a held Enter does not repeat the pick', /e\.repeat/.test(web));
  const plugin = fs.readFileSync(path.join(ROOT, 'mobile', 'plugins', 'withStylus.js'), 'utf8');
  check('native: Enter is used up while a bill box owns it', /fun setTakeEnter/.test(plugin) && /if \(!takeEnter\) \{/.test(plugin));
  check('native: Enter reaches JavaScript once per press', /ev\.repeatCount == 0\) instance\?\.emitKey\(key\)\r?\n        return true/.test(plugin));
}

/** A price typed on a line whose rate is known says how many come for it (build 97). */
function priceTellsQty() {
  console.log('\nA price tells the quantity');
  const q = (total, known, unit, step) => JSON.stringify(shared.qtyForPrice(total, known, unit, step));
  eq('110 of a 10-rupee soap is 11 pc', q(110, { rate: 10 }, 'pc', 1), JSON.stringify({ qty: 11, at: 10, rate: 10, over: 0 }));
  {
    const r = shared.qtyForPrice(115, { rate: 10 }, 'pc', 1);
    eq('115 is 11 pc and 5 over, never half a soap', [r.qty, r.over].join(), '11,5');
    eq('and the price stays 115', shared.roundedLineAmount(r.qty, r.rate, 1), 115);
  }
  eq('not even one comes: no quantity is made up', shared.qtyForPrice(5, { rate: 10 }, 'pc', 1), null);
  eq('a line with no unit counts whole ones', shared.qtyForPrice(110, { rate: 10 }, undefined, 0).qty, 11);
  const soap = { rate: 10, basePrice: 10, slabs: [{ minQty: 12, rate: 9 }] };
  eq('108 with 12 and over at 9 is 12', [shared.qtyForPrice(108, soap, 'pc', 1).qty, shared.qtyForPrice(108, soap, 'pc', 1).rate].join(), '12,9');
  eq('100 is still 10: the range is not reached', [shared.qtyForPrice(100, soap, 'pc', 1).qty, shared.qtyForPrice(100, soap, 'pc', 1).rate].join(), '10,10');
  {
    const r = shared.qtyForPrice(100, { rate: 55 }, 'Kg', 1);
    eq('100 of sugar at 55 a kg is 1.818 kg, at its own rate', [r.qty, r.rate].join(), '1.818,55');
    const exact = shared.qtyForPrice(100, { rate: 55 }, 'Kg', 0);
    eq('without rounding, the price still comes to 100', shared.lineAmount(exact.qty, exact.rate), 100);
  }
  eq('50 of sugar in grams is whole grams', shared.qtyForPrice(50, { rate: 0.055 }, 'gm', 1).qty, 909);
  eq('no rate known: nothing', shared.qtyForPrice(110, { rate: 0 }, 'pc', 1), null);
  eq('0.3 at 0.1 is 3, whatever floating point says', shared.qtyForPrice(0.3, { rate: 0.1 }, 'pc', 0).qty, 3);
  eq('12 for the same 110 is 9.17 each', shared.rateText(shared.rateForTotal(110, 12)), '9.167');
  eq('an untouched line may be set', shared.qtyUntouched(undefined, 1), true);
  eq('one the price already set may be set again', shared.qtyUntouched({ auto: true }, 11), true);
  eq('a quantity typed by hand is left alone', shared.qtyUntouched({ qtyByHand: true, auto: true }, 12), false);
  eq('a line that came with 5 on it is left alone (app reopened)', shared.qtyUntouched(undefined, 5), false);
  const hooks = ['client', 'mobile'].map((a) => fs.readFileSync(path.join(ROOT, a, 'src', 'lib', 'useStockSuggest.ts'), 'utf8').replace(/\r\n/g, '\n'));
  check('the two copies of useStockSuggest are the same',
    hooks[0].replace(/^ \* The (web|tablet) app keeps.*$/m, '') === hooks[1].replace(/^ \* The (web|tablet) app keeps.*$/m, ''));
  for (const [name, f] of [['tablet', 'mobile/src/screens/BillScreen.tsx'], ['web', 'client/src/pages/BillPage.tsx']]) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    check(name + ': a typed line\'s price can say the quantity; a written one\'s never',
      /if \(isTyping\(line\)\) stock\.onPriceTyped\(/.test(src) && /else if \(parsed\.ok && !empty\) shop\.setLineTotal\(/.test(src));
    check(name + ': a rate typed after a price too', /stock\.onLineRate\(index, line, parsed\.value\)/.test(src));
    check(name + ': and the line says so', /stock\.noteFor\(line\)/.test(src) && /bill\.qtyForPrice/.test(src));
  }
  check('a saved bill being edited, or a quotation being billed, keeps its quantities', hooks.every((h) =>
    /filledHere\.current\.has\(line\.itemId\) \|\| !\(shop\.editing \|\| shop\.fromQuotation != null\)/.test(h)
    && (h.match(/mayCount\(line\)/g) || []).length === 2));
  check('a slow stock never holds Enter', hooks.every((h) => /Promise\.race\(\[pickWhenFound\(/.test(h)));
}

/** What keeps the tablet from freezing, closing or locking (build 97). */
function steady() {
  console.log('\nThe tablet stays up');
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  const plugin = require(path.join(ROOT, 'mobile', 'plugins', 'withStylus.js'));
  check('a scanner connecting is handled in place', ['navigation', 'touchscreen', 'keyboard', 'keyboardHidden'].every((c) => plugin.CONFIG_CHANGES.includes(c)));
  const one = plugin.patchManifest('<manifest><application><activity android:name=".MainActivity" android:configChanges="keyboard|uiMode" android:exported="true">');
  check('the manifest keeps what it had and gains the rest', /android:configChanges="keyboard\|uiMode\|[^"]*navigation[^"]*"/.test(one) && one.includes('android:exported="true"'));
  check('running it twice changes nothing', plugin.patchManifest(one) === one);
  check('the build brings an older android folder up to date', /refreshAndroid\(process\.cwd\(\)/.test(rd('mobile/build-apk.sh')));
  const manifest = path.join(ROOT, 'mobile', 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
  if (fs.existsSync(manifest)) {
    const xml = fs.readFileSync(manifest, 'utf8');
    check('and this folder is', plugin.patchManifest(xml) === xml);
  }
  const kt = plugin.moduleSource('com.shridhar.billing');
  check('a slip is written off the thread the screens are drawn on', /fun printWrite\(/.test(kt) && /printThreads\.execute \{\n      try \{\n        connection\.write/.test(kt));
  check('found by name: the library has no annotation to find it by', kt.includes('ctx.getNativeModule("RNBluetoothClassic") as? RNBluetoothClassicModule'));
  check('and given up on after a while', /printClock\.postDelayed\(late, timeoutMs\.toLong\(\)\)/.test(kt) && kt.includes('promise.reject("PRINT_TIMEOUT"'));
  const app = rd('mobile/App.tsx');
  check('hidden tabs are not redrawn for every key', ['customers', 'history', 'settings'].every((k) => app.includes("<StillTab active={tab === '" + k + "'} front={app === 'billing'}>"))
    && ['CustomersScreen', 'HistoryScreen', 'SettingsScreen'].every((s) => app.includes('= memo(' + s + ')')));
  const pad = rd('mobile/src/components/InkPad.tsx');
  check('nor every written line', /export const InkPad = memo\(InkPadBase, sameStrip\)/.test(pad));
  const bill = rd('mobile/src/screens/BillScreen.tsx');
  check('a strip knows its line and place, so it never writes on another', /slot=\{line\.itemId \+ '#' \+ index\}/.test(bill));
  check('a dead receipt page is replaced', /onRenderProcessGone/.test(rd('mobile/src/print/RasterBridge.tsx')));
  check('and a dead stock page', /onRenderProcessGone/.test(rd('mobile/src/screens/StockScreen.tsx')));
}

/** A quotation changed in place keeps its number (build 98). */
function quotationEdits() {
  console.log('\nChanging a quotation in place');
  const blank = shared.emptyDraft('t1');
  const kept = shared.reviveDraft({ ...blank, kind: 'quotation', editsQuotation: 5 });
  eq('a tab changing quotation 5 is still that after the app reopens', kept.editsQuotation, 5);
  eq('a bill tab never carries it', shared.reviveDraft({ ...blank, editsQuotation: 5 }).editsQuotation, undefined);
  eq('nor junk', shared.reviveDraft({ ...blank, kind: 'quotation', editsQuotation: 'x' }).editsQuotation, undefined);
  const q = { no: 5, at: '2026-12-01T05:00:00.000Z', lines: [{ itemId: 'a', nameKn: '', nameEn: 'Rice', qty: 1, rate: 60 }], total: 60, status: 'open', note: '', rev: 3, editedAt: '2026-12-03T06:30:00.000Z' };
  const b = shared.quotationAsBill(q);
  check('printed as a quotation, dated the day it was changed', b.kind === 'quotation' && b.at === q.editedAt && b.rev === 3);
  eq('one never changed keeps its own date', shared.quotationAsBill({ ...q, rev: undefined, editedAt: undefined }).at, q.at);
  for (const app of ['mobile', 'client']) {
    const shop = fs.readFileSync(path.join(ROOT, app, 'src', 'lib', 'useShop.tsx'), 'utf8').replace(/\r\n/g, '\n');
    check(app + ': Save on a quotation being changed updates it, never makes another',
      /if \(active\.editsQuotation\) \{[\s\S]{0,400}api\.updateQuotation\(active\.editsQuotation, changes\)[\s\S]{0,200}\} else \{[\s\S]{0,120}api\.createQuotation\(payload\)/.test(shop));
    check(app + ': Edit opens it as a quotation, once', /kind: 'quotation',\n\s+editsQuotation: full\.no/.test(shop) && /d\.kind === 'quotation' && d\.editsQuotation === q\.no/.test(shop));
    check(app + ': turned into a bill, it is the bill made from it', /return editsQuotation \? \{ \.\.\.rest, fromQuotation: editsQuotation \} : rest;/.test(shop));
    const screen = fs.readFileSync(path.join(ROOT, app, 'src', app === 'mobile' ? 'screens/BillScreen.tsx' : 'pages/BillPage.tsx'), 'utf8');
    check(app + ': the note after a save stays when the save closed its tab', /if \(Date\.now\(\) - savedAt\.current < 2000\) return;/.test(screen) && /savedAt\.current = Date\.now\(\)/.test(screen));
    const dialog = fs.readFileSync(path.join(ROOT, app, 'src', 'components', 'QuotationDialog.tsx'), 'utf8');
    check(app + ': the quotation dialog offers Edit', /shop\.editQuotation\(q\)/.test(dialog) && /t\('hist\.editQuote'\)/.test(dialog));
  }
}

/** Build 101: the shop's list after APK 100. */
function build101() {
  console.log('\nBuild 101');
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  const bill = rd('mobile/src/screens/BillScreen.tsx');
  const web = rd('client/src/pages/BillPage.tsx');
  check('tablet: a scan typed into a quantity, rate or price box is taken out and scanned',
    ['scanFromBox(id, qtyText[id])', 'scanFromBox(id, rateBox[id])', 'scanFromBox(line.itemId, priceText[line.itemId])'].every((x) => bill.includes(x)));
  check('and the line goes back to how it was when the box got the cursor', (bill.match(/snapLine\(line\)/g) || []).length === 3);
  check('tablet: the price box is light red until there is a price', bill.includes('!blank && !(line.rate > 0) && !(priceText[line.itemId] ?? \'\').trim() && styles.priceMissing'));
  check('web: the same', web.includes("' price-missing'"));
  check('tablet: a long name in the suggestions goes on to more lines', bill.includes('<Text style={styles.stockName} numberOfLines={3}>'));
  check('both: the cost under the line, when stock has it', bill.includes("t('bill.cost'") && web.includes("t('bill.cost'"));
  check('build 102: for the line\'s quantity (10 kg at 40.40 is 404)', [bill, web].every((s) => s.includes('money(round2(stock.costFor(line)! * (line.qty > 0 ? line.qty : 1)))')));
  check('build 102: not in the suggestions', !bill.includes("t('bill.costs')"));
  const stock = rd('mobile/src/screens/StockScreen.tsx');
  check('stock tab: the app\'s own writing strip is still there, behind its switch (build 105)', /PEN_FIELDS/.test(stock) && stock.includes("e.pointerType === 'pen'") && stock.includes('REPORT_SESSION + TRACK_FOCUS + ONLINE_REFRESH + KEEP_IN_VIEW + PEN_FIELDS'));
  check('build 102: every box in use shows the strip; the tablet\'s own pen reading decides the cursor',
    stock.includes("if (!writable(el)) return;") && stock.includes('await msSinceStylus()') && stock.includes('autoFocus={penField.pen}'));
  check('its labels keep their spaces (the pattern survives the template)', stock.includes("replace(/\\\\s+/g, ' ')"));
  check('Done never reopens it', /lastPen = 0;\n    cur = null;\n    try \{ el\.focus/.test(stock));
  // Build 110: 3 s after the slip is the 'now' mode now; the default holds it while the app is in front.
  eq('the printer is let go a few seconds after the slip, in "now"', /const holdMs = \{ now: 3000, minute: 60_000, leave: 5 \* 60_000/.test(rd('mobile/src/print/bluetooth.ts')), true);
  eq('an old balance is counted from the payments', shared.oldBalanceOf([{ amount: -750, kind: 'oldBalance' }, { amount: 300 }, { amount: -100, kind: 'oldBalance', cancelled: true }]), 750);
}

/** Calculator billing (build 102): the shop's old "Sales" app on the bill screen. */
function calcBilling() {
  console.log('\nCalculator billing');
  const T = (s) => JSON.stringify(shared.calcTerm(s));
  eq('56 is one at 56', T('56'), JSON.stringify({ rate: 56, qty: 1 }));
  eq('2x1 is 2 each, one of them', T('2x1'), JSON.stringify({ rate: 2, qty: 1 }));
  eq('2×3 and 2*3 are 2 each, three of them', [T('2×3'), T('2*3')], [JSON.stringify({ rate: 2, qty: 3 }), JSON.stringify({ rate: 2, qty: 3 })]);
  eq('a sum is worked out: 100-10 is 90', T('100-10'), JSON.stringify({ rate: 90, qty: 1 }));
  eq('200-10% is 180', T('200-10%'), JSON.stringify({ rate: 180, qty: 1 }));
  eq('45÷3 is 15', T('45÷3'), JSON.stringify({ rate: 15, qty: 1 }));
  eq('half a kilo at 60: 60x0.5', T('60x0.5'), JSON.stringify({ rate: 60, qty: 0.5 }));
  eq('nothing, or not a price yet, is no item', [shared.calcTerm(''), shared.calcTerm('56x'), shared.calcTerm('0'), shared.calcTerm('10-20')], [null, null, null, null]);
  eq('the shop\'s screenshot: 56+23+63+52+2x1 is 196', ['56', '23', '63', '52', '2x1'].map((s) => shared.calcTerm(s)).reduce((n, l) => n + l.rate * l.qty, 0), 196);
  eq('a line goes back to its term', [shared.calcTermText({ rate: 56, qty: 1 }), shared.calcTermText({ rate: 2, qty: 3 }), shared.calcTermText({ rate: 60, qty: 0.5 })], ['56', '2x3', '60x0.5']);
  eq('the top line shows the items and the one being typed', shared.calcShown(['56', '2x3'], '4'), '56+2×3+4');
  // Build 104: the item on its line while it is typed -- the rate first, the quantity after ×.
  const typing = (s) => JSON.stringify(shared.calcTyping(s));
  eq('typing 56: 56 in the rate box, one of it', typing('56'), JSON.stringify({ rate: 56, qty: 1 }));
  eq('56× still 56 (the sign waits for its number)', [typing('56x'), typing('56×'), typing('56-')], [typing('56'), typing('56'), typing('56')]);
  eq('56×3: the quantity box goes to 3', typing('56x3'), JSON.stringify({ rate: 56, qty: 3 }));
  eq('a sum so far is its answer: 100-10 is 90', typing('100-10'), JSON.stringify({ rate: 90, qty: 1 }));
  eq('nothing typed, or no price yet, is no line', [shared.calcTyping(''), shared.calcTyping('x'), shared.calcTyping('10-20')], [null, null, null]);
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const app of ['mobile', 'client']) {
    const shop = rd(app + '/src/lib/useShop.tsx').replace(/\r\n/g, '\n');
    check(app + ': a keypad line goes above the blank line at the foot', shop.includes('return last && !lineHasSomething(last) ? [...prev.slice(0, -1), line, last] : [...prev, line];'));
  }
  const padProps = 'terms={calcDone.map(calcTermOf)} total={shop.cartTotal} onAdd={calcAdd} onUndo={calcUndo}';
  const padPrint = 'onPrint={() => setCalcPrintAsk((n) => n + 1)} printing={printer.busy || saving} t={t}';
  for (const [app, file] of [['tablet', 'mobile/src/screens/BillScreen.tsx'], ['web', 'client/src/pages/BillPage.tsx']]) {
    const src = rd(file);
    check(app + ': the keypad under the bill, switched on beside Writing/Typing', src.includes(padProps) && src.includes(padPrint));
    check(app + ': every key puts the item being typed on its line, by the same id until +',
      src.includes('const got = calcTyping(text);') && src.includes("const id = live?.id ?? nextLineId('calc');")
      && src.includes('onType={calcType} onLeave={calcLeave}'));
    check(app + ': + leaves the typed line where it is and starts the next',
      src.includes("const id = calcLive.current?.id ?? nextLineId('calc');\n    setLive(null);"));
    check(app + ': saved or taken off while typed, the keypad starts afresh', src.includes('key={calcPadKey}')
      && src.includes('if (live && !shop.cart.some((l) => l.itemId === live.id)) {'));
    // Build 111: the bill on screen first, Print bill at its foot.
    check(app + ': its print key shows the bill after the render that has the item it just added',
      src.includes('if (calcPrintAsk === 0 || !hasSomething || printer.busy || saving) return;\n    // The bill on screen first, Print at its foot (build 111).\n    setPreview(draft());'));
  }
  // Build 103: the shop's drawing. AC C ÷ 🖨 / 7 8 9 − / 4 5 6 × / 1 2 3 and 0 = . beside a tall +.
  const tab = rd('mobile/src/components/CalcPad.tsx');
  check('tablet keypad: laid out as the shop drew it',
    tab.includes("['AC', 'C', '÷', PRINT],\n    ['7', '8', '9', '−'],\n    ['4', '5', '6', '×'],")
    && tab.includes("['1', '2', '3'],\n    ['0', '=', '.'],") && tab.includes("{key('+', true)}"));
  const web = rd('client/src/components/CalcPad.tsx');
  check('web keypad: the same, with + two rows tall',
    web.includes("'AC', 'C', '÷', PRINT,\n    '7', '8', '9', '−',\n    '4', '5', '6', '×',\n    '1', '2', '3', '+',\n    '0', '=', '.',")
    && rd('client/src/styles.css').includes('.calc-pad-key.tall { grid-row: span 2;'));
  check('build 104: the keys about 60% of the width, in the middle, as drawn',
    tab.includes("keys: { width: '60%', minWidth: 300, maxWidth: '100%', alignSelf: 'center', gap: 6 },")
    && rd('client/src/styles.css').includes('.calc-pad-keys { display: grid; grid-template-columns: repeat(4, 1fr); gap: 6px; width: 60%;'));
  for (const app of ['mobile', 'client']) {
    const shop = rd(app + '/src/lib/useShop.tsx');
    check(app + ': a keypad line already on the bill is updated, not added twice',
      shop.includes('const at = prev.findIndex((l) => l.itemId === id);') && shop.includes('next[at] = { ...old, rate, qty };'));
  }
  for (const [app, src] of [['tablet', tab], ['web', web]]) {
    check(app + ': each change to the box goes to the bill, and leaving keeps a half-typed item',
      src.includes('    onType(v);\n') && src.includes('useEffect(() => () => leave.current(), []);'));
    check(app + ': 🖨 puts what is typed on the bill first, and prints only if it was a price',
      src.includes('if (k === PRINT) {\n      if (printing) return;\n      if (commit()) onPrint();'));
    check(app + ': no % or 00 keys any more', !/'%', '÷'|'00'/.test(src));
  }
}

function paymentSlips() {
  console.log('\nPayment slips (build 102)');
  const settings = {
    shopName: 'Shridhar Kirani Stores', footer: 'Thank you, Visit again!', paper: '58mm', language: 'en',
    showRate: false, inactiveAfterDays: 30,
  };
  const en = shared.receiptLabelsFor('en');
  const slip = {
    amount: 500, at: '2026-12-09T10:30:00.000Z', note: 'Cash',
    customer: { name: 'Ramesh', phone: '9886012345' }, balance: 1200,
  };
  const doc = shared.buildPaymentReceipt(slip, settings, en);
  const said = doc.rows.map((r) => (r.t === 'center' ? r.text : r.t === 'kv' ? r.left + '|' + r.right : r.t));
  eq('the shop, then PAYMENT RECEIPT, then the time', said.slice(0, 2), ['Shridhar Kirani Stores', 'PAYMENT RECEIPT']);
  check('the time it came in', said.includes(shared.stamp(slip.at)));
  check('who paid: name and phone on one line', said.includes('Ramesh|9886012345'));
  check('what came in, large and bold', doc.rows.some((r) => r.t === 'kv' && r.left === 'Received' && r.right === '500' && r.bold === true && r.size === 30));
  check('what is left after it (build 107)', said.includes('Balance|1200'));
  check('and the old balance before it, above what came in', said.indexOf('Old bal.|1700') >= 0 && said.indexOf('Old bal.|1700') < said.indexOf('Received|500'));
  const told = shared.buildPaymentReceipt({ ...slip, before: 11255, amount: 7000, balance: 4255 }, settings, en)
    .rows.filter((r) => r.t === 'kv').map((r) => r.left + '|' + r.right);
  check('the shop\'s own case: 11255, paid 7000, leaves 4255', told.join() === 'Ramesh|9886012345,Old bal.|11255,Received|7000,Balance|4255', told.join());
  // A bill of 5396 came after the payment: the slip still says what was left that day.
  eq('the balance after a payment is worked back past later bills',
    shared.balanceAsOf(9651, [{ at: '2026-12-10T05:00:00Z', total: 5396, paid: 0 }], [{ at: '2026-12-08T14:22:00Z', amount: 7000 }], '2026-12-08T14:22:00Z'), 4255);
  check('the remarks', said.includes('Note: Cash'));
  check('the shop footer at the foot', said[said.length - 2] === 'Thank you, Visit again!');
  check('the paper width is the shop\'s roll', doc.width === shared.paperProfile('58mm').dots);
  const held = shared.buildPaymentReceipt({ ...slip, balance: -150, note: '' }, settings, en)
    .rows.map((r) => (r.t === 'kv' ? r.left + '|' + r.right : r.t === 'center' ? r.text : r.t));
  check('money held for them reads as Advance', held.includes('Advance|150') && !held.some((s) => String(s).startsWith('Note')));
  const unknown = shared.buildPaymentReceipt({ ...slip, balance: undefined }, settings, en).rows;
  check('no balance known: no balance line', !unknown.some((r) => r.t === 'kv' && (r.left === 'Balance' || r.left === 'Old bal.' || r.left === 'Advance')));
  check('a typed English slip goes as the printer\'s own text', shared.receiptAsText(doc) !== null);
  const kn = shared.buildPaymentReceipt({ ...slip, customer: { name: 'Ramesh', nameKn: 'ರಮೇಶ್', phone: '' } },
    { ...settings, language: 'kn' }, shared.receiptLabelsFor('kn'));
  const knSaid = kn.rows.map((r) => (r.t === 'center' ? r.text : r.t === 'kv' ? r.left + '|' + r.right : r.t));
  check('in Kannada: its heading, the name in Kannada, what came in',
    knSaid.includes('ಪಾವತಿ ರಸೀದಿ') && knSaid.includes('ಹೆಸರು|ರಮೇಶ್') && knSaid.includes('ಪಡೆದ ಹಣ|500') && knSaid.includes('ಹಳೆ ಬಾಕಿ|1700') && knSaid.includes('ಬಾಕಿ|1200'),
    JSON.stringify(knSaid));
  const text = shared.paymentAsText(slip, 'Shridhar Kirani Stores', en);
  check('as text for WhatsApp from the website',
    text.startsWith('Shridhar Kirani Stores\nPAYMENT RECEIPT · ') && text.includes('\nRamesh\nOld bal.: ₹1,700\nReceived: ₹500\nBalance: ₹1,200\nNote: Cash'), text);
  eq('the shared picture\'s file name', shared.paymentSlipName({ amount: 500, at: '2026-12-09T10:30:00' }), 'payment-2026-12-09-500.png');
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  for (const [app, file] of [['tablet', 'mobile/src/screens/CustomersScreen.tsx'], ['web', 'client/src/pages/CustomersPage.tsx']]) {
    const src = rd(file);
    check(app + ': the slip comes up as soon as a payment is taken', src.includes('setSlip({ payment: taken, saved: true, done: null, error: null });'));
    check(app + ': tapping a payment opens its slip; an old balance still asks to remove it',
      src.includes("p.kind === 'oldBalance' || p.cancelled") && src.includes('setSlip({ payment: p, saved: false, done: null, error: null })'));
    check(app + ': print and share from the slip', src.includes('printer.printPayment(slipOf(') && src.includes('printer.sharePayment(slipOf('));
  }
  check('tablet: WhatsApp sends the slip\'s picture to the customer\'s chat', rd('mobile/src/screens/CustomersScreen.tsx').includes('printer.whatsappPayment(slipOf(slip.payment), shop.settings, whatsappNumber(open.customer))'));
  check('web: WhatsApp opens their chat with the slip as text', rd('client/src/pages/CustomersPage.tsx').includes("window.open('https://wa.me/' + whatsappNumber(open.customer) + '?text=' + encodeURIComponent(text)"));
}

/* Build 105: Update balance, dates by touch, Paid 0, the calculator per bill, QR cards, the camera. */
function build105() {
  console.log('\nBuild 105');
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  // Update balance: owes 290; set 500 adds 210, set 90 records 200 paid.
  const now = new Date().toISOString();
  eq('case 1: owes 290, set 500 -> 210 added', shared.balanceStep(290, 500), { before: 290, change: 210 });
  eq('case 2: owes 290, set 90 -> 200 paid', shared.balanceStep(290, 90), { before: 290, change: -200 });
  eq('the same figure changes nothing', shared.balanceStep(290, 290).change, 0);
  const picked = new Date(2026, 11, 1, 18, 30).toISOString();
  eq('a past minute is recorded at its end, after the rest of that minute',
    new Date(shared.setBalanceAt(picked, new Date(2026, 11, 13))).getSeconds(), 59);
  const mid = new Date(2026, 11, 13, 9, 15, 20);
  eq('the minute still going on is recorded now', shared.setBalanceAt(new Date(2026, 11, 13, 9, 15).toISOString(), mid), mid.toISOString());
  eq('the total balance as typed', [shared.parseBalance('500'), shared.parseBalance('₹1,250.50'), shared.parseBalance('-75'), shared.parseBalance('5x')], [500, 1250.5, -75, null]);
  for (const [app, file] of [['tablet', 'mobile/src/screens/CustomersScreen.tsx'], ['web', 'client/src/pages/CustomersPage.tsx']]) {
    const src = rd(file);
    check(app + ': Update balance replaces Add old balance', src.includes("t('pay.setAdd')") && !src.includes("t('pay.oldAdd')") && src.includes('api.setBalance('));
    check(app + ': a balance that went down shows its payment slip', src.includes("done.payment.kind !== 'oldBalance'"));
    check(app + ': the dialog says what will happen first', src.includes("t('pay.setAdds'") && src.includes("t('pay.setPays'"));
    check(app + ': a QR card to print and share', src.includes('printer.printCard(open.customer') && src.includes('printer.shareCard(open.customer'));
  }
  check('tablet: dates by calendar and clock', rd('mobile/src/screens/CustomersScreen.tsx').includes('<DateTimeField')
    && rd('mobile/src/screens/BillScreen.tsx').includes('<DateTimeField'));
  check('web: the browser\'s own date and time picker', rd('client/src/pages/CustomersPage.tsx').includes('type="datetime-local"')
    && rd('client/src/pages/BillPage.tsx').includes('type="datetime-local"'));
  check('the picker writes what payments already read', shared.parseLocalInput('2026-12-01T18:30') != null && shared.parseDayInput('2026-12-01 18:30') != null);
  // Paid 0 for a customer; walk-in stays in full.
  for (const [app, file] of [['tablet', 'mobile/src/screens/BillScreen.tsx'], ['web', 'client/src/pages/BillPage.tsx']]) {
    const src = rd(file);
    check(app + ': the calculator is the bill\'s, not the device\'s', src.includes('const calcOn = shop.calcOn;') && !src.includes('CALC_BILL_KEY'));
    check(app + ': the keypad\'s item is kept in sight', src.includes('calcFollow.current = id;'));
    check(app + ': a customer\'s QR card scanned puts them on the bill', src.includes('customerIdFromScan(code)') && src.includes('shop.setCustomer(got.customer)'));
  }
  for (const f of ['mobile/src/lib/useShop.tsx', 'client/src/lib/useShop.tsx']) {
    check(f + ': editing a customer\'s bill keeps its paid figure', rd(f).includes('const inFull = !who && '));
  }
  eq('a parked bill keeps its calculator', shared.reviveDraft({ ...shared.emptyDraft('t1'), calc: true }).calc, true);
  eq('a new bill starts without it', shared.emptyDraft('t2').calc, undefined);
  eq('keepInView: below the fold, foot to the bottom edge', shared.keepInView({ rowTop: 700, rowHeight: 50, offset: 0, viewport: 500 }), 250);
  eq('keepInView: in view, left alone', shared.keepInView({ rowTop: 100, rowHeight: 50, offset: 0, viewport: 500 }), null);
  eq('keepInView: above, to the top', shared.keepInView({ rowTop: 100, rowHeight: 50, offset: 300, viewport: 500 }), 100);
  // QR cards.
  const qrText = shared.customerQrText('p919886012345');
  check('the card\'s code is one a keyboard scanner types as a scan', /^[0-9A-Za-z-]+$/.test(qrText) && qrText.length <= shared.SCAN_MAX_CHARS, qrText);
  eq('scanned back to the customer', shared.customerIdFromScan(qrText), 'p919886012345');
  eq('a product barcode is not a customer', shared.customerIdFromScan('8901234567890'), null);
  const bits = shared.qrBits(qrText);
  check('a square code', bits.length >= 21 && bits.every((r) => r.length === bits.length && /^[01]+$/.test(r)), String(bits.length));
  check('with its finder pattern in the corner', bits[0].startsWith('1111111') && bits[6].startsWith('1111111') && bits[1].startsWith('1000001'));
  const card = shared.buildCustomerCard({ id: 'p919886012345', name: 'Ramesh', phone: '9886012345' },
    { shopName: 'Shridhar Kirani Stores', footer: 'Thank you', paper: '58mm', language: 'en' });
  const qrRow = card.rows.find((r) => r.t === 'qr');
  check('the card carries the code', qrRow && qrRow.bits.join('') === bits.join(''));
  // Build 107: a 2 x 1 inch sticker -- the code, the name and the number, nothing else.
  eq('the label is one inch tall, then 3 mm of gap (builds 113, 121)', card.height, 224);
  check('the code fits its height', qrRow && (qrRow.bits.length + 2 * qrRow.quiet) * qrRow.dot <= 200, qrRow && String(qrRow.dot));
  eq('beside it: the name and the phone', qrRow && qrRow.side.map((s) => s.text), ['Ramesh', '9886012345']);
  check('no shop name, no footer', card.rows.every((r) => r.t === 'space' || r.t === 'qr'));
  eq('a taller sticker when asked, gap included', shared.buildCustomerCard({ id: 'p9', name: 'R' }, { paper: '58mm' }, { heightMm: 40 }).height, 344);
  eq('a silly height is the usual inch', shared.labelDots('abc'), 200);
  const bl = shared.buildBarcodeLabel({ code: '8901725010218', modules: '101'.repeat(31) + '10', title: 'Players', price: 'Max price Rs 110 / Packet' }, { paper: '58mm' }, { heightMm: 25 });
  eq('a barcode label: name, price, bars, digits', bl.rows.map((r) => (r.t === 'center' ? r.text : r.t)), ['space', 'Players', 'Max price Rs 110 / Packet', 'bars', '8901725010218']);
  eq('one inch tall too, then the gap', bl.height, 224);
  eq('the gap is 3 mm, 2 mm blank at the top (build 121)', [shared.LABEL_GAP_MM, shared.LABEL_TOP_MM, bl.rows[0].h], [3, 2, 16]);
  check('the bars take what the words leave, clear of the foot', bl.rows[3].h === 200 - 16 - 30 - 30 - 27 - 8, String(bl.rows[3].h));
  eq('a label is never the printer\'s own text', shared.canPrintAsText(bl), false);
  const exact = shared.encodeRasterEscPos(new Uint8Array(48 * 200), 384, 200, 'fast', true);
  const usual = shared.encodeRasterEscPos(new Uint8Array(48 * 200), 384, 200, 'fast');
  check('a label goes out whole, blank rows and all, with no feed after', exact.length > 48 * 200 && usual.length < 20 && !(exact[exact.length - 3] === 0x1b && exact[exact.length - 2] === 0x64), exact.length + ' / ' + usual.length);
  eq('a card goes to the printer as a picture', shared.canPrintAsText(card), false);
  eq('its file name', shared.customerCardName({ id: 'p919886012345' }), 'customer-p919886012345.png');
  // The camera, and the Stock tab.
  const cam = rd('mobile/src/components/CameraScan.tsx');
  check('camera: barcodes and QR, the same code not twice in a moment', cam.includes("'ean13'") && cam.includes("'qr'") && cam.includes('SAME_CODE_MS'));
  check('camera: every code goes the scanner\'s way', rd('mobile/src/screens/BillScreen.tsx').includes('onCode={(code) => onScan.current(code)}'));
  check('camera: the microphone is left out of the APK', rd('mobile/build-apk.sh').includes('RECORD_AUDIO" tools:node="remove"'));
  const stock = rd('mobile/src/screens/StockScreen.tsx');
  check('stock tab: the box in use is brought above the keyboard', stock.includes('KEEP_IN_VIEW') && stock.includes("scrollIntoView({ block: 'center'"));
  check('stock tab: no writing strip unless switched on', stock.includes('if (!stripOn.current) return;'));
  check('stock search: room for a whole group', rd('mobile/src/lib/useStockSuggest.ts').includes('api.stockItems(q, SUGGEST_LIMIT)')
    && rd('client/src/lib/useStockSuggest.ts').includes('api.stockItems(q, SUGGEST_LIMIT)') && rd('server/src/routes.ts').includes('.max(50).default(8)'));
}

/* Build 106: Diwali gifts on the customer. */
function gifts() {
  console.log('\nDiwali gifts (build 106)');
  eq('a gift in November is for that year', shared.giftYear(new Date(2026, 10, 2)), 2026);
  eq('one marked in January is for last Diwali', shared.giftYear(new Date(2027, 0, 5)), 2026);
  const c = { balance: 0, billCount: 3, lastVisit: null, since: '2026-01-01', gifts: [{ year: 2026, at: '2026-11-02T10:00:00Z', note: 'Sweets box' }, { year: 2025, at: '2025-10-20T10:00:00Z' }] };
  const now = new Date(2026, 10, 10);
  eq('this year\'s gift is found', shared.giftOf(c, 2026).note, 'Sweets box');
  eq('a year with none is null', shared.giftOf(c, 2024), null);
  check('listed under Gift given', shared.customerShows(c, { show: 'gifted', days: 30 }, now) && !shared.customerShows(c, { show: 'noGift', days: 30 }, now));
  check('one with only last year\'s is under No gift yet', shared.customerShows({ ...c, gifts: [c.gifts[1]] }, { show: 'noGift', days: 30 }, now));
  check('one with none at all too', shared.customerShows({ ...c, gifts: undefined }, { show: 'noGift', days: 30 }, now));
  const counts = shared.customerShowCounts([c, { ...c, gifts: undefined }], 30, now);
  eq('the chips count them', [counts.gifted, counts.noGift], [1, 1]);
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
  for (const f of ['client/src/pages/CustomersPage.tsx', 'mobile/src/screens/CustomersScreen.tsx']) {
    const src = rd(f);
    check(f + ': the profile shows this year\'s gift and marks it', src.includes("t('cs.gift', { year })") && src.includes('api.setGift(') && src.includes("t('cs.giftNone')"));
    check(f + ': the list marks who got one', src.includes("giftOf(c, giftYear()) ?"));
  }
}

/* Build 109: a customer's bills and payments in one list, by date. */
function timeline() {
  console.log('\nBills and payments by date (build 109)');
  const bills = [{ no: 409, at: '2026-12-15T05:02:00Z' }, { no: 390, at: '2026-12-13T04:57:00Z' }, { no: 259, at: '2026-12-07T06:20:00Z' }];
  const pays = [{ id: 'a', at: '2026-12-13T11:12:00Z' }, { id: 'b', at: '2026-12-08T14:22:00Z' }];
  eq('newest first, bills and payments mixed', shared.customerTimeline(bills, pays).map((e) => (e.kind === 'bill' ? '#' + e.bill.no : 'pay ' + e.payment.id)),
    ['#409', 'pay a', '#390', 'pay b', '#259']);
  eq('nothing, nothing', shared.customerTimeline([], []).length, 0);
  for (const f of ['client/src/pages/CustomersPage.tsx', 'mobile/src/screens/CustomersScreen.tsx']) {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    check(f + ': one list, by date', src.includes('timeline.entries.map(') && !src.includes('open.bills.map('));
    check(f + ': a few rows at a time, with Show more (build 118)', src.includes('useTimeline(open, setOpen)') && src.includes('<MoreRow left={timeline.left}'));
  }
}

/* Build 110: the client's feedback on APK 109. */
function build110() {
  console.log('\nBuild 110');
  // A customer's total transaction: bills plus the old balance, so Total - Paid is the Balance.
  const real = { totalBilled: 3712, totalPaid: 7871 - 10647, balance: 6488 };
  const pays = [{ amount: -10647, kind: 'oldBalance' }, { amount: 5000 }, { amount: 2871 }];
  eq('the shop\'s customer: total 14,359, paid 7,871, balance 6,488', shared.customerTotals(real, pays), { total: 14359, paid: 7871, balance: 6488, old: 10647 });
  const t = shared.customerTotals(real, pays);
  eq('total less paid is the balance', t.total - t.paid, t.balance);
  eq('the server\'s figure wins over a short list of payments', shared.customerTotals({ ...real, oldBalance: 10647 }, []).total, 14359);
  // Old balance of 1000, then Update balance down by 300 (an ordinary payment), and one cancelled.
  const reduced = { totalBilled: 500, totalPaid: -1000 + 300, balance: 1200 };
  const rp = [{ amount: -1000, kind: 'oldBalance' }, { amount: 300 }, { amount: -400, kind: 'oldBalance', cancelled: true }];
  const r = shared.customerTotals(reduced, rp);
  eq('a reduced balance: total 1,500, paid 300, balance 1,200', r, { total: 1500, paid: 300, balance: 1200, old: 1000 });
  eq('and still total less paid is the balance', r.total - r.paid, r.balance);
  eq('no old balance: the bills alone', shared.customerTotals({ totalBilled: 250, totalPaid: 100, balance: 150 }).total, 250);
  eq('the list\'s total is the same', shared.customerTotal({ totalBilled: 3712, oldBalance: 10647 }), 14359);
  eq('and without the field, the bills', shared.customerTotal({ totalBilled: 3712 }), 3712);
  eq('the "billed" sort goes by that total', shared.filterCustomers([
    { id: 'a', name: 'A', phone: '', since: '', totalBilled: 5000, totalPaid: 0, balance: 5000, billCount: 1, lastVisit: null },
    { id: 'b', name: 'B', phone: '', since: '', totalBilled: 3712, totalPaid: 0, balance: 14359, billCount: 1, lastVisit: null, oldBalance: 10647 },
  ], { show: 'all', days: 30, sort: 'billed', dir: 'desc' }, 'en').map((c) => c.id), ['b', 'a']);

  // Suggestions grouped by category, in stock's order.
  const it = (id, category) => ({ id, nameEn: id, nameKn: '', units: [], ...(category === undefined ? {} : { category }) });
  const list = [it('toor', 'Dal'), it('sugar', 'Sugar'), it('moong', 'Dal'), it('salt'), it('jaggery', 'sugar '), it('urad', 'Dal'), it('soap', '')];
  eq('grouped where each category\'s best item was, stock\'s order inside, no category last',
    shared.groupByCategory(list).map((x) => x.id), ['toor', 'moong', 'urad', 'sugar', 'jaggery', 'salt', 'soap']);
  eq('a header above the first of each group, "" for the rest',
    shared.categoryHeads(shared.groupByCategory(list)), ['Dal', null, null, 'Sugar', null, '', null]);
  const plain = [it('a'), it('b', ''), it('c')];
  eq('no categories at all: the list as it came', shared.groupByCategory(plain), plain);
  eq('and no headers', shared.categoryHeads(plain), [null, null, null]);
  eq('one category and nothing else: one header', shared.categoryHeads(shared.groupByCategory([it('x', 'Oil'), it('y', 'Oil')])), ['Oil', null]);
  eq('nothing, nothing', shared.groupByCategory([]).length + shared.categoryHeads([]).length, 0);
  eq('the best match is found in the grouped list too', shared.bestMatch(shared.groupByCategory(list), 'sugar').id, 'sugar');

  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  const hookM = rd('mobile/src/lib/useStockSuggest.ts');
  const hookW = rd('client/src/lib/useStockSuggest.ts');
  // Build 111: no category headings in the suggestions, the shop's asking; stock's order as it comes.
  check('both hooks keep stock\'s order, with no category headings (build 111)',
    [hookM, hookW].every((s) => s.includes('setItems(list)') && !s.includes('groupByCategory(') && !s.includes('categoryHeads(')));
  check('and stay copies of each other', hookM.split('\n').filter((l) => !l.includes('identical copy')).join('\n') === hookW.split('\n').filter((l) => !l.includes('identical copy')).join('\n'));
  const bill = rd('mobile/src/screens/BillScreen.tsx');
  const web = rd('client/src/pages/BillPage.tsx');
  check('tablet: no heading rows in the suggestions', !bill.includes('stock.heads') && bill.includes('stockItemY.current[at] = e.nativeEvent.layout.y'));
  check('web: the same', !web.includes('stock.heads') && !web.includes('className="stock-head"'));

  // The customer row on the Bill screen.
  for (const f of ['mobile/src/components/CustomerBar.tsx', 'client/src/components/CustomerBar.tsx']) {
    const src = rd(f);
    check(f + ': a customer attached any way (a scan too) closes the boxes and shows the chip',
      src.includes('if (shop.customer === seenCustomer.current) return;') && /setOpen\(false\);[\s\S]{0,40}\}, \[shop\.customer\]\);/.test(src));
    check(f + ': the chip\'s total includes the old balance', src.includes('money(customerTotal(c))'));
  }
  const bar = rd('mobile/src/components/CustomerBar.tsx');
  check('tablet: Change no longer takes a whole row and squeezes the name out', bar.includes('style={styles.chipButton}') && /chipButton: \{ flexShrink: 0 \}/.test(bar) && /chipName: \{ flex: 1, minWidth: 0/.test(bar));

  // The printer.
  const prn = rd('mobile/src/lib/usePrint.tsx');
  check('the printer is let go when the app goes to the background', prn.includes("next === 'background' || next === 'inactive'") && prn.includes('releasePrinterNow(p.address)'));
  check('and warmed up when it comes back with a bill on it', prn.includes("if (billOn.current) warmUp('front')"));
  check('the bill warms it up at its first line and at its details', bill.includes("warmPrinterUp('line')") && bill.includes("warmPrinterUp('details')"));
  const set = rd('mobile/src/screens/SettingsScreen.tsx');
  check('Settings offers the three ways', set.includes('LET_GO_MODES.map') && set.includes('onChange={printer.setLetGo}'));
}

/* Build 111: AC clears all, Print shows the bill first, the camera's quantity, bills on other devices. */
function build111() {
  console.log('\nBuild 111');
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  for (const f of ['mobile/src/components/CalcPad.tsx', 'client/src/components/CalcPad.tsx']) {
    check(f + ': AC clears the box and every item the keypad put on', rd(f).includes("if (k === 'AC') { setEntry(''); onClearAll(); return; }"));
  }
  for (const [app, f] of [['tablet', 'mobile/src/screens/BillScreen.tsx'], ['web', 'client/src/pages/BillPage.tsx']]) {
    const src = rd(f);
    // Build 112: found on the bill by their 'calc-' ids, so a tab switch or a restart cannot hide them.
    check(app + ': AC takes off every keypad line on the bill', src.includes("const calcLines = shop.cart.filter((l) => l.itemId.startsWith('calc-'));")
      && src.includes('for (const l of calcLines) shop.dropCalcLine(l.itemId);') && src.includes('onClearAll={calcClearAll}') && !src.includes('calcTerms'));
    check(app + ': C brings back the last keypad line on the bill, read as it is now', src.includes('const last = done[done.length - 1];') && src.includes('setCalcBeat((n) => n + 1);'));
    check(app + ': the keypad\'s top line is read off the bill', src.includes('terms={calcDone.map(calcTermOf)}'));
    check(app + ': Print, 🖨 and the shortcut all show the bill first', !src.includes('void onPrint();\n    // Only the ask') && src.includes("case 'print': if (hasSomething && !saving && !printer.busy) setPreview(draft()); return;") && (src.match(/setPreview\(draft\(\)\)/g) || []).length >= 4);
    check(app + ': the preview ends in Print bill', src.includes("t('bill.printBill')") && src.includes('setPreview(null); void onPrint();'));
    check(app + ': bills on other devices, to view or take over', src.includes('useLiveDrafts()') && src.includes("t('live.take')") && src.includes('liveDraftBill(liveView, '));
  }
  const cam = rd('mobile/src/components/CameraScan.tsx');
  check('camera: the scanned item\'s quantity, one less, typed, one more', cam.includes('onQty(note.key,') && cam.includes("t('cam.less')") && cam.includes("t('cam.more')"));
  check('camera: the box sets the line as its own box would', rd('mobile/src/screens/BillScreen.tsx').includes('stock.onQty(index, line, qty);\n    clearTyped(key);'));
  // What other devices are sent of an open bill.
  const ink = { w: 300, h: 80, strokes: [Array.from({ length: 4000 }, (_, i) => i % 300)] };
  const d = { ...shared.emptyDraft('t1'), customer: { id: 'p9', name: 'Ravi', phone: '9886012345', since: '', totalBilled: 0, totalPaid: 0, balance: 0, billCount: 0, lastVisit: null },
    lines: [{ itemId: 'a', nameEn: 'Sugar', nameKn: '', qty: 2, rate: 46 }, { itemId: 'b', nameEn: '', nameKn: '', qty: 1, rate: 0 }, { itemId: 'c', nameEn: '', nameKn: '', ink, qty: 1, rate: 90 }],
    paidInput: '100', note: 'Deliver' };
  const live = shared.draftForDevices(d);
  eq('the lines with something on them', live.lines.map((l) => l.itemId), ['a', 'c']);
  check('with who, what was paid, the note', live.customer.name === 'Ravi' && live.paidInput === '100' && live.note === 'Deliver' && live.draftId === d.draftId);
  const big = { ...d, lines: Array.from({ length: 40 }, (_, i) => ({ itemId: 'w' + i, nameEn: '', nameKn: '', ink, qty: 1, rate: 1 })) };
  check('a lot of writing is thinned to fit', JSON.stringify(shared.draftForDevices(big)).length <= shared.LIVE_DRAFT_MAX_BYTES);
  const asBill = shared.liveDraftBill({ draftId: 'x', deviceName: 'Counter 2', at: Date.parse('2026-12-17T10:00:00Z'), total: 182, draft: live });
  check('previewed as a bill: who, lines, total', asBill.customer.name === 'Ravi' && asBill.lines.length === 2 && asBill.total === 182);
}

/* Build 114: the bill's lines kept grouped by stock category, the shop's asking. */
function build114() {
  console.log('\nBuild 114: lines grouped by category');
  const L = (itemId, category, nameKn = itemId) => ({ itemId, nameKn, nameEn: '', qty: 1, rate: 0, ...(category === undefined ? {} : { category }) });
  const ids = (lines) => lines.map((l) => l.itemId);
  const blank = L('blank', undefined, '');
  // The owner's example: Star, Bingo, Bingo md, then Siddu from Star's category.
  const owner = [L('Star', 'Chocolate'), L('Bingo', 'Chips'), L('Bingo md', 'Chips'), L('Siddu', 'Chocolate'), blank];
  eq('Star, Bingo, Bingo md, Siddu -> Star, Siddu, Bingo, Bingo md (blank line last)',
    ids(shared.groupLineByCategory(owner, 3)), ['Star', 'Siddu', 'Bingo', 'Bingo md', 'blank']);
  eq('Bingo md joining Bingo stays where it is', ids(shared.groupLineByCategory(owner.slice(0, 3), 2)), ['Star', 'Bingo', 'Bingo md']);
  const first = [L('Star', 'Chocolate')];
  check('the first of its category stays put, the same array', shared.groupLineByCategory(first, 0) === first);
  const lone = [L('Star', 'Chocolate'), L('Oil', 'Oil'), blank];
  check('a category no other line has: nothing moves', shared.groupLineByCategory(lone, 1) === lone);
  // Lines with no category never move and keep their places.
  const mixed = [L('Star', 'Chocolate'), L('typed rice'), L('ink', undefined, ''), L('Bingo', 'Chips'), L('Siddu', 'Chocolate'), blank];
  eq('uncategorised lines between keep their places; Siddu goes right after Star',
    ids(shared.groupLineByCategory(mixed, 4)), ['Star', 'Siddu', 'typed rice', 'ink', 'Bingo', 'blank']);
  const noCat = [L('Star', 'Chocolate'), L('Bingo', 'Chips'), L('free')];
  check('a line with no category never moves', shared.groupLineByCategory(noCat, 2) === noCat);
  check('nor does the blank foot line', shared.groupLineByCategory(owner, 4) === owner);
  eq('case and spaces do not matter', ids(shared.groupLineByCategory([L('Star', 'Chocolate'), L('Bingo', 'Chips'), L('Siddu', '  chocolate ')], 2)), ['Star', 'Siddu', 'Bingo']);
  // Joins the LAST of its category, after the whole group.
  eq('after the last line of the group', ids(shared.groupLineByCategory([L('a', 'X'), L('b', 'X'), L('c', 'Y'), L('d', 'X')], 3)), ['a', 'b', 'd', 'c']);
  // A line above its group moves down to after it.
  eq('a line above its group moves down after the group', ids(shared.groupLineByCategory([L('a', 'Y'), L('b', 'X'), L('c', 'Y'), L('d')], 0)), ['b', 'c', 'a', 'd']);
  // Re-pick: Star re-picked as an item of Chips moves to the Chips group.
  const repick = [L('Star', 'Chips'), L('Siddu', 'Chocolate'), L('Bingo', 'Chips'), L('Bingo md', 'Chips'), blank];
  eq('re-picked into another category: moved by the same rule', ids(shared.groupLineByCategory(repick, 0, 'Chocolate')), ['Siddu', 'Bingo', 'Bingo md', 'Star', 'blank']);
  const same = [L('Star', 'Chocolate'), L('Siddu', 'Chocolate'), L('Bingo', 'Chips')];
  check('the same category again (a unit change, the same item): nothing moves', shared.groupLineByCategory(same, 0, 'chocolate') === same);
  check('an index past the end changes nothing', shared.groupLineByCategory(same, 9) === same);
  eq('categoryKey tidies', [shared.categoryKey('  Big  Chips '), shared.categoryKey(undefined), shared.categoryKey('')], ['big chips', '', '']);

  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  for (const f of ['mobile/src/lib/useShop.tsx', 'client/src/lib/useShop.tsx']) {
    const src = rd(f);
    check(f + ': a pick keeps the category, and the line waits its turn to join its group', src.includes('groupWait.pick(l.itemId, Date.now());') && src.includes('...(category ? { category } : {}),'));
    check(f + ': typing over a picked line drops its category', src.includes('const { unit: _unit, stockItemId: _stock, category: _cat, ...plain } = existing;'));
  }
  for (const f of ['mobile/src/lib/useStockSuggest.ts', 'client/src/lib/useStockSuggest.ts']) {
    const src = rd(f);
    check(f + ': the typed quantity goes on by index before the pick can move the line',
      src.indexOf('if (typed) shop.setLineQty(index, typed);') >= 0 && src.indexOf('if (typed) shop.setLineQty(index, typed);') < src.indexOf('shop.pickStockItem(index, {\n      nameEn: item.nameEn,'));
    check(f + ': the item\'s category comes with the pick, and a unit change keeps it',
      src.includes("{ category: item.category }") && src.includes('...(line.category ? { category: line.category } : {}),'));
  }
  check('tablet: "the newest line" waits for the blank one', rd('mobile/src/screens/BillScreen.tsx').includes("if (wanted.id === '' && newest && lineHasSomething(newest)) return;"));
  check('web: the same', rd('client/src/pages/BillPage.tsx').includes("if (wanted === '' && newest && lineHasSomething(newest)) return;"));
}

/** Build 115: the shop's long list from 19-21 Dec. */
function build115() {
  console.log('\nBuild 115');
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

  // Units by size, light to bright.
  const units = [{ code: 'pc', price: 155 }, { code: 'box', price: 1510 }, { code: 'pkt', price: 600 }];
  // (Build 117 judges units against the default selling unit instead: see build117.)
  eq('NOS has no step', shared.unitStep(units, 'NOS'), null);
  eq('one unit is the default', shared.unitStep([{ code: 'kg', price: 50 }], 'kg'), 0);

  // "Last in" by the calendar.
  const now = new Date(2026, 11, 21, 9, 0);
  eq('yesterday at 7 pm is 1 day ago, not today', shared.daysAgo(new Date(2026, 11, 20, 19, 0).toISOString(), now), 1);
  eq('this morning is today', shared.daysAgo(new Date(2026, 11, 21, 8, 0).toISOString(), now), 0);
  eq('no visit is null', shared.daysAgo(null, now), null);

  // The preferred name.
  eq('billing shows the preferred name, full name after', shared.billingName({ name: 'Renuka Begur', preferredName: 'Renu' }, 'en'), 'Renu (Renuka Begur)');
  eq('no preferred name: the full name', shared.billingName({ name: 'Renuka Begur' }, 'en'), 'Renuka Begur');
  check('found by the preferred name', shared.customerMatches({ name: 'Renuka Begur', phone: '', preferredName: 'Renu' }, 'renu'));

  // Bill details: no Preview button; 📄 quotation and 👁️ descriptions; the summary under the items.
  for (const [name, f] of [['tablet', 'mobile/src/screens/BillScreen.tsx'], ['web', 'client/src/pages/BillPage.tsx']]) {
    const src = rd(f);
    check(name + ': no Preview button (Print shows the bill)', !src.includes("t('bill.preview')"));
    check(name + ': 📄 switches the quotation', /shop\.setQuotationMode\(!shop\.quotationMode\)[\s\S]{0,300}📄/.test(src));
    check(name + ': not on a quotation-only device', /shop\.quoteOnly \? null :/.test(src));
    check(name + ': the summary: today, old balance, grand total, cash, digital, remaining', ['sum.today', 'sum.old', 'sum.grand', 'sum.cash', 'sum.digital', 'sum.left'].every((k) => src.includes("t('" + k + "')")));
    check(name + ': remaining typed sets what was paid', src.includes('typePay(box, text, from, due, isRegular)') && src.includes("onPayTyped('left', "));
    check(name + ': editing only after ✏️', src.includes('sumEdit ?'));
    check(name + ': the grouping switch', src.includes('shop.setGroupOn(!shop.groupOn)'));
    check(name + ': units in their size\'s colour', src.includes('unitTone('));
  }
  // Paid / remaining interlinked: owed 210, today 290 -> remaining 100 means 400 paid.
  {
    const walkIn = 210, cartTotal = 290, left = 100;
    eq('remaining 100 of 500: 400 paid', Math.round((walkIn + cartTotal - left) * 100) / 100, 400);
  }

  // The camera stops after a code until Next, and offers the units.
  const cam = rd('mobile/src/components/CameraScan.tsx');
  check('camera: no reads while stopped', cam.includes('onBarcodeScanned={paused ? undefined :') && cam.includes('if (paused) return;'));
  check('camera: a read stops it', /last\.current = \{ code, at: now \};\s*setPaused\(true\);/.test(cam));
  check('camera: Next starts it again', cam.includes("t('cam.next')") && /const next = \(\) => \{\s*last\.current = null;\s*setPaused\(false\);/.test(cam));
  check('camera: the unit chips', cam.includes('onUnit(note.key, u.code)'));
  check('tablet: the camera changes the line\'s unit', rd('mobile/src/screens/BillScreen.tsx').includes('stock.changeUnit(index, line, u);\n  };'));

  // A quotation-only device, the grouping switch, kept per device.
  for (const f of ['mobile/src/lib/useShop.tsx', 'client/src/lib/useShop.tsx']) {
    const src = rd(f);
    check(f + ': a quotation-only device makes every tab a quotation, not a bill being edited', src.includes("if (quoteOnly && active.kind !== 'quotation' && !active.editsBill)"));
    check(f + ': grouping on unless switched off', src.includes("!== '0'") && src.includes('GROUP_KEY'));
  }
  check('settings: the quotation-only switch, both apps', rd('mobile/src/screens/SettingsScreen.tsx').includes('shop.setQuoteOnly(v)') && rd('client/src/pages/SettingsPage.tsx').includes('shop.setQuoteOnly(e.target.checked)'));

  // History: a payment opens.
  check('history: a payment opens, tablet', rd('mobile/src/screens/HistoryScreen.tsx').includes('onPress={() => setOpenPay(p)}'));
  check('history: a payment opens, web', rd('client/src/pages/HistoryPage.tsx').includes('onClick={() => setOpenPay(pay)}'));

  // Speed: open bills written only when changed; live bills packed once and redrawn only on a change.
  const shopSrc = rd('mobile/src/lib/useShop.tsx');
  check('tablet: only changed open bills are written', shopSrc.includes('const changed = parked.list.filter((d) => !writtenDrafts.has(d));'));
  for (const f of ['mobile/src/lib/useLiveDrafts.ts', 'client/src/lib/useLiveDrafts.ts']) {
    const src = rd(f);
    check(f + ': a bill is packed once per version', src.includes('let p = packed.current.get(d);'));
    check(f + ': the others redraw only on a change', src.includes('if (sig !== othersSig.current)'));
  }

  // The PDF: price near the item, bigger type.
  check('pdf: a narrower table', typeof shared.PDF_TABLE_W === 'number' && shared.PDF_TABLE_W < 595 - 72);
}

function build116() {
  console.log('\nBuild 116');
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  const app = JSON.parse(rd('mobile/app.json'));
  const x = app.expo.extra;
  // Some public wifi cuts any connection naming sslip.io: the bare number, stock in its folder.
  eq('ships the bare number', x.serverUrl, 'https://3.111.82.220');
  eq('stock is its /stock folder', x.stockUrl, 'https://3.111.82.220/stock');
  check('the old addresses are retired', x.retiredServerUrls.includes('https://3.111.82.220.sslip.io') && x.retiredStockUrls.includes('https://stock.3.111.82.220.sslip.io'));
  eq('a saved old address moves', shared.movedAddress('https://3.111.82.220.sslip.io', x.retiredServerUrls, x.serverUrl), 'https://3.111.82.220');
  eq('... whatever its case or slash', shared.movedAddress('HTTPS://3.111.82.220.SSLIP.IO/', x.retiredServerUrls, x.serverUrl), 'https://3.111.82.220');
  eq('a saved old stock address moves', shared.movedAddress('https://stock.3.111.82.220.sslip.io', x.retiredStockUrls, x.stockUrl), 'https://3.111.82.220/stock');
  eq('an address of their own stays', shared.movedAddress('http://192.168.1.5:4000', x.retiredServerUrls, x.serverUrl), null);
  eq('nothing saved: nothing to move', shared.movedAddress(null, x.retiredServerUrls, x.serverUrl), null);
  eq('no retired list: nothing moves', shared.movedAddress('https://3.111.82.220.sslip.io', undefined, x.serverUrl), null);
  const api = rd('mobile/src/lib/api.ts');
  check('the server address moves once per device', api.includes('if (!pairs[2]?.[1]) {') && api.includes("await AsyncStorage.setItem(SERVER_MOVED_KEY, '1');"));
  const scr = rd('mobile/src/screens/StockScreen.tsx');
  check('the stock address moves once per device', scr.includes('savedStockUrl().catch(() => null),') && scr.includes("await AsyncStorage.setItem(STOCK_MOVED_KEY, '1');"));
  // Settings opens stock pages inside the folder.
  eq('a stock page in the folder', shared.stockPagePath('https://3.111.82.220/stock', '/admin/places'), '/stock/admin/places');
  eq('... with a trailing slash too', shared.stockPagePath('https://3.111.82.220/stock/', '/admin/places'), '/stock/admin/places');
  eq('no folder: the page as it is', shared.stockPagePath('https://stock.3.111.82.220.sslip.io', '/admin/places'), '/admin/places');
  eq('no address: the page as it is', shared.stockPagePath('', '/admin'), '/admin');
  check('both page jumps use the folder', (scr.match(/goTo\(stockPagePath\(urlRef\.current \?\? '', /g) || []).length === 2 && !/goTo\((path|pending)\)/.test(scr));
  eq('the address typed on the sign-in screen', shared.normaliseServerUrl('3.111.82.220'), 'https://3.111.82.220');
}

function build117() {
  console.log('\nBuild 117');
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');

  // The receipt ends like the bill screen's list: the shop's case, owed 290 since 1 Dec.
  const owes = {
    no: 7, at: '2026-12-21T10:00:00', lines: [{ itemId: 'a', nameEn: 'Baba', nameKn: '', qty: 1, rate: 31166.05 }],
    total: 31166.05, paid: 31000, balance: 456.05, showBalance: true,
    previousBalance: 290, previousBalanceAt: '2026-12-01T10:00:00',
    customer: { id: 'p9000000099', name: 'Abhishek', phone: '9000000099' },
  };
  const slip = shared.buildReceipt(owes, { ...shared.DEFAULT_SETTINGS, shopName: 'Shridhar' });
  const said = slip.rows.filter((r) => r.t === 'kv').map((r) => r.left + '|' + r.right);
  const from = said.indexOf("Today's total|31166.05");
  eq('receipt: the payment rows in the screen\'s order', said.slice(from, from + 5),
    ["Today's total|31166.05", 'Old bal. 01/12/26|290', 'TOTAL|31456.05', 'Paid|31000', 'Remaining balance|456.05']);
  const kn = shared.buildReceipt(owes, { ...shared.DEFAULT_SETTINGS, shopName: 'Shridhar' }, shared.receiptLabelsFor('kn'));
  check('receipt: and in Kannada', kn.rows.some((r) => r.t === 'kv' && r.left === 'ಇಂದಿನ ಒಟ್ಟು')
    && kn.rows.some((r) => r.t === 'kv' && r.left === 'ಉಳಿದ ಬಾಕಿ' && r.right === '456.05'));
  const cash = shared.buildReceipt({ ...owes, showBalance: false }, { ...shared.DEFAULT_SETTINGS, shopName: 'Shridhar' });
  eq('receipt: unticked, TOTAL alone as before', cash.rows.filter((r) => r.t === 'kv' && /total|Paid|Remaining|Old/i.test(r.left)).map((r) => r.left + '|' + r.right),
    ['TOTAL|31166.05']);
  const ahead = shared.buildReceipt({ ...owes, previousBalance: -100, advance: 100, paid: 31000, balance: 66.05 }, { ...shared.DEFAULT_SETTINGS, shopName: 'Shridhar' });
  const aheadSaid = ahead.rows.filter((r) => r.t === 'kv').map((r) => r.left + '|' + r.right);
  check('receipt: an advance is a payment row, taken off TOTAL', aheadSaid.includes('Advance|-100') && aheadSaid.includes('TOTAL|31066.05')
    && !ahead.rows.some((r) => r.t === 'item' && r.name === 'Advance'), aheadSaid.join());

  // Group by: the whole bill, as the shop's tablet had it (live stock categories, 21 Dec).
  const L = (n, category) => ({ itemId: n, nameEn: n, ...(category ? { category } : {}) });
  const names = (ls) => ls.map((l) => l.itemId);
  const shot = [L('Baba', 'Pan Masala'), L('Ravaa', 'Grocery'), L('Star', 'Pan Masala'), L('Bombay Ravaa', 'Grocery'),
    L('Siddu', 'Pan Masala'), L('Sheengaa', 'Serial and Pulses'), L('blank')];
  eq('the shop\'s bill, grouped', names(shared.groupLinesByCategory(shot)),
    ['Baba', 'Star', 'Siddu', 'Ravaa', 'Bombay Ravaa', 'Sheengaa', 'blank']);
  const grouped = shared.groupLinesByCategory(shot);
  check('a grouped bill stays as it is, the same array', shared.groupLinesByCategory(grouped) === grouped);
  eq('lines with no category keep their order among the rest',
    names(shared.groupLinesByCategory([L('Star', 'PM'), L('typed rice'), L('Siddu', 'pm '), L('ink'), L('Bingo', 'Choc'), L('blank')])),
    ['Star', 'Siddu', 'typed rice', 'ink', 'Bingo', 'blank']);
  check('nothing to group: the same array', (() => { const a = [L('a'), L('b')]; return shared.groupLinesByCategory(a) === a; })());
  for (const f of ['mobile/src/lib/useShop.tsx', 'client/src/lib/useShop.tsx']) {
    const src = rd(f);
    check(f + ': when its turn comes the whole bill is grouped', src.includes('free.has(l.itemId)) ? groupDraft(d, held) : d') && src.includes('if (free.size === 0 || !groupRef.current) return;'));
    check(f + ': the switch moves the open bills at once, both ways', src.includes('!on ? ungroupDraft(d) :') && src.includes(': groupDraft(d)'));
    check(f + ': the balance lines are nobody\'s switch now', !src.includes('printBalanceTouched'));
  }

  // Group by, off again (build 118): every line back where it was written.
  {
    const W = (n, category) => ({ itemId: n, nameEn: n, nameKn: '', qty: 1, rate: 5, ...(category ? { category } : {}) });
    const blank = { itemId: 'blank', nameEn: '', nameKn: '', qty: 0, rate: 0 };
    const written = [W('Baba', 'Pan Masala'), W('Ravaa', 'Grocery'), W('Star', 'Pan Masala'), W('typed'), W('Bombay', 'Grocery'), blank];
    const draft = { ...shared.emptyDraft('d1'), lines: written };
    const on = shared.groupDraft(draft);
    eq('on: grouped', names(on.lines), ['Baba', 'Star', 'Ravaa', 'Bombay', 'typed', 'blank']);
    const off = shared.ungroupDraft(on);
    eq('off: as it was written', names(off.lines), names(written));
    check('and nothing left behind', !('order' in off) && shared.ungroupDraft(off) === off);
    check('off on a bill never grouped: untouched', shared.ungroupDraft(draft) === draft);
    check('nothing to group: untouched, no order kept', (() => { const d = { ...draft, lines: [W('a', 'x'), W('b', 'y')] }; return shared.groupDraft(d) === d; })());
    // Written while grouped: a pick goes to its group, a typed line to the foot; one line removed, one changed.
    const more = shared.groupDraft({ ...on, lines: [...on.lines.filter((l) => l.itemId !== 'Ravaa' && l.itemId !== 'blank').map((l) => (l.itemId === 'Star' ? { ...l, qty: 7 } : l)), W('Siddu', 'Pan Masala'), W('late'), blank] });
    eq('on, with more written: still grouped', names(more.lines), ['Baba', 'Star', 'Siddu', 'Bombay', 'typed', 'late', 'blank']);
    const back = shared.ungroupDraft(more);
    eq('off: the first lines as written, then the new ones as they came', names(back.lines), ['Baba', 'Star', 'typed', 'Bombay', 'Siddu', 'late', 'blank']);
    eq('and a line changed meanwhile keeps its change', back.lines[1].qty, 7);
    const again = shared.ungroupDraft(shared.groupDraft(shared.ungroupDraft(shared.groupDraft(draft))));
    eq('on, off, on, off: still as written', names(again.lines), names(written));
    const kept = shared.reviveDraft(JSON.parse(JSON.stringify(on)));
    eq('the order lives through a restart of the app', names(shared.ungroupDraft(kept).lines), names(written));
    check('a spoiled order is dropped, not trusted', shared.reviveDraft({ ...on, order: [1, null] }).order === undefined && shared.reviveDraft({ ...on, order: 'x' }).order === undefined);
    check('the total does not move', shared.draftTotal(on) === shared.draftTotal(off));
  }

  // Every bill open at the counter stays on the workers' list, not only the one showing (build 118).
  {
    const line = { itemId: 'a', nameEn: 'Rice', nameKn: '', qty: 1, rate: 5 };
    const D = (id, lines = [line]) => ({ ...shared.emptyDraft(id), draftId: id, lines });
    const [a, b, c] = [D('a'), D('b'), D('c', [])];
    const ids = (told, now) => shared.parkedToTell([a, b, c], 'a', new Map(told), now).map((d) => d.draftId);
    eq('a waiting bill never told: told now; the one showing and an empty one: not', ids([], 1000), ['b']);
    eq('told a moment ago: quiet', ids([['b', { d: b, at: 1000 }]], 5000), []);
    eq('a minute on: again', ids([['b', { d: b, at: 1000 }]], 61_000), ['b']);
    eq('changed since: at once', ids([['b', { d: { ...b }, at: 1000 }]], 2000), ['b']);
    for (const f of ['mobile/src/lib/useShop.tsx', 'client/src/lib/useShop.tsx']) {
      check(f + ': the other tabs are told to stock too', rd(f).includes('for (const x of parkedToTell(openRef.current, d.draftId, stockTold.current)) void pushDraft(x);'));
    }
  }

  // Long lists in pages (build 118).
  {
    const at = (d) => '2026-12-' + String(d).padStart(2, '0') + 'T10:00:00.000Z';
    const key = (r) => r.no;
    const row = (no, more) => ({ no, at: at(no), ...more });
    eq('pages join, each row once, the freshest copy', shared.joinPages(key, [row(5, { v: 2 }), row(4)], [row(5, { v: 1 }), row(4), row(3)]).map((r) => r.no + ':' + (r.v ?? '')), ['5:2', '4:', '3:']);
    eq('two lists, both with more: back to the nearer end', shared.loadedFrom([{ rows: [row(9), row(6)], more: true }, { rows: [row(8), row(2)], more: true }]), at(6));
    eq('a whole list does not hold the other back', shared.loadedFrom([{ rows: [row(9), row(6)], more: false }, { rows: [row(8), row(2)], more: true }]), at(2));
    eq('all read: from the start', shared.loadedFrom([{ rows: [row(9)], more: false }, { rows: [], more: true }]), '');
    const same = (f) => rd(f).replace(/keeps an identical copy in \S+; change both/, '');
    for (const f of ['usePages.ts', 'useStockSuggest.ts']) {
      check(f + ': the two apps\' copies are the same', same('mobile/src/lib/' + f).replace(/The (web|tablet) app/, '') === same('client/src/lib/' + f).replace(/The (web|tablet) app/, ''));
    }
    for (const f of ['mobile/src/screens/BillScreen.tsx', 'client/src/pages/BillPage.tsx']) {
      const src = rd(f);
      check(f + ': the Paid now box is gone, the payment rows stay', !/pay-box|payBox|bill\.paidNow|bill\.printBalance/.test(src) && src.includes("t('sum.cash')") && src.includes("t('sum.digital')") && src.includes("t('sum.left')"));
    }
  }

  // Unit colours: the default selling unit one colour, smaller lighter, bigger brighter.
  const ravaa = [{ code: 'kg', price: 45 }, { code: '500g', price: 23 }, { code: 'Bag', price: 2100 }, { code: '250g', price: 12 }, { code: '125g', price: 6 }, { code: 'gm', price: 0.3 }];
  eq('Ravaa: kg is the default; 500g lighter, the rest lighter still; Bag brighter',
    ravaa.map((u) => shared.unitStep(ravaa, u.code)), [0, -1, 1, -2, -2, -2]);
  const baba = [{ code: 'Pkt', price: 265 }, { code: 'Kat', price: 789 }, { code: 'Box', price: 23500 }];
  eq('Baba: Pkt default, Kat bright, Box brightest', baba.map((u) => shared.unitStep(baba, u.code)), [0, 1, 2]);
  eq('the selling unit named, not only first', shared.unitStep(baba, 'Pkt', 'Kat'), -1);
  const tone = (u, c, s) => shared.unitTone(u, c, s).bg;
  check('every default unit is one colour', tone(ravaa, 'kg') === tone(baba, 'Pkt') && tone(ravaa, 'kg') === shared.UNIT_TONES['0'].bg);
  check('lighter, then lighter still, below it', tone(ravaa, '500g') === shared.UNIT_TONES['-1'].bg && tone(ravaa, 'gm') === shared.UNIT_TONES['-2'].bg);
  check('brighter above it', tone(baba, 'Kat') === shared.UNIT_TONES['1'].bg && tone(baba, 'Box') === shared.UNIT_TONES['2'].bg);
  check('NOS, or units not loaded: the plain colour', tone(baba, 'NOS') === shared.UNIT_TONES.unknown.bg && tone([], 'kg') === shared.UNIT_TONES.unknown.bg);
  eq('the selling unit goes first on the line', shared.unitsSellFirst({ units: ravaa, sellUnit: '500G' }).map((u) => u.code), ['500g', 'kg', 'Bag', '250g', '125g', 'gm']);
  check('already first: the same list', (() => { const it = { units: baba, sellUnit: 'Pkt' }; return shared.unitsSellFirst(it) === baba; })());
  eq('no units: none', shared.unitsSellFirst({}), []);
  for (const f of ['mobile/src/lib/useStockSuggest.ts', 'client/src/lib/useStockSuggest.ts']) {
    const src = rd(f);
    check(f + ': lines keep the selling unit first', (src.match(/unitsSellFirst\((item|hit)\)/g) || []).length === 2);
  }
  check('tablet: suggestion chips judged by the item\'s selling unit', rd('mobile/src/screens/BillScreen.tsx').includes('toneStyle(item.units, u.code, item.sellUnit)'));
  check('web: suggestion chips judged by the item\'s selling unit', rd('client/src/pages/BillPage.tsx').includes('toneCss(item.units, u.code, item.sellUnit)'));

  // Payment details as rows of the item list, figures under PRICE.
  const tab = rd('mobile/src/screens/BillScreen.tsx');
  const sheetEnd = tab.indexOf('</ScrollView>\n          <ScrollPad scrollTo={padScroll}');
  const sumAt = tab.indexOf('style={styles.sumBlock}');
  check('tablet: the payment rows are inside the item list, after its lines', sumAt > tab.indexOf('{shop.cart.map((line, index) => {') && sumAt < sheetEnd);
  check('tablet: no figures strip in the footer any more', !tab.includes('styles.sumRow') && !tab.includes('sumCell'));
  check('tablet: each row laid out like an item row', /function SumLine[\s\S]{0,600}styles\.colNo[\s\S]{0,80}styles\.colTick[\s\S]{0,200}styles\.colPrice[\s\S]{0,120}styles\.colIcon/.test(tab));
  const web = rd('client/src/pages/BillPage.tsx');
  check('web: the payment rows are the list\'s last item', web.indexOf('<li className="slip-sum"') > web.indexOf('{shop.cart.map((line, index) => {') && web.indexOf('<li className="slip-sum"') < web.indexOf('</ol>'));
  check('web: no figures strip over the bill details', !web.includes('className="sum-row"'));
  check('web: the rows on the line\'s own grid', rd('client/src/styles.css').includes('.sum-line {\n  display: grid;\n  grid-template-columns: 34px 26px minmax(0, 1fr) 34px 34px 104px 34px 34px;'));
  for (const [n, src] of [['tablet', tab], ['web', web]]) {
    check(n + ': rows for every bill with something on it, a walk-in too (build 121), never a quotation', src.includes('{!shop.quotationMode && shop.cart.some(lineHasSomething) ? ('));
    let from = src.indexOf(n === 'tablet' ? 'styles.sumBlock}>' : '<li className="slip-sum"');
    const order = ["t('sum.today')", "t('sum.old')", "t('sum.grand')", "t('sum.cash')", "t('sum.digital')", "t('sum.left')"].map((k) => (from = src.indexOf(k, from)));
    check(n + ': today, old balance, total, cash, digital, remaining, in that order', order.every((v, i) => v > 0 && (i === 0 || v > order[i - 1])), JSON.stringify(order));
  }
  build117b();
}

/* The rest of the shop's list of 21 Dec. */
function build117b() {
  const rd = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
  // A line with no price says "--", not 0.
  check('no price: "--"', shared.lineAmountText(2, 0) === '--' && shared.lineAmountText(2, 12.5) === '25', shared.lineAmountText(2, 0));
  const doc = shared.buildReceipt({
    no: 9, at: '2026-12-21T10:00:00.000Z', total: 100, paid: 100, balance: 0, showBalance: false,
    lines: [
      { itemId: 'a', nameKn: 'Sugar', nameEn: 'Sugar', qty: 1, rate: 0, unit: 'Kg' },
      { itemId: 'b', nameKn: 'Dal', nameEn: 'Dal', qty: 2, rate: 50, unit: 'kg' },
    ],
  }, { ...shared.DEFAULT_SETTINGS });
  const items = doc.rows.filter((r) => r.t === 'item' && r.no !== shared.EN_RECEIPT_LABELS.no);
  const said = JSON.stringify(items);
  check('receipt: the line with no price prints "--"', items[0] && items[0].amount === '--', said);
  check('receipt: Kg and kg print the same', !said.includes('Kg') && (said.match(/kg/g) || []).length >= 2, said);
  check('pdf and shared text use it too', rd('shared/src/billPdf.ts').includes('lineAmountText(line.qty, line.rate)') && rd('shared/src/link.ts').includes('lineAmountText(l.qty, l.rate)'));
  // One spelling per unit.
  const u = shared.unitText;
  const cases = [['Kg', 'kg'], ['KG', 'kg'], ['kg', 'kg'], ['500G', '500g'], ['Gm', 'gm'], ['ML', 'ml'], ['ltr', 'Ltr'], ['L', 'L'],
    ['1l', '1L'], ['pkt', 'Pkt'], ['PKT', 'Pkt'], ['box', 'Box'], ['BAG', 'Bag'], ['nos', 'NOS'], ['NOS', 'NOS'], ['', ''], [undefined, '']];
  for (const [a, b] of cases) check('unit ' + JSON.stringify(a) + ' shows as ' + b, u(a) === b, u(a));
  check('printedUnit spells it one way', shared.printedUnit({ unit: 'Kg', qty: 1 }) === 'kg' && shared.printedUnit({ qty: 2 }) === 'NOS');
  check('the unit buttons show the one spelling', rd('mobile/src/screens/BillScreen.tsx').includes("{(unitText(line.unit) || FALLBACK_UNIT) + ' ▾'}") && rd('client/src/pages/BillPage.tsx').includes('{unitText(line.unit) || FALLBACK_UNIT} ▾'));
  // History names the customer.
  const routes = rd('server/src/routes.ts');
  check('payments list carries the customer name', routes.includes('customerName: names.get(p.customerId)'));
  for (const p of ['mobile/src/screens/HistoryScreen.tsx', 'client/src/pages/HistoryPage.tsx']) {
    const s = rd(p);
    check(p + ': bills and payments name the customer', s.includes("(bill.customer?.name ? ' · ' + bill.customer.name : '')") && /(pay|p)\.customerName \? ' · ' \+ (pay|p)\.customerName/.test(s));
  }
  // Towns renamed for everyone in them.
  check('server: rename a town', routes.includes("api.post('/customers/towns/rename'"));
  for (const p of ['mobile/src/screens/CustomersScreen.tsx', 'client/src/pages/CustomersPage.tsx']) check(p + ': town headings rename', rd(p).includes('api.renameTown(townEdit.from, townEdit.to.trim())'));
  // Quotation-only switch first in This device.
  const set = rd('mobile/src/screens/SettingsScreen.tsx');
  check('tablet: quotation switch is the first thing under This device', set.indexOf('<QuoteOnlySwitch />') > set.indexOf("<SectionTitle>{t('set.deviceSection')}</SectionTitle>") && set.indexOf('<QuoteOnlySwitch />') < set.indexOf('{shop.serverUrl}</Text>'));
  // The pen stays out of text boxes in Write mode.
  const plugin = rd('mobile/plugins/withStylus.js');
  check('native: setTextPen, and the layout pass follows it', plugin.includes('@ReactMethod fun setTextPen(on: Boolean)') && plugin.includes('val want = ShridharNativeModule.textPenNow()'));
  check('bill: Write mode switches it off', rd('mobile/src/screens/BillScreen.tsx').includes("setBillWriting(newLines === 'ink')") && rd('mobile/App.tsx').includes("setBillShowing(working && app === 'billing' && tab === 'bill')"));
  // Type mode with a line turned to writing (build 119): the pen on it wrote into the line above.
  {
    const line = (over) => ({ itemId: 'a', nameKn: '', nameEn: '', qty: 1, rate: 0, ...over });
    const strips = (cart, writing) => cart.some((l) => shared.lineIsWriting(l, writing[l.itemId], 'text'));
    const star = line({ itemId: 'a', nameKn: 'Star', rate: 110, lastMode: 'text' });
    check('typed bill: its blank last line is no writing strip', !strips([star, line({ itemId: 'b' })], {}));
    check('typed bill: a line turned to writing is', strips([star, line({ itemId: 'b' })], { b: true }));
    const bs = rd('mobile/src/screens/BillScreen.tsx');
    const nat = rd('mobile/src/lib/native.ts');
    check('bill: tells the pen about its strips', bs.includes('const hasStrips = shop.cart.some((l) => lineIsWriting(l, writing[l.itemId], newLines));') && bs.includes('setBillStrips(hasStrips)'));
    check('bill: turning a line to writing takes the cursor out of the other box', bs.includes('if (!isWriting) Keyboard.dismiss();'));
    check('native: only while the bill shows, and Write mode keeps its own rule', nat.includes('mod?.setPenStrips?.(billShowing && !billWriting && billStrips)'));
  }
  // PDF items bigger and closer.
  check('pdf: items 16 pt in a narrower table', shared.PDF_TABLE_W === 404 && rd('shared/src/billPdf.ts').includes('const ITEM_SIZE = 16;'));
}

/** Build 120: a bill prints the boxes of its own language, and an empty box prints nothing. */
function build120() {
  const rd = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
  console.log('\nThe shop name on paper (build 120)');
  const live = { ...shared.DEFAULT_SETTINGS, shopName: 'Shridhar Kirani And General Stores', shopNameKn: '', footer: 'Thank you, Visit again!', footerKn: 'ಧನ್ಯವಾದಗಳು, ಮತ್ತೆ ಬನ್ನಿ!', shopAddress: 'Main Road', shopAddressKn: '', language: 'en', receiptKannada: true, gstin: '29ABCDE1234F1Z5', showGstin: false };
  const bill = { id: 'b', no: 7, at: '2026-12-24T09:00:00.000Z', lines: [{ itemId: 'a', nameKn: 'Star', nameEn: '', qty: 1, rate: 110 }], total: 110, paid: 110, balance: 0, showBalance: false, note: '' };
  const slip = { amount: 50, at: bill.at, customer: { name: 'Renu' }, balance: 0 };
  const texts = (s) => {
    const l = shared.receiptLabelsFor(shared.receiptLangOf(s));
    return {
      slip: JSON.stringify(shared.buildReceipt(bill, s, l).rows),
      pay: JSON.stringify(shared.buildPaymentReceipt(slip, s, l).rows),
      quote: JSON.stringify(shared.buildReceipt({ ...bill, kind: 'quotation' }, s, l).rows),
      pdf: JSON.stringify(shared.billPdfPages(bill, s, l)),
      longPdf: JSON.stringify(shared.billPdfPages({ ...bill, lines: Array.from({ length: 90 }, (_, i) => ({ ...bill.lines[0], itemId: 'x' + i })) }, s, l)),
      chat: shared.billAsText(bill, shared.shopNameOnPaper(s), l),
      payChat: shared.paymentAsText(slip, shared.shopNameOnPaper(s), l),
    };
  };
  const has = (t, w) => Object.entries(t).filter(([, v]) => v.includes(w)).map(([k]) => k).join();
  const every = 'slip,pay,quote,pdf,longPdf,chat,payChat';
  const now = texts(live);
  check("the shop's own settings: a Kannada bill with the Kannada name emptied has no shop name anywhere", has(now, 'Shridhar') === '', has(now, 'Shridhar'));
  check('nor the address of the other language', has(now, 'Main Road') === '', has(now, 'Main Road'));
  check('the Kannada footer still prints', has(now, 'ಧನ್ಯವಾದ') === 'slip,pay,quote,pdf,longPdf', has(now, 'ಧನ್ಯವಾದ'));
  check('a message starts with the bill, not a blank line', now.chat.startsWith(shared.receiptLabelsFor('kn').bill) && !now.payChat.startsWith('\n'), now.chat.slice(0, 30));
  check('a later PDF page has no loose dot before the bill number', !/"text":"\s*·/.test(now.longPdf));
  check('typed again, it is on all of them at once', has(texts({ ...live, shopNameKn: 'ಶ್ರೀಧರ್' }), 'ಶ್ರೀಧರ್') === every);
  const en = texts({ ...live, receiptKannada: false });
  check('an English bill prints the English name', has(en, 'Shridhar Kirani And General Stores') === every, has(en, 'Shridhar'));
  check('and none once that box is emptied, Kannada name or not', !/ಶ್ರೀಧರ್|Shridhar/.test(JSON.stringify(texts({ ...live, receiptKannada: false, shopName: '', shopNameKn: 'ಶ್ರೀಧರ್' }))));
  const bare = shared.buildReceipt(bill, { ...live, footerKn: '' }, shared.receiptLabelsFor('kn')).rows;
  check('emptied boxes leave no blank lines behind', !bare.some((r) => r.t === 'center' && !String(r.text).trim()) && bare[0].t === 'space', JSON.stringify(bare.slice(0, 3)));
  // The app: its own name on screen, and the settings say which boxes are printed.
  for (const p of ['mobile/App.tsx', 'mobile/src/screens/LoginScreen.tsx', 'mobile/src/screens/PersonLoginScreen.tsx', 'client/src/App.tsx', 'client/src/pages/LoginPage.tsx']) {
    check(p + ': a shop with no name shows the app\'s', rd(p).includes("shop.settings.shopNameKn, shop.lang) || shop.t('app.brand')"));
  }
  for (const p of ['mobile/src/screens/SettingsScreen.tsx', 'client/src/pages/SettingsPage.tsx']) {
    check(p + ': says which boxes are printed', rd(p).includes("receiptLangOf(shop.settings) === 'kn' ? t('set.slipNoteKn') : t('set.slipNoteEn')"));
  }
}

/* Build 121: the shop's list of 25 Dec. */
function build121() {
  console.log('\nBuild 121: cash and digital');
  const rd = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
  const { readPay, typePay, payInFull, paySplit, howSaid, moneyIn } = shared;
  const box = (paidInput = '', digitalInput = '') => ({ paidInput, digitalInput });
  const pays = (b, due, customer = true) => { const p = readPay(b, due, customer); return [p.cash, p.digital, p.left]; };
  // A customer: owes 700, 509 today, 1209 in all.
  eq('blank: nothing paid, all of it owed', pays(box(), 1209), [0, 0, 1209]);
  eq('Remaining typed 0: paid in full, in cash', pays(typePay('left', '0', box(), 1209, true), 1209), [1209, 0, 0]);
  eq('Remaining 1000: 209 in cash', pays(typePay('left', '1000', box(), 1209, true), 1209), [209, 0, 1000]);
  eq('digital 500 first, then Remaining 0: the rest is cash', pays(typePay('left', '0', typePay('digital', '500', box(), 1209, true), 1209, true), 1209), [709, 500, 0]);
  eq('cash 1209, then digital 500: 709 and 500, not 500 too much', pays(typePay('digital', '500', box('1209'), 1209, true), 1209), [709, 500, 0]);
  eq('digital 300, then cash 200: both kept, 709 left', pays(typePay('cash', '200', typePay('digital', '300', box(), 1209, true), 1209, true), 1209), [200, 300, 709]);
  eq('more cash than asked is money ahead', pays(typePay('cash', '1300', box(), 1209, true), 1209), [1300, 0, -91]);
  eq('Remaining -91 says the same', pays(typePay('left', '-91', box(), 1209, true), 1209), [1300, 0, -91]);
  eq('notes counted out', pays(typePay('cash', '100+50+20', box(), 1209, true), 1209), [170, 0, 1039]);
  eq('no amount, no change', [typePay('cash', 'abc', box(), 1209, true), typePay('left', '', box(), 1209, true), typePay('left', '1500', box(), 1209, true)], [null, null, null]);
  eq('Full in cash, Full digital', [pays(payInFull('cash', 1209, true), 1209), pays(payInFull('digital', 1209, true), 1209)], [[1209, 0, 0], [0, 1209, 0]]);
  // A box is worked out from what the boxes held before it was typed in, not after each key.
  const typed = (which, keys, from, due) => { let b = from; for (let i = 1; i <= keys.length; i++) b = typePay(which, keys.slice(0, i), from, due, true) ?? b; return b; };
  eq('typing 500 key by key ends as 500 typed at once', typed('digital', '500', box('1209'), 1209), typePay('digital', '500', box('1209'), 1209, true));
  // A walk-in pays in full; only how is asked.
  eq('a walk-in, untouched: all cash', pays(box(), 340, false), [340, 0, 0]);
  eq('digital 100: the rest cash', pays(typePay('digital', '100', box(), 340, false), 340, false), [240, 100, 0]);
  eq('cash 100: the rest digital', pays(typePay('cash', '100', box(), 340, false), 340, false), [100, 240, 0]);
  eq('more than the bill cannot be typed', typePay('digital', '400', box(), 340, false), null);
  eq('Full digital stays full when an item is added', pays(payInFull('digital', 340, false), 400, false), [0, 400, 0]);
  eq('an item taken off never leaves more digital than the bill', pays(box('', '300'), 200, false), [0, 200, 0]);
  eq('a bill from before says nothing of how', [paySplit(100, undefined), howSaid(100, undefined, { cash: 'Cash', digital: 'Digital' }, String)], [null, '']);
  eq('in words', [[100, 0], [100, 100], [500, 300], [0, 0]].map(([a, d]) => howSaid(a, d, { cash: 'Cash', digital: 'Digital' }, String)), ['Cash', 'Digital', 'Cash 200 + Digital 300', '']);
  eq('the day\'s money: bills and payments, no balance written in by hand', moneyIn([{ paid: 100, digital: 40 }, { paid: 50 }], [{ amount: 500, digital: 500 }, { amount: -900, kind: 'oldBalance' }]), { cash: 110, digital: 540 });
  // On paper.
  const st = { shopName: 'S', footer: '', paper: '58mm', language: 'en' };
  const bill = { no: 1, at: '2026-12-25T10:00:00Z', lines: [{ itemId: 'a', nameEn: 'Rice', nameKn: '', qty: 1, rate: 500 }], total: 500, paid: 500, balance: 200, previousBalance: 200, previousBalanceAt: '2026-12-20T10:00:00Z', showBalance: true, customer: { id: 'c', name: 'R', phone: '' } };
  const kv = (b) => shared.buildReceipt(b, st).rows.filter((r) => r.t === 'kv').map((r) => r.left + '|' + r.right);
  check('paid in cash prints Paid (Cash)', kv({ ...bill, digital: 0 }).includes('Paid (Cash)|500'), JSON.stringify(kv({ ...bill, digital: 0 })));
  const mix = kv({ ...bill, digital: 300 });
  const at = mix.indexOf('Paid|500');
  check('both ways: Paid, then Cash and Digital under it', at > 0 && mix[at + 1] === 'Cash|200' && mix[at + 2] === 'Digital|300', JSON.stringify(mix));
  check('an older bill prints as it did', kv(bill).includes('Paid|500'));
  check('the old balance keeps its date on paper', kv(bill).some((l) => /^Old bal\. 20 Dec/.test(l) || /Old bal.*20/.test(l)), JSON.stringify(kv(bill)));
  check('a payment slip says how', shared.buildPaymentReceipt({ amount: 500, digital: 500, at: bill.at, customer: null, balance: 0 }, st, shared.receiptLabelsFor('en')).rows.some((r) => r.t === 'kv' && r.left === 'Received (Digital)'));

  console.log('\nBuild 121: the open bills');
  const cust = (id, balance, lastVisit = '2026-12-20T10:00:00Z') => ({ id, name: id, phone: '', balance, lastVisit });
  eq('the old balance has a date at once', [shared.owedSince(cust('a', 700)), shared.owedSince(cust('a', 0)), shared.owedSince(cust('a', -50)), shared.owedSince(null)], ['2026-12-20T10:00:00Z', null, null, null]);
  const d = (id, more) => ({ ...shared.emptyDraft(id), ...more });
  const list = [d('t1', { customer: cust('a', 700) }), d('t2', { customer: cust('b', 90) }), d('t3', { customer: cust('a', 700), editsBill: { no: 5 } }), d('t4', { customer: cust('c', 0) })];
  eq('who still has none', shared.undatedCustomers(list), 'a,b');
  const dated = shared.dateBalances(list, 'a', '2026-12-21T10:00:00Z');
  eq('the answer goes to their bill, whichever tab is showing; never to a bill being edited', dated.map((x) => x.customerBalanceAt ?? null), ['2026-12-21T10:00:00Z', null, null, null]);
  check('nothing to say: the same list', shared.dateBalances(list, 'a', null) === list && shared.dateBalances(dated, 'a', '2026-12-21T10:00:00Z') === dated);
  // A slow save: the shopkeeper moved to another bill meanwhile.
  const tabs = { list: [d('t1'), d('t2'), d('t3')], activeId: 't2' };
  const saved = shared.closeSaved(tabs, tabs.list[0], 'new');
  eq('the bill that was saved closes, not the one now showing', [saved.list.map((x) => x.id), saved.activeId], [['t2', 't3'], 't2']);
  eq('saved while showing: on to its neighbour', (({ list: l, activeId }) => [l.map((x) => x.id), activeId])(shared.closeSaved({ ...tabs, activeId: 't1' }, tabs.list[0], 'new')), [['t2', 't3'], 't2']);
  const only = shared.closeSaved({ list: [tabs.list[0]], activeId: 't1' }, tabs.list[0], 'new');
  check('the only bill is cleared where it is', only.list.length === 1 && only.activeId === 't1' && only.list[0].draftId !== tabs.list[0].draftId);
  check('already another bill in that tab: left alone', shared.closeSaved(tabs, { id: 't1', draftId: 'someone-else' }, 'new') === tabs);
  for (const app of ['mobile', 'client']) {
    const src = rd(app + '/src/lib/useShop.tsx');
    check(app + ': every save closes its own tab', (src.match(/closeSaved\(prev, active, nextLineId\('bill'\)\)/g) ?? []).length === 3);
    check(app + ': how it was paid goes with the bill, new and edited', (src.match(/digital: options\.digital/g) ?? []).length === 2);
    const sug = rd(app + '/src/lib/useStockSuggest.ts');
    check(app + ': the cost under a line comes from the item\'s units, wherever it was picked', !/units\[line\.itemId\]\?\.find/.test(sug) && /const costFor[\s\S]{0,400}unitsFor\(line\)\.find/.test(sug));
    const page = rd(app === 'mobile' ? 'mobile/src/screens/BillScreen.tsx' : 'client/src/pages/BillPage.tsx');
    check(app + ': how many are ticked stands in the heading, beside the tick box', page.includes("t('bill.ticked', { n: givenCount, of: written.length })"));
    check(app + ': a box that is no amount stops the save', page.includes("setError(t('sum.bad'));"));
    const who = rd(app === 'mobile' ? 'mobile/src/screens/CustomersScreen.tsx' : 'client/src/pages/CustomersPage.tsx');
    check(app + ': Receive payment asks cash and digital', who.includes("t('pay.cash')") && who.includes("t('pay.digital')") && who.includes('digital: payDigital ?? 0'));
  }

  const webDialog = rd('client/src/components/Dialog.tsx');
  check('web: a dialog takes the cursor once, as it opens, not after every key', /panel\.current\?\.focus\(\);[\s\S]{0,120}\}, \[\]\);/.test(webDialog) && !webDialog.includes('}, [onClose]);'));
  check('web: messages stand above the lines, not beside them', /\.slip-pane \{[^}]*flex-direction: column;/.test(rd('client/src/styles.css')));

  console.log('\nBuild 121: no window over another screen (the app that looked stuck)');
  const app = rd('mobile/App.tsx');
  check('every billing tab says whether it is the one showing', app.includes('<ScreenShowing.Provider value={active && front}>') && app.includes("<ScreenShowing.Provider value={tab === 'bill' && app === 'billing'}>"));
  for (const f of ['Dialog', 'CameraScan']) {
    check(f + ': shows only while its screen does', /visible: wanted/.test(rd('mobile/src/components/' + f + '.tsx')) && rd('mobile/src/components/' + f + '.tsx').includes('const visible = useScreenShowing() && wanted;'));
  }
  const modals = [];
  const walk = (dir) => { for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) { const p = dir + '/' + e.name; if (e.isDirectory()) walk(p); else if (/\.tsx$/.test(e.name) && rd(p).includes('<Modal')) modals.push(e.name); } };
  walk('mobile/src');
  eq('no other window in the app but the header\'s calculator', modals.sort(), ['Calculator.tsx', 'CameraScan.tsx', 'Dialog.tsx']);
  check('Edit bill from a profile closes the profile', rd('mobile/src/screens/CustomersScreen.tsx').includes('onOpenBill={() => { setOpen(null); onOpenBill?.(); }}'));

  console.log('\nBuild 121: labels');
  eq('the roll as asked', shared.readLabelRoll({ heightMm: '25', gapMm: '3.5', topMm: '0' }), { heightMm: 25, gapMm: 3.5, topMm: 0 });
  eq('nothing sent, or nonsense: the usual', [shared.readLabelRoll({}), shared.readLabelRoll({ heightMm: 900, gapMm: 'x', topMm: 99 })], [{ heightMm: 25, gapMm: 3, topMm: 2 }, { heightMm: 25, gapMm: 3, topMm: 2 }]);
  const lab = { code: '8901725010218', modules: '101'.repeat(31) + '10', title: 'Players', price: 'Rs 110' };
  eq('a wider gap is more paper after each label', shared.buildBarcodeLabel(lab, { paper: '58mm' }, { gapMm: 4 }).height, 232);
  eq('no space at the top when asked for none', shared.buildBarcodeLabel(lab, { paper: '58mm' }, { topMm: 0 }).height, 224);
  check('the stock tab passes on the roll it is sent', rd('mobile/src/screens/StockScreen.tsx').includes('readLabelRoll(msg as'));
}

/** Build 122: one heading height, time to type a quantity, the old balance in the bill or out of it. */
function build122() {
  const rd = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  const { GroupWait, GROUP_WAIT_MS, GROUP_BOX_MS, GROUP_LEFT_MS } = shared;

  console.log('\nBuild 122: an item waits before it joins its group');
  const set = (s) => [...s].sort();
  const w = new GroupWait();
  w.pick('a', 0);
  eq('just picked: it stays', [set(w.turn(10).free), set(w.turn(10).held), w.turn(10).again], [[], ['a'], GROUP_WAIT_MS - 10]);
  w.touch('a', 5000);
  eq('its quantity typed: it waits from then again', [set(w.turn(GROUP_WAIT_MS + 100).free), w.turn(GROUP_WAIT_MS + 100).again], [[], 4900]);
  w.pick('b', 6000);
  const one = w.turn(5000 + GROUP_WAIT_MS);
  eq('left alone long enough: it goes, and the next one still waits', [set(one.free), set(one.held), one.again], [['a'], ['b'], 1000]);
  check('once gone it is not waiting', !w.has('a') && w.has('b') && w.any);
  w.touch('z', 1);
  check('a line that was never waiting does not start to', !w.has('z'));
  w.box(true, 10000);
  eq('the cursor in a quantity box: nothing moves', [set(w.turn(25000).free), w.turn(25000).again], [[], 10000 + GROUP_BOX_MS - 25000]);
  w.touch('b', 28000);
  eq('still typing there: longer', [set(w.turn(31000).free), w.turn(31000).again], [[], 28000 + GROUP_BOX_MS - 31000]);
  w.box(false, 40000);
  eq('leaving the box: a moment to reach the next one', [set(w.turn(40500).free), w.turn(40500).again], [[], GROUP_LEFT_MS - 500]);
  eq('then it goes', [set(w.turn(40000 + GROUP_LEFT_MS).free), w.any, w.turn(50000).again], [['b'], false, null]);
  const left = new GroupWait();
  left.pick('c', 0); left.box(true, 100);
  eq('a box left with the cursor in it does not hold the bill for ever', set(left.turn(100 + GROUP_BOX_MS).free), ['c']);
  left.pick('d', 0); left.clear();
  check('the switch moved by hand: nothing waits', !left.any);

  const L = (itemId, category) => ({ itemId, nameEn: itemId, nameKn: '', qty: 1, rate: 1, ...(category ? { category } : {}) });
  const ids = (l) => l.map((x) => x.itemId).join(' ');
  const bill = [L('Star', 'Pan'), L('Rice', 'Dal'), L('Siddu', 'Pan'), L('Toor', 'Dal'), L('blank')];
  eq('all grouped, none waiting', ids(shared.groupLinesByCategory(bill)), 'Star Siddu Rice Toor blank');
  eq('one waiting keeps its place, the others group round it', ids(shared.groupLinesByCategory(bill, new Set(['Siddu']))), 'Star Rice Siddu Toor blank');
  eq('the last one waiting', ids(shared.groupLinesByCategory(bill, new Set(['Toor']))), 'Star Siddu Rice Toor blank');
  check('all waiting: the same array', shared.groupLinesByCategory(bill, new Set(['Star', 'Rice', 'Siddu', 'Toor'])) === bill);
  const d = { ...shared.emptyDraft('t'), lines: bill };
  check('a bill whose lines all wait is the same bill', shared.groupDraft(d, new Set(bill.map((l) => l.itemId))) === d);
  eq('grouped while one waited, the written order comes back', ids(shared.ungroupDraft(shared.groupDraft(shared.groupDraft(d, new Set(['Siddu'])))).lines), ids(bill));
  for (const app of ['mobile', 'client']) {
    const src = rd(app + '/src/lib/useShop.tsx');
    const pick = src.slice(src.indexOf('const pickStockItem = '), src.indexOf('const addBlankLine = '));
    check(app + ': a pick does not move the line', !/groupDraft\(|groupLinesByCategory\(/.test(pick) && pick.includes('groupWait.pick(l.itemId, Date.now());'));
    check(app + ': a quantity, rate or price typed gives it more time', (src.match(/groupWait\.touch\(existing\.itemId, Date\.now\(\)\);/g) ?? []).length === 4);
    check(app + ': saved and printed in its group all the same', src.includes('const lines = linesForPaper(cart).filter(lineHasSomething)'));
    const page = rd(app === 'mobile' ? 'mobile/src/screens/BillScreen.tsx' : 'client/src/pages/BillPage.tsx');
    check(app + ': the preview too', page.includes('lines: roundLines(shop.linesForPaper(written),'));
    check(app + ': every number box says when the cursor is in it', (page.match(/shop\.lineBox\(true\)/g) ?? []).length === 4 && (page.match(/shop\.lineBox\(false\)/g) ?? []).length === 4, String((page.match(/shop\.lineBox\((true|false)\)/g) ?? []).length));
  }

  console.log('\nBuild 122: the heading row keeps one height');
  const tablet = rd('mobile/src/screens/BillScreen.tsx');
  const css = rd('client/src/styles.css');
  check('tablet: a fixed height, not padding round what is in it', /slipHead: \{[^}]*height: SLIP_HEAD_H,/.test(tablet) && !/slipHead: \{[^}]*paddingVertical/.test(tablet));
  check('tablet: the count is laid over the ITEM cell', /tickCount: \{\n\s*position: 'absolute'/.test(tablet));
  check('web: the same', /\.slip-head \{[^}]*height: 42px;/.test(css) && /\.tick-count \{\n\s*position: absolute;/.test(css) && /\.slip-head-desc \{[^}]*position: relative;/.test(css));

  console.log('\nBuild 122: the old balance in the bill, or out of it');
  const { keepsBalanceDate, payWithoutOld, owedSince } = shared;
  eq('which bills leave its date alone', [
    { total: 500, paid: 500 }, { balanceOut: true, total: 500, paid: 500 }, { balanceOut: true, total: 500, paid: 200 }, { balanceOut: true, total: 500, paid: 700 },
  ].map(keepsBalanceDate), [false, true, false, false]);
  const box = (paidInput = '', digitalInput = '') => ({ paidInput, digitalInput });
  eq('paid in full with it: in full without it', payWithoutOld(box('1200'), 1200, 500), box('500'));
  eq('the digital part kept, up to the bill', [payWithoutOld(box('1200', '300'), 1200, 500), payWithoutOld(box('1200', '1200'), 1200, 500)], [box('500', '300'), box('500', '500')]);
  eq('nothing paid stays nothing paid', payWithoutOld(box(), 1200, 500), box());
  eq('an amount typed stays as typed', payWithoutOld(box('300', '100'), 1200, 500), box('300', '100'));
  const c = { balance: 700, lastVisit: '2026-12-28T10:00:00Z' };
  eq('their last bill left it out: only the server knows the date', [owedSince(c), owedSince({ ...c, balanceOutAt: c.lastVisit }), owedSince({ ...c, balanceOutAt: '2026-12-20T10:00:00Z' })], [c.lastVisit, null, c.lastVisit]);
  const out = { ...shared.emptyDraft('t'), balanceOut: true };
  check('it lives through a restart, and goes to the other devices', shared.reviveDraft(JSON.parse(JSON.stringify(out))).balanceOut === true && shared.draftForDevices(out).balanceOut === true);
  check('a bill with it in says nothing', !('balanceOut' in JSON.parse(JSON.stringify(shared.draftForDevices(shared.emptyDraft('t'))))));

  const st = { shopName: 'S', footer: '', paper: '58mm', language: 'en' };
  const b = { no: 1, at: '2026-12-28T10:00:00Z', lines: [{ itemId: 'a', nameEn: 'Rice', nameKn: '', qty: 1, rate: 500 }], total: 500, paid: 500, digital: 0, balance: 700, previousBalance: 700, previousBalanceAt: '2026-12-20T10:00:00Z', showBalance: false, balanceOut: true, customer: { id: 'c', name: 'R', phone: '' } };
  const kv = (x) => shared.buildReceipt(x, st).rows.filter((r) => r.t === 'kv').map((r) => r.left + '|' + r.right);
  const paidUp = kv(b);
  check('on paper: TOTAL is this bill alone, then how it was paid', paidUp.some((l) => /^TOTAL\|.*500$/i.test(l)) && paidUp.includes('Paid (Cash)|500'), JSON.stringify(paidUp));
  check('and nothing about the old balance', !paidUp.some((l) => /bal/i.test(l)), JSON.stringify(paidUp));
  const part = kv({ ...b, paid: 200, balance: 1000 });
  check('part unpaid: what is left of this bill', part.includes('Balance of this bill|300') && !part.some((l) => /1,?000|700/.test(l)), JSON.stringify(part));
  check('in Kannada too', shared.receiptLabelsFor('kn').billLeft === 'ಈ ಬಿಲ್ ಬಾಕಿ');
  check('a walk-in bill prints as it did', !kv({ ...b, balanceOut: undefined, customer: undefined }).some((l) => /^Paid/.test(l)));
  const say = (x) => shared.billAsText({ ...x, showRate: true }, 'S', shared.receiptLabelsFor('en'));
  check('in the WhatsApp text the same', say({ ...b, paid: 200, balance: 1000 }).includes('Balance of this bill: ₹300') && !/1,000|₹700/.test(say({ ...b, paid: 200, balance: 1000 })), say({ ...b, paid: 200 }));
  for (const app of ['mobile', 'client']) {
    const page = rd(app === 'mobile' ? 'mobile/src/screens/BillScreen.tsx' : 'client/src/pages/BillPage.tsx');
    check(app + ': the button on the row, both ways', page.includes("oldOut ? t('sum.putOld') : t('sum.takeOld')") && page.includes('shop.setBalanceOut(!oldOut);'));
    check(app + ': saved and previewed with the choice', (page.match(/\.\.\.\(oldOut \? \{ balanceOut: true \} : \{\}\),/g) ?? []).length === 2);
    check(app + ': the bill asks for its own lines alone', page.includes('const showBalance = shop.printBalance && !oldOut;') && page.includes('(oldOut ? 0 : Math.max(walkIn, 0))'));
    const src = rd(app + '/src/lib/useShop.tsx');
    check(app + ': a new bill and an edited one send it', (src.match(/\.\.\.\(options\.balanceOut && billTo \? \{ balanceOut: true \} : \{\}\),/g) ?? []).length === 2);
    check(app + ': another customer, or a quotation, starts with it in', (src.match(/balanceOut: undefined/g) ?? []).length === 4);
  }
}

/** Build 123: an amount box opens the number pad, not the whole keyboard. */
function build123() {
  console.log('\nBuild 123: the number pad for every amount');
  // What React Native's Android side knows; any other name opens the whole keyboard without a word.
  const ANDROID = ['default', 'numeric', 'number-pad', 'decimal-pad', 'phone-pad', 'email-address', 'url', 'visible-password'];
  const used = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
      const p = dir + '/' + e.name;
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.tsx$/.test(e.name)) continue;
      const src = fs.readFileSync(path.join(ROOT, p), 'utf8');
      for (const m of src.matchAll(/keyboardType=(?:"([^"]*)"|\{([^}]*)\})/g)) {
        for (const k of m[1] ? [m[1]] : [...m[2].matchAll(/'([^']*)'/g)].map((x) => x[1])) used.push([e.name, k]);
      }
    }
  };
  walk('mobile/src');
  eq('every keyboard asked for is one Android has', used.filter(([, k]) => !ANDROID.includes(k)), []);
  check('and they were found', used.length >= 20, String(used.length));
  const box = (f, mark) => { const s = fs.readFileSync(path.join(ROOT, f), 'utf8'); const i = s.indexOf(mark); return s.slice(Math.max(0, i - 500), i); };
  check('Remaining on a bill: the number pad, with a minus', box('mobile/src/screens/BillScreen.tsx', "value={payShown('left')}").includes('keyboardType="numeric"'));
  check('Update balance: the same', fs.readFileSync(path.join(ROOT, 'mobile/src/screens/CustomersScreen.tsx'), 'utf8').includes("keyboardType={pay.set ? 'numeric' : 'decimal-pad'}"));
  eq('money ahead can still be typed', shared.typePay('left', '-50', { paidInput: '' }, 500, true), { paidInput: '550', digitalInput: '' });
}

async function main() {
  build123();
  build122();
  build121();
  build120();
  build117();
  build116();
  build115();
  offlineFlag();
  build114();
  build111();
  build110();
  timeline();
  gifts();
  build105();
  calcBilling();
  paymentSlips();
  build101();
  quotationEdits();
  priceTellsQty();
  steady();
  receipt();
  perItemRounding();
  receiptStyleRules();
  screens();

  fs.mkdirSync(DATA, { recursive: true });
  const child = spawn(
    process.execPath,
    [path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(ROOT, 'server', 'src', 'index.ts')],
    {
      cwd: path.join(ROOT, 'server'),
      env: {
        ...process.env, PORT: String(PORT), DATA_DIR: DATA, AUTH_PIN: PIN, MONGO_URI: '',
        JWT_SECRET: 'fastbillstest-secret', NODE_ENV: 'test', STOCK_URL: '', LINK_KEY: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });

  const base = 'http://127.0.0.1:' + PORT + '/api';
  let token = '';
  const call = async (p, method = 'GET', body) => {
    const res = await fetch(base + p, {
      method,
      headers: {
        ...(token ? { authorization: 'Bearer ' + token } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, body: json };
  };

  try {
    let up = false;
    for (let i = 0; i < 180 && !up; i++) {
      await sleep(500);
      try { up = (await fetch(base + '/health')).status === 200; } catch { /* not yet */ }
    }
    check('the server started', up, log.slice(-300));
    if (!up) return;
    token = (await call('/auth/login', 'POST', { pin: PIN })).body.token;

    console.log('\nRounding: billing\'s own setting');
    // The migration runs at start; give it a beat. With the stock link off it settles on 0.
    let s = (await call('/settings')).body;
    for (let i = 0; i < 20 && s.roundTo == null; i++) { await sleep(100); s = (await call('/settings')).body; }
    eq('with the link off, the first start stores 0', s.roundTo, 0);
    eq('an odd step is refused', (await call('/settings', 'PUT', { roundTo: 3 })).status, 400);
    eq('5 is accepted', (await call('/settings', 'PUT', { roundTo: 5 })).body.roundTo, 5);
    const r5 = (await call('/bills', 'POST', { lines: [{ itemId: 'x', qty: 1, rate: 152 }, { itemId: 'y', qty: 1, rate: 152 }] })).body;
    eq('each line is rounded by billing\'s setting', r5.lines.map((l) => shared.lineAmount(l.qty, l.rate)), [150, 150]);
    eq('the total is their sum (not 304 rounded to 305)', r5.total, 300);
    eq('no roundOff on a new bill', r5.roundOff, undefined);
    eq('and roundTo which step', r5.roundTo, 5);
    await call('/settings', 'PUT', { roundTo: 1 });
    const slab = (await call('/bills', 'POST', { lines: [{ itemId: 'w', qty: 12, rate: 9.17 }] })).body;
    eq('a slab line, 12 at 9.17, saves as 110', shared.lineAmount(slab.lines[0].qty, slab.lines[0].rate) + '/' + slab.total, '110/110');
    eq('keeping its quantity', slab.lines[0].qty, 12);
    await call('/settings', 'PUT', { roundTo: 10 });
    const r10 = (await call('/bills', 'POST', { lines: [{ itemId: 'x', qty: 1, rate: 155 }] })).body;
    eq('to ten, 155 goes up', r10.total + '/' + r10.roundOff + '/' + r10.roundTo, '160/undefined/10');
    await call('/settings', 'PUT', { roundTo: 0 });
    const r0 = (await call('/bills', 'POST', { lines: [{ itemId: 'x', qty: 1, rate: 152 }] })).body;
    eq('no step: exact, roundTo 0 and no roundOff', r0.total + '/' + r0.roundTo + '/' + r0.roundOff, '152/0/undefined');
    eq('the setting survives a reread', (await call('/settings')).body.roundTo, 0);

    console.log('\nSaving twice is one bill (clientId)');
    const cust = (await call('/customers', 'POST', { name: 'Twice', phone: '9000000555' })).body;
    const body = {
      lines: [{ itemId: 'a', qty: 2, rate: 50 }], customerId: cust.id, paid: 0, clientId: 'draft_abc',
    };
    const first = await call('/bills', 'POST', body);
    eq('the first save makes a bill', first.status, 201);
    const again = await call('/bills', 'POST', body);
    eq('the same clientId again answers 200', again.status, 200);
    eq('with the same bill', again.body.no, first.body.no);
    const racing = await Promise.all([1, 2, 3].map(() =>
      call('/bills', 'POST', { ...body, clientId: 'draft_race' })));
    eq('three at once: one made, two answered with it',
      racing.map((r) => r.status).sort(), [200, 200, 201]);
    eq('all the same number', new Set(racing.map((r) => r.body.no)).size, 1);
    const owed = (await call('/customers/' + cust.id)).body.customer;
    eq('the customer was charged twice, not five times', owed.balance, 200);
    eq('and has two bills', owed.billCount, 2);
    const other = await call('/bills', 'POST', { ...body, clientId: 'draft_other' });
    eq('a different clientId is a different bill', other.status === 201 && other.body.no !== first.body.no, true);
    console.log('\nA picked line keeps its stock category (build 114)');
    const cat = (await call('/bills', 'POST', { lines: [
      { itemId: 's', nameEn: 'Star', qty: 1, rate: 10, unit: 'pc', stockItemId: 'st1', category: 'Chocolate' },
      { itemId: 'f', nameKn: 'free', qty: 1, rate: 5, category: 'Stray' },
      { itemId: 'o', nameKn: 'old', qty: 1, rate: 5 },
    ] })).body;
    eq('saved beside its stock id; never on a line without one; absent on an old-style line',
      cat.lines.map((l) => l.category), ['Chocolate', undefined, undefined]);
    const catBack = (await call('/bills/' + cat.no)).body;
    eq('and read back with the bill, lines in the order sent', (catBack.bill || catBack).lines.map((l) => l.itemId + ':' + (l.category || '')), ['s:Chocolate', 'f:', 'o:']);
    const none = await call('/bills', 'POST', { lines: [{ itemId: 'a', qty: 1, rate: 1 }] });
    eq('no clientId saves as it always did', none.status, 201);
    eq('the clientId is kept on the bill', first.body.clientId, 'draft_abc');

    console.log('\nUpdate balance (build 105)');
    const abhi = (await call('/customers', 'POST', { name: 'Abhishek', phone: '9000000777' })).body;
    await call('/bills', 'POST', { lines: [{ itemId: 'u1', qty: 1, rate: 290 }], customerId: abhi.id, paid: 0 });
    eq('he owes 290', (await call('/customers/' + abhi.id)).body.customer.balance, 290);
    const raised = await call('/customers/' + abhi.id + '/set-balance', 'POST', { balance: 500, note: 'Balance set to 500' });
    eq('set to 500: recorded', raised.status, 201);
    eq('as 210 added to his balance', raised.body.payment.kind + ' ' + raised.body.payment.amount, 'oldBalance -210');
    eq('it says what it was before', raised.body.before, 290);
    eq('and he owes 500', raised.body.customer.balance, 500);
    const back = await call('/customers/' + abhi.id + '/set-balance', 'POST', { balance: 100, at: '2020-06-01T10:00:00.000Z' });
    eq('back-dated (build 108): still from what he owes now', back.body.before, 500);
    eq('so 400 is recorded as paid, on that day', back.body.payment.amount + ' ' + back.body.payment.at.slice(0, 10), '400 2020-06-01');
    eq('and the total is exactly what was typed', back.body.customer.balance, 100);
    const ravi = (await call('/customers', 'POST', { name: 'Ravi', phone: '9000000778' })).body;
    await call('/bills', 'POST', { lines: [{ itemId: 'u2', qty: 1, rate: 290 }], customerId: ravi.id, paid: 0 });
    const down = await call('/customers/' + ravi.id + '/set-balance', 'POST', { balance: 90 });
    eq('owes 290, set to 90: a payment of 200', down.body.payment.amount + ' ' + (down.body.payment.kind ?? 'payment'), '200 payment');
    eq('and he owes 90', down.body.customer.balance, 90);
    const same = await call('/customers/' + ravi.id + '/set-balance', 'POST', { balance: 90 });
    eq('the same again records nothing', same.status + ' ' + same.body.payment, '200 null');
    eq('an unknown customer is a 404', (await call('/customers/nobody/set-balance', 'POST', { balance: 5 })).status, 404);
    eq('a balance that is not a number is refused', (await call('/customers/' + ravi.id + '/set-balance', 'POST', { balance: 'lots' })).status, 400);

    // Build 115: a balance update or a payment is a visit; the preferred name is kept.
    const renu = (await call('/customers', 'POST', { name: 'Renuka Begur', phone: '9000000779', preferredName: 'Renu' })).body;
    eq('a preferred name is saved', renu.preferredName, 'Renu');
    eq('no visit yet', renu.lastVisit ?? null, null);
    await call('/customers/' + renu.id + '/set-balance', 'POST', { balance: 886 });
    const listed = (await call('/customers')).body.find((c) => c.id === renu.id);
    check('a balance update is a visit: in the list', !!listed.lastVisit && Date.now() - new Date(listed.lastVisit).getTime() < 60_000, String(listed.lastVisit));
    const kept = (await call('/customers/' + renu.id, 'PUT', { name: 'Renuka Begur', phone: '9000000779' })).body;
    eq('an older app saving without it keeps the preferred name', kept.preferredName, 'Renu');
    const cleared = (await call('/customers/' + renu.id, 'PUT', { name: 'Renuka Begur', phone: '9000000779', preferredName: '' })).body;
    check('and an empty one clears it', !cleared.preferredName, JSON.stringify(cleared.preferredName));
    const paidAt = '2026-12-20T13:30:00.000Z';
    await call('/customers/' + ravi.id + '/payments', 'POST', { amount: 10, at: paidAt });
    const raviNow = (await call('/customers/' + ravi.id)).body.customer;
    check('a payment is a visit too', raviNow.lastVisit >= paidAt, raviNow.lastVisit);

    console.log('\nThe total transaction in the customer list (build 110)');
    {
      const oc = (await call('/customers', 'POST', { name: 'Old Book Okka', phone: '9000000790' })).body;
      await call('/bills', 'POST', { lines: [{ itemId: 'o1', qty: 1, rate: 1341 }], customerId: oc.id, paid: 0 });
      await call('/bills', 'POST', { lines: [{ itemId: 'o2', qty: 1, rate: 2371 }], customerId: oc.id, paid: 0 });
      const ob = await call('/customers/' + oc.id + '/old-balance', 'POST', { amount: 10647 });
      await call('/customers/' + oc.id + '/payments', 'POST', { amount: 7871 });
      const extra = await call('/customers/' + oc.id + '/old-balance', 'POST', { amount: 50 });
      await call('/payments/' + extra.body.payment.id + '/cancel', 'POST', {});
      const listed = (await call('/customers')).body.find((c) => c.id === oc.id);
      eq('the list carries each customer\'s old balance, less any cancelled', listed.oldBalance, 10647);
      eq('so the list and the profile say the same total', shared.customerTotal(listed), 14359);
      eq('and the balance is what it was', listed.balance, 6488);
      const prof = (await call('/customers/' + oc.id)).body;
      eq('the profile\'s customer has it too', prof.customer.oldBalance, 10647);
      eq('profile: total 14,359, paid 7,871, balance 6,488', shared.customerTotals(prof.customer, prof.payments), { total: 14359, paid: 7871, balance: 6488, old: 10647 });
      eq('Update balance up counts as an old balance', (await call('/customers')).body.find((c) => c.id === abhi.id).oldBalance, 210);
      eq('and one who never had one, 0', (await call('/customers')).body.find((c) => c.id === ravi.id).oldBalance, 0);
      const found = (await call('/customers/search?q=Old%20Book')).body.find((c) => c.id === oc.id);
      eq('the bill\'s customer search has it too', found && found.oldBalance, 10647);
      check('it was entered as a payment of minus that much', ob.body.payment.amount === -10647);
      // More than the hundred payments the profile lists: the old balance still counts in full.
      const many = (await call('/customers', 'POST', { name: 'Many Payments', phone: '9000000791' })).body;
      await call('/customers/' + many.id + '/old-balance', 'POST', { amount: 1000, at: '2020-01-01T10:00:00.000Z' });
      for (let i = 0; i < 105; i++) await call('/customers/' + many.id + '/payments', 'POST', { amount: 1 });
      eq('every payment counts, not only the newest hundred', (await call('/customers')).body.find((c) => c.id === many.id).oldBalance, 1000);
      eq('the profile too', (await call('/customers/' + many.id)).body.customer.oldBalance, 1000);
    }

    console.log('\nDiwali gifts over the API (build 106)');
    const gc = (await call('/customers', 'POST', { name: 'Gift Guru', phone: '9000000779' })).body;
    const given = await call('/customers/' + gc.id + '/gift', 'POST', { year: 2026, given: true, note: 'Sweets box' });
    eq('a gift is marked', given.status + ' ' + JSON.stringify(given.body.customer.gifts.map((g) => [g.year, g.note])), '200 [[2026,"Sweets box"]]');
    await call('/customers/' + gc.id + '/gift', 'POST', { year: 2025, given: true });
    const edited = (await call('/customers', 'POST', { id: gc.id, name: 'Gift Guru Anna', phone: '9000000779' })).body;
    eq('editing the customer keeps their gifts, newest first', (edited.gifts ?? []).map((g) => g.year), [2026, 2025]);
    eq('and the profile shows them', (await call('/customers/' + gc.id)).body.customer.gifts.length, 2);
    const undone = await call('/customers/' + gc.id + '/gift', 'POST', { year: 2026, given: false });
    eq('taking one back leaves the other', undone.body.customer.gifts.map((g) => g.year), [2025]);
    eq('marking the same year twice keeps one', (await call('/customers/' + gc.id + '/gift', 'POST', { year: 2025, given: true, note: 'Again' })).body.customer.gifts.map((g) => g.note ?? ''), ['Again']);
    eq('an unknown customer is a 404', (await call('/customers/nobody/gift', 'POST', { year: 2026, given: true })).status, 404);
    eq('a silly year is refused', (await call('/customers/' + gc.id + '/gift', 'POST', { year: 1999, given: true })).status, 400);

    console.log('\nBills open on other devices (build 111)');
    const lv = (body) => ({ device: 'tab-A', deviceName: 'Ravi', total: 92, draft: { draftId: 'd_live1', customer: null, typed: { name: '', nameKn: '', phone: '' }, paidInput: '', note: '', lines: [{ itemId: 'l1', nameEn: 'Sugar', nameKn: '', qty: 2, rate: 46 }] }, ...body });
    eq('a device sends its open bill', (await call('/live/drafts/d_live1', 'PUT', lv({}))).body.taken, null);
    eq('its own device does not list it', (await call('/live/drafts?device=tab-A')).body.drafts.length, 0);
    const seen = (await call('/live/drafts?device=tab-B')).body.drafts;
    eq('another device does, with who sent it and the total', seen.map((e) => e.deviceName + ' ' + e.total + ' ' + e.draft.lines.length), ['Ravi 92 1']);
    eq('a mismatched id is refused', (await call('/live/drafts/other', 'PUT', lv({}))).status, 400);
    const took = await call('/live/drafts/d_live1/take', 'POST', { device: 'tab-B', deviceName: 'Counter' });
    eq('another device takes it over', took.status + ' ' + took.body.draft.lines[0].nameEn, '200 Sugar');
    eq('nobody else can take it twice', (await call('/live/drafts/d_live1/take', 'POST', { device: 'web-C', deviceName: 'Web' })).status, 409);
    eq('it is listed nowhere now', (await call('/live/drafts?device=web-C')).body.drafts.length, 0);
    eq('its own device is told where it went', JSON.stringify((await call('/live/drafts?device=tab-A')).body.taken), '[{"draftId":"d_live1","by":"Counter"}]');
    eq('and a send after that says so', (await call('/live/drafts/d_live1', 'PUT', lv({}))).body.taken, 'Counter');
    await call('/live/drafts/d_live2', 'PUT', lv({ draft: { ...lv({}).draft, draftId: 'd_live2' } }));
    await call('/live/drafts/d_live2?device=tab-B', 'DELETE');
    eq('only its own device takes a bill down', (await call('/live/drafts?device=tab-B')).body.drafts.length, 1);
    eq('saved there: gone', (await call('/live/drafts/d_live2?device=tab-A', 'DELETE')).status + ' ' + (await call('/live/drafts?device=tab-B')).body.drafts.length, '204 0');

    console.log('\nThe old balance is dated when they were last in (build 107)');
    const od = (await call('/customers', 'POST', { name: 'Old Date', phone: '9000000780' })).body;
    await call('/bills', 'POST', { lines: [{ itemId: 'o1', qty: 1, rate: 1000 }], customerId: od.id, paid: 0 });
    await sleep(15);
    const odPay = (await call('/customers/' + od.id + '/payments', 'POST', { amount: 400 })).body.payment;
    eq('beside the customer: the day they paid, not the old bill', (await call('/customers/' + od.id)).body.balanceAt, odPay.at);
    await sleep(15);
    const odNext = (await call('/bills', 'POST', { lines: [{ itemId: 'o2', qty: 1, rate: 50 }], customerId: od.id, paid: 0 })).body;
    eq('and on their next bill', odNext.previousBalance + ' ' + odNext.previousBalanceAt, '600 ' + odPay.at);

    console.log('\nCash and digital on the server (build 121)');
    const day0 = (await call('/summary/today')).body;
    const cd = (await call('/customers', 'POST', { name: 'Cash Digital', phone: '9000000781' })).body;
    const cdLine = (rate) => ({ lines: [{ itemId: 'cd', qty: 1, rate }], customerId: cd.id });
    const cd1 = (await call('/bills', 'POST', { ...cdLine(500), paid: 400, digital: 150 })).body;
    eq('a bill keeps how it was paid', [cd1.paid, cd1.digital, cd1.balance], [400, 150, 100]);
    eq('read back the same', (await call('/bills/' + cd1.no)).body.digital, 150);
    eq('never more digital than was paid', (await call('/bills', 'POST', { ...cdLine(100), paid: 60, digital: 90 })).body.digital, 60);
    check('an older app says nothing, and nothing is written', !('digital' in (await call('/bills', 'POST', { ...cdLine(10), paid: 10 })).body));
    eq('below zero is refused', (await call('/bills', 'POST', { ...cdLine(10), paid: 10, digital: -5 })).status, 400);
    const cdEdit = (await call('/bills/' + cd1.no, 'PUT', { ...cdLine(500), paid: 500, digital: 500 })).body;
    eq('an edit changes it', [cdEdit.paid, cdEdit.digital], [500, 500]);
    eq('an older app\'s edit keeps it, within what was paid', (await call('/bills/' + cd1.no, 'PUT', { ...cdLine(500), paid: 300 })).body.digital, 300);
    const cdPay = (await call('/customers/' + cd.id + '/payments', 'POST', { amount: 200, digital: 120 })).body.payment;
    eq('a payment too', [cdPay.amount, cdPay.digital], [200, 120]);
    const day1 = (await call('/summary/today')).body;
    eq('today\'s money: cash and digital, bills and payments together', [day1.cash - day0.cash, day1.digital - day0.digital], [0 + 0 + 10 + 80, 300 + 60 + 0 + 120]);
    const stamp0 = (await call('/stamp')).body;
    await call('/live/drafts/d_stamp', 'PUT', lv({ draft: { ...lv({}).draft, draftId: 'd_stamp', digitalInput: '50' } }));
    eq('a bill being written elsewhere does not make every device read the book again', (await call('/stamp')).body, stamp0);
    eq('it carries how it is being paid', (await call('/live/drafts?device=tab-B')).body.drafts.find((e) => e.draft.draftId === 'd_stamp').draft.digitalInput, '50');
    await call('/live/drafts/d_stamp?device=tab-A', 'DELETE');

    console.log('\nThe old balance in the bill, or out of it (build 122)');
    {
      const ob2 = (await call('/customers', 'POST', { name: 'Balance Out', phone: '9000000782' })).body;
      const obBill = async (rate, more) => { await sleep(15); return (await call('/bills', 'POST', { lines: [{ itemId: 'bo', qty: 1, rate }], customerId: ob2.id, ...more })).body; };
      const obAt = async () => (await call('/customers/' + ob2.id)).body;
      const first = await obBill(700, { paid: 0, showBalance: true });
      const kept = await obBill(500, { paid: 500, showBalance: true, balanceOut: true });
      eq('left out and paid: marked, and the balance does not print', [kept.balanceOut, kept.showBalance, kept.total, kept.balance, kept.previousBalance], [true, false, 500, 700, 700]);
      let now = await obAt();
      eq('the old balance keeps the date it had', [now.customer.balance, now.balanceAt], [700, first.at]);
      eq('and the app is told to ask for it', shared.owedSince(now.customer), null);
      const next2 = await obBill(100, { paid: 100, showBalance: true });
      eq('the next bill prints that date', next2.previousBalanceAt, first.at);
      check('that one had it in: nothing is written on the bill', !('balanceOut' in next2));
      now = await obAt();
      eq('and takes the balance to its own day', [now.balanceAt, shared.owedSince(now.customer) !== null], [next2.at, true]);
      const part2 = await obBill(300, { paid: 100, balanceOut: true });
      eq('left out but not all paid: they owe more from that day', [(await obAt()).customer.balance, (await obAt()).balanceAt], [900, part2.at]);
      const over = await obBill(200, { paid: 500, balanceOut: true });
      eq('more paid than the bill: money off the old balance that day', [(await obAt()).customer.balance, (await obAt()).balanceAt], [600, over.at]);
      const flip = await obBill(50, { paid: 50, showBalance: true });
      eq('in, by day', (await obAt()).balanceAt, flip.at);
      const flipped = (await call('/bills/' + flip.no, 'PUT', { lines: [{ itemId: 'bo', qty: 1, rate: 50 }], customerId: ob2.id, paid: 50, showBalance: true, balanceOut: true })).body;
      eq('edited to leave it out: marked', [flipped.balanceOut, flipped.showBalance], [true, false]);
      eq('and the date goes back', [(await obAt()).balanceAt, shared.owedSince((await obAt()).customer)], [over.at, null]);
      const back2 = (await call('/bills/' + flip.no, 'PUT', { lines: [{ itemId: 'bo', qty: 1, rate: 50 }], customerId: ob2.id, paid: 50, showBalance: true })).body;
      eq('edited to put it in again', ['balanceOut' in back2, back2.showBalance, (await obAt()).balanceAt], [false, true, flip.at]);
      await sleep(15);
      const obPay = (await call('/customers/' + ob2.id + '/payments', 'POST', { amount: 100 })).body.payment;
      eq('a payment moves it, as before', (await obAt()).balanceAt, obPay.at);
      await call('/live/drafts/d_out', 'PUT', lv({ draft: { ...lv({}).draft, draftId: 'd_out', balanceOut: true } }));
      eq('a bill open elsewhere carries the choice', (await call('/live/drafts?device=tab-B')).body.drafts.find((e) => e.draft.draftId === 'd_out').draft.balanceOut, true);
      await call('/live/drafts/d_out?device=tab-A', 'DELETE');
      const free = (await call('/customers', 'POST', { name: 'Owes Nothing', phone: '9000000783' })).body;
      const none = (await call('/bills', 'POST', { lines: [{ itemId: 'bo', qty: 1, rate: 80 }], customerId: free.id, paid: 30, showBalance: true, balanceOut: true })).body;
      eq('nothing owed: nothing to leave out, the balance prints as ever', ['balanceOut' in none, none.showBalance, (await call('/customers/' + free.id)).body.balanceAt], [false, true, none.at]);
    }

    console.log('\nHidden lines reach the saved bill');
    const hid = (await call('/bills', 'POST', { lines: [
      { itemId: 'h1', nameEn: 'Shown', qty: 1, rate: 30 },
      { itemId: 'h2', nameEn: 'Hidden', qty: 1, rate: 70, hidden: true },
    ] })).body;
    eq('the line is marked hidden', hid.lines[1].hidden, true);
    eq('the other is not', hid.lines[0].hidden, undefined);
    eq('and the total counts both', hid.total, 100);

    console.log('\nThe bill list: lite and since');
    const written = (await call('/bills', 'POST', { lines: [
      { itemId: 'w1', ink: INK, qty: 1, rate: 10, lastMode: 'ink' },
      { itemId: 'w2', nameEn: 'Typed', qty: 1, rate: 5 },
      { itemId: 'w3', ink: INK, moreInk: [INK], qty: 1, rate: 1, inkRows: 2 },
    ] })).body;
    const full = (await call('/bills?limit=100')).body;
    check('the plain list still carries the ink', full[0].lines[0].ink && full[0].lines[0].ink.strokes.length === 2);
    eq('and has no hasInk fields (unchanged for old apps)', full[0].hasInk, undefined);
    const lite = (await call('/bills?lite=1&limit=100')).body;
    eq('lite has the same bills in the same order', lite.map((b) => b.no), full.map((b) => b.no));
    eq('newest first', lite[0].no, written.no);
    check('lite carries no ink anywhere', !JSON.stringify(lite).includes('strokes'));
    eq('a written bill says hasInk', lite[0].hasInk, true);
    eq('a typed one says it has none', lite.find((b) => b.no === hid.no).hasInk, false);
    eq('each written line says so', lite[0].lines.map((l) => l.hasInk === true), [true, false, true]);
    eq('and keeps how it was written', lite[0].lines[0].lastMode, 'ink');
    eq('and its rows', lite[0].lines[2].inkRows, 2);
    eq('the money is all there', lite[0].total, 16);
    const one = (await call('/bills/' + written.no)).body;
    eq('one bill by number still has its ink', one.lines[0].ink.strokes.length, 2);
    eq('and its extra strips', one.lines[2].moreInk.length, 1);
    const lastNo = full[0].no;
    const since = (await call('/bills?lite=1&since=' + (lastNo - 3) + '&limit=100')).body;
    eq('since: only the bills after it, newest first', since.map((b) => b.no), [lastNo, lastNo - 1, lastNo - 2]);
    const paged = (await call('/bills?lite=1&since=' + (lastNo - 3) + '&limit=2')).body;
    eq('since with a limit takes the oldest after it, so paging skips none', paged.map((b) => b.no), [lastNo - 1, lastNo - 2]);
    eq('since the newest: nothing new', (await call('/bills?lite=1&since=' + lastNo)).body, []);
    eq('since also works without lite', (await call('/bills?since=' + (lastNo - 1))).body[0].lines.length > 0, true);
    eq('a bad since is refused', (await call('/bills?since=abc')).status, 400);

    console.log('\nItem descriptions hidden on the customer copy (hideNames)');
    const hn = (await call('/bills', 'POST', { lines: [{ itemId: 'x', nameEn: 'Rice', qty: 2, rate: 50 }], hideNames: true })).body;
    eq('a new bill keeps hideNames', hn.hideNames, true);
    const plain = (await call('/bills', 'POST', { lines: [{ itemId: 'x', nameEn: 'Rice', qty: 2, rate: 50 }] })).body;
    eq('and leaves it off when not asked', plain.hideNames, undefined);
    const on = await call('/bills/' + plain.no, 'PATCH', { hideNames: true });
    eq('PATCH turns it on', on.body.hideNames, true);
    eq('and moves nothing else', [on.body.total, on.body.paid, on.body.lines[0].nameEn], [plain.total, plain.paid, 'Rice']);
    eq('it is saved', (await call('/bills/' + plain.no)).body.hideNames, true);
    eq('PATCH turns it off', (await call('/bills/' + plain.no, 'PATCH', { hideNames: false })).body.hideNames, undefined);
    eq('other fields are refused', (await call('/bills/' + plain.no, 'PATCH', { hideNames: true, total: 1 })).status, 400);
    eq('a missing bill is 404', (await call('/bills/999999', 'PATCH', { hideNames: true })).status, 404);

    console.log('\nLists a page at a time, without handwriting (build 118)');
    {
      const at = (d) => '2026-12-' + String(d).padStart(2, '0') + 'T10:00:00.000Z';
      const key = (r) => r.no;
      const world = Array.from({ length: 25 }, (_, i) => ({ no: 25 - i, at: at(25 - i) }));
      const asks = [];
      const ask = async (skip) => { asks.push(skip); return world.slice(skip, skip + 10); };
      eq('back to a day: pages until it is covered', (await shared.backTo(world.slice(0, 10), at(9), key, ask, 10)).length, 20);
      eq('no more asked than needed', asks, [10]);
      eq('back past the first row: all of it, then it stops', (await shared.backTo(world.slice(0, 10), at(0), key, ask, 10)).length, 25);
      asks.length = 0;
      eq('a short list is whole: nothing asked', [(await shared.backTo(world.slice(0, 4), at(0), key, ask, 10)).length, asks.length], [4, 0]);
      eq('a server from before pages sends the first again: it stops', (await shared.backTo(world.slice(0, 10), at(0), key, async () => world.slice(0, 10), 10)).length, 10);
      const who = (await call('/customers', 'POST', { name: 'Paged', phone: '9876500118' })).body;
      const ink = { w: 300, h: 60, strokes: [[1, 1, 50, 50, 90, 10]] };
      const nos = [];
      for (let i = 0; i < 7; i++) nos.push((await call('/bills', 'POST', { lines: [{ itemId: 'x' + i, nameEn: '', nameKn: '', qty: 1, rate: 10 + i, ink }], customerId: who.id, paid: 1 })).body.no);
      for (let i = 0; i < 5; i++) await call('/customers/' + who.id + '/payments', 'POST', { amount: 1 + i });
      for (let i = 0; i < 5; i++) await call('/quotations', 'POST', { lines: [{ itemId: 'q' + i, nameEn: '', nameKn: '', qty: 1, rate: 3, ink }], customerId: who.id });
      const newest = [...nos].reverse();
      eq('the first page, as an older app asks', (await call('/bills?lite=1&limit=3')).body.map((b) => b.no), newest.slice(0, 3));
      eq('the next one', (await call('/bills?lite=1&limit=3&skip=3')).body.map((b) => b.no), newest.slice(3, 6));
      eq('a customer\'s, past the last: nothing', (await call('/bills?lite=1&limit=3&skip=7&customerId=' + who.id)).body, []);
      const p1 = (await call('/payments?limit=3&customerId=' + who.id)).body;
      const p2 = (await call('/payments?limit=3&skip=3&customerId=' + who.id)).body;
      check('payments: five in two pages, none twice', p1.length === 3 && p2.length === 2 && new Set([...p1, ...p2].map((p) => p.id)).size === 5);
      const q2 = (await call('/quotations?limit=3&skip=3')).body;
      check('quotations: the rest of them, marked handwritten, no strokes sent', q2.length === 2 && q2.every((q) => q.lines[0].hasInk === true && !('ink' in q.lines[0])), JSON.stringify(q2));
      eq('a skip that is no number is refused', (await call('/bills?skip=abc')).status, 400);
      const got = (await call('/customers/' + who.id)).body;
      check('a customer comes with their bills but not the strokes', got.bills.length === 7 && got.bills.every((b) => b.hasInk === true && b.lines[0].hasInk === true && !('ink' in b.lines[0])));
      eq('which each bill still has', (await call('/bills/' + nos[0])).body.lines[0].ink.strokes.length, 1);
    }

    console.log('\nReceipt style on the server (migration and reprint)');
    eq('a fresh shop reads normal', (await call('/settings')).body.receiptStyle, 'normal');
    const old = (await call('/settings', 'PUT', { hiddenReceipt: 'compact' })).body;
    eq('an old app sending hiddenReceipt compact: compact', old.receiptStyle, 'compact');
    check('and the old field is not echoed back', !('hiddenReceipt' in old), JSON.stringify(old));
    eq('it survives a reread', (await call('/settings')).body.receiptStyle, 'compact');
    eq('list from an old app -> normal', (await call('/settings', 'PUT', { hiddenReceipt: 'list' })).body.receiptStyle, 'normal');
    eq('the switch: compact', (await call('/settings', 'PUT', { receiptStyle: 'compact' })).body.receiptStyle, 'compact');
    eq('a bad style is refused', (await call('/settings', 'PUT', { receiptStyle: 'tiny' })).status, 400);
    const st = (await call('/settings')).body;
    for (const [label, style, lines, hide, want] of SIX) {
      const made = (await call('/bills', 'POST', { lines, ...(hide ? { hideNames: true } : {}) })).body;
      const again = (await call('/bills/' + made.no)).body;
      eq(label + ': reprint of the saved bill', shared.receiptLayout(again, { ...st, receiptStyle: style }), want);
      eq(label + ': reprint slip', slipShape(shared.buildReceipt(again, { ...st, receiptStyle: style })), slipFor(want, lines));
    }
    await call('/settings', 'PUT', { receiptStyle: 'normal' });
  } finally {
    child.kill();
    await sleep(300);
    fs.rmSync(DATA, { recursive: true, force: true });
  }
}

main()
  .catch((e) => { failures++; console.error(e); })
  .finally(() => {
    console.log('\n' + passes + ' passed, ' + failures + ' failed');
    process.exit(failures ? 1 : 0);
  });
