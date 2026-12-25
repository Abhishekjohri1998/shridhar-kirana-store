/**
 * Backup, erase, restore: the book comes back exactly as it was.
 *
 * Against a scratch server on the JSON file store in a temporary folder; no MongoDB is touched.
 * Checks that the backup holds everything (every bill, the payments, the stored settings, the
 * last bill number and the old item catalogue) and every collection either store keeps, that a
 * restore after an erase gives back identical data with the numbering
 * carrying on, that a safety copy of the book is taken first, and that wrong, damaged, foreign
 * or unauthorised restores are refused without changing anything.
 *
 *   node scripts/restoretest.js
 */
const { spawn, execFile, execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const jwt = require(path.join(ROOT, 'node_modules', 'jsonwebtoken'));
const PIN = '9137';
const RESET_PW = 'restore-me-9137';
const SECRET = 'restoretest-secret';
const run = require('node:util').promisify(execFile);
const PORT = 5900 + Math.floor(Math.random() * 300);
const DATA = path.join(os.tmpdir(), 'shridhar-restoretest-' + Date.now().toString(36));

let failures = 0;
function check(name, ok, detail) {
  if (ok) console.log('  ok   ' + name);
  else {
    failures++;
    console.log('  FAIL ' + name + (detail ? ' -- ' + detail : ''));
  }
}
function eq(name, actual, expected) {
  check(name, JSON.stringify(actual) === JSON.stringify(expected),
    'got ' + String(JSON.stringify(actual)).slice(0, 300) + ', wanted ' + String(JSON.stringify(expected)).slice(0, 300));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Every part of the stored file, all of which a restore must give back. */
function stored() {
  const db = JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8'));
  return { settings: db.settings, customers: db.customers, bills: db.bills, payments: db.payments, billNo: db.billNo, items: db.items };
}
const storedKeys = () => Object.keys(JSON.parse(fs.readFileSync(path.join(DATA, 'db.json'), 'utf8')));

/**
 * What the Mongo store keeps and what the backup promises to carry, read from the server's own
 * code without a database: registering the models needs no connection.
 */
function collectionLists() {
  const src = path.join(ROOT, 'server', 'src', 'store').replace(/\\/g, '/');
  const out = execFileSync(process.execPath, [
    path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), '-e',
    "const m = require('" + src + "/mongo.ts'); const t = require('" + src + "/types.ts');"
      + ' console.log(JSON.stringify({ mongo: m.mongoCollections(), book: [...t.BOOK_COLLECTIONS] })); process.exit(0);',
  ], { cwd: path.join(ROOT, 'server'), encoding: 'utf8' });
  return JSON.parse(out.trim().split('\n').pop());
}
/** The file store's top-level key for each collection name, where they differ. */
const FILE_KEY_COLLECTION = { billNo: 'counters', quotationNo: 'counters' };

/** The old catalogue, as the server seeded it before the /items routes went; no route writes it now. */
const ITEMS = [
  { id: 'rice-sona', nameKn: 'ಸೋನಾ ಮಸೂರಿ ಅಕ್ಕಿ', nameEn: 'Sona Masuri rice', rate: 58, unit: 'kg' },
  { id: 'toor-dal', nameKn: 'ತೊಗರಿ ಬೇಳೆ', nameEn: 'Toor dal', rate: 142, unit: 'kg' },
  { id: 'sugar', nameKn: 'ಸಕ್ಕರೆ', nameEn: 'Sugar', rate: 44, unit: 'kg', extra: { kept: [1, 2] } },
];
const sortBy = (k) => (a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0);
function canonical(s) {
  return {
    settings: s.settings,
    customers: [...s.customers].sort(sortBy('id')),
    bills: [...s.bills].sort((a, b) => a.no - b.no),
    payments: [...s.payments].sort(sortBy('id')),
    billNo: s.billNo,
  };
}
const safetyFiles = () => {
  try { return fs.readdirSync(path.join(DATA, 'safety-backups')).filter((n) => n.endsWith('.json')); } catch { return []; }
};

async function main() {
  console.log('Every collection is in the backup');
  const lists = collectionLists();
  eq('the Mongo store keeps exactly the collections the backup carries', [...lists.mongo].sort(), [...lists.book].sort());

  fs.mkdirSync(DATA, { recursive: true });
  // The catalogue is put in the file before the server reads it: nothing else can write it.
  fs.writeFileSync(path.join(DATA, 'db.json'), JSON.stringify({ items: ITEMS }), 'utf8');
  const child = spawn(
    process.execPath,
    [path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), path.join(ROOT, 'server', 'src', 'index.ts')],
    {
      cwd: path.join(ROOT, 'server'),
      env: {
        ...process.env, PORT: String(PORT), DATA_DIR: DATA, AUTH_PIN: PIN, MONGO_URI: '',
        RESET_PASSWORD: RESET_PW, JWT_SECRET: SECRET, NODE_ENV: 'test', STOCK_URL: '', LINK_KEY: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });

  const base = 'http://127.0.0.1:' + PORT + '/api';
  let token = '';
  const raw = async (p, method, bodyText, tok = token) => {
    const res = await fetch(base + p, {
      method,
      headers: {
        ...(tok ? { authorization: 'Bearer ' + tok } : {}),
        ...(bodyText !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(bodyText !== undefined ? { body: bodyText } : {}),
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    return { status: res.status, body: json };
  };
  const call = (p, method = 'GET', body, tok) => raw(p, method, body === undefined ? undefined : JSON.stringify(body), tok);
  const restore = (backup, extra = {}, tok) =>
    call('/restore', 'POST', { password: RESET_PW, confirm: 'RESTORE', backup, ...extra }, tok);

  try {
    let up = false;
    for (let i = 0; i < 180 && !up; i++) {
      await sleep(500);
      try { up = (await fetch(base + '/health')).status === 200; } catch { /* not yet */ }
    }
    check('the server started', up, log.slice(-300));
    if (!up) return;
    token = (await call('/auth/login', 'POST', { pin: PIN })).body.token;

    console.log('\nA book worth keeping');
    await call('/settings', 'PUT', {
      shopName: 'Restore Test Stores', shopNameKn: 'ಪರೀಕ್ಷೆ', footer: 'Come again', roundTo: 5,
      paper: '80mm', showRate: true, dismissedInactive: { someone: '2026-01-01T00:00:00.000Z' },
    });
    const a = (await call('/customers', 'POST', { name: 'Asha', phone: '9000000101', phones: ['9000000101', '9000000102'], whatsapp: '9000000103', address: 'Main road', notes: 'Prefers Kannada' })).body;
    const b = (await call('/customers', 'POST', { name: 'Bharath', nameKn: 'ಭರತ', phone: '9000000201' })).body;
    const ink = { w: 300, h: 60, strokes: [[1, 2, 3, 4, 5, 6], [10, 10, 20, 20]] };
    await call('/bills', 'POST', { lines: [{ itemId: 'r1', nameEn: 'Rice', qty: 2, rate: 51 }], customerId: a.id, paid: 50, showBalance: true, note: 'credit' });
    await call('/bills', 'POST', { lines: [{ itemId: 'w1', ink, qty: 1, rate: 120, given: true }], customerId: b.id, clientId: 'dev-1' });
    const third = (await call('/bills', 'POST', { lines: [{ itemId: 'o1', nameKn: 'ಎಣ್ಣೆ', qty: 1, rate: 99 }], customerId: a.id })).body;
    await call('/bills/' + third.no + '/cancel', 'POST', {});
    await call('/bills', 'POST', { lines: [{ itemId: 'h1', nameEn: 'Soap', qty: 3, rate: 10, hidden: true }], hideNames: true });
    const fifth = (await call('/bills', 'POST', { lines: [{ itemId: 'x1', qty: 1, rate: 5 }] })).body;
    // The newest bill deleted: the counter now stands above every bill in the book.
    eq('the newest bill is deleted', (await call('/bills/' + fifth.no + '?force=1', 'DELETE')).status, 204);
    const pay = (await call('/customers/' + a.id + '/payments', 'POST', { amount: 20, note: 'cash' })).body.payment;
    const pay2 = (await call('/customers/' + a.id + '/payments', 'POST', { amount: 7 })).body.payment;
    await call('/payments/' + pay2.id + '/cancel', 'POST', {});
    check('a payment was recorded', !!pay && !!pay.id);
    const quote = (await call('/quotations', 'POST', { lines: [{ itemId: 'q1', nameEn: 'Sugar', qty: 2, rate: 45 }], customerId: b.id })).body;
    eq('a quotation was saved', quote.no, 1);

    const before = canonical(stored());
    const beforeApi = {
      bills: (await call('/bills?limit=500')).body,
      customers: (await call('/customers')).body,
      settings: (await call('/settings')).body,
      asha: (await call('/customers/' + a.id)).body,
    };
    eq('the counter is past the last bill', before.billNo, 5);

    console.log('\nThe backup holds everything');
    const backup = (await call('/backup')).body;
    eq('it says what it is', backup.format, 'shridhar-billing-backup');
    eq('and which shop', backup.shop.name, 'Restore Test Stores');
    eq('every bill', backup.bills.length, 4);
    eq('the cancelled bill with them', backup.bills.some((x) => x.cancelled), true);
    eq('the handwriting with them', backup.bills.find((x) => x.clientId === 'dev-1').lines[0].ink, ink);
    eq('every payment, the cancelled one too', backup.payments.length, 2);
    eq('the last bill number handed out', backup.counters.billNo, 5);
    eq('the stored settings, rounding included', backup.settings.roundTo, 5);
    eq('customers say what they owe', backup.customers.find((c) => c.id === a.id).balance, beforeApi.customers.find((c) => c.id === a.id).balance);
    eq('and its version is 4', backup.version, 4);
    eq('the quotations with them', backup.quotations.map((q) => q.no), [1]);
    eq('and the last quotation number', backup.counters.quotationNo, 1);
    eq('the item catalogue, exactly as stored', backup.items, ITEMS);
    for (const name of lists.book) {
      check('the backup carries ' + name, Object.prototype.hasOwnProperty.call(backup, name), Object.keys(backup).join(','));
    }
    for (const key of storedKeys()) {
      const name = FILE_KEY_COLLECTION[key] || key;
      check('the file store\'s ' + key + ' is a collection the backup knows', lists.book.includes(name), lists.book.join(','));
      check('and the backup carries it (' + name + ')', Object.prototype.hasOwnProperty.call(backup, name), Object.keys(backup).join(','));
    }

    console.log('\nErase');
    const stampBefore = (await call('/stamp')).body;
    check('the book stamp is there', stampBefore && typeof stampBefore.v === 'string' && typeof stampBefore.wipe === 'string', JSON.stringify(stampBefore));
    eq('everything erased', (await call('/reset', 'POST', { password: RESET_PW, confirm: 'ERASE' })).status, 204);
    const stampAfter = (await call('/stamp')).body;
    check('an erase changes the stamp', stampAfter.v !== stampBefore.v);
    check('and says it was a wipe', stampAfter.wipe !== stampBefore.wipe);
    eq('a wrong PIN changes nothing', (await call('/reset', 'POST', { password: 'nope', confirm: 'ERASE' })).status, 401);
    check('so the stamp stays', (await call('/stamp')).body.v === stampAfter.v);
    eq('no bills left', (await call('/bills')).body.length, 0);

    console.log('\nRefused restores change nothing');
    const workerToken = jwt.sign({ role: 'worker' }, SECRET, { expiresIn: '1h' });
    const worker = await restore(backup, {}, workerToken);
    eq('a worker is refused with 403', worker.status, 403);
    eq('a worker cannot take a backup either', (await call('/backup', 'GET', undefined, workerToken)).status, 403);
    eq('nor read a safety copy', (await call('/restore/safety/before-restore-2026-01-01T00-00-00-000Z.json', 'GET', undefined, workerToken)).status, 403);
    eq('no session is refused with 401', (await restore(backup, {}, '')).status, 401);
    eq('a wrong password is refused', (await restore(backup, { password: 'nope' })).status, 401);
    eq('without RESTORE typed it is refused', (await restore(backup, { confirm: '' })).status, 400);
    eq('the word has to be exact', (await restore(backup, { confirm: 'restore' })).status, 400);
    eq('the login PIN is taken as the password (stops only at the missing word)', (await restore(backup, { password: PIN, confirm: '' })).status, 400);
    const junk = await restore({ hello: 'world' });
    eq('a file that is not a backup is refused', junk.status, 400);
    check('with a clear message', /not a backup/i.test(String(junk.body && junk.body.error)), JSON.stringify(junk.body));
    eq('an array is refused', (await restore([1, 2, 3])).status, 400);
    eq('a missing file is refused', (await restore(undefined)).status, 400);
    const otherFormat = await restore({ ...backup, format: 'someone-elses-backup' });
    eq('another app\'s file is refused', otherFormat.status, 400);
    const newer = await restore({ ...backup, version: 99 });
    eq('a file from a newer app is refused', newer.status, 400);
    check('saying so', /newer/i.test(String(newer.body && newer.body.error)), JSON.stringify(newer.body));
    const twice = await restore({ ...backup, bills: [...backup.bills, backup.bills[0]] });
    eq('a damaged file (a bill twice) is refused', twice.status, 400);
    check('saying it is damaged', /damaged/i.test(String(twice.body && twice.body.error)), JSON.stringify(twice.body));
    const broken = await restore({ ...backup, bills: [{ ...backup.bills[0], total: 'lots' }] });
    eq('a damaged bill is refused', broken.status, 400);
    const cut = await raw('/restore', 'POST', JSON.stringify({ password: RESET_PW, confirm: 'RESTORE', backup }).slice(0, 500));
    eq('a cut-off file is refused, not a server error', cut.status, 400);
    const foreign = await restore({ ...backup, shop: { name: 'Other Shop', nameKn: '', gstin: '' }, settings: { ...backup.settings, shopName: 'Other Shop', shopNameKn: '' } });
    eq('another shop\'s backup is refused', foreign.status, 409);
    check('naming both shops', /Other Shop/.test(String(foreign.body && foreign.body.error)), JSON.stringify(foreign.body));
    // Build 120: the shop took its name off its bills. Its own backup is still known, another's is not.
    // Never execFileSync while the server is up: it stops this process too, and on a busy computer that is
    // longer than the 5 s the server keeps an idle connection, so the next request went to a closed one.
    const known = JSON.parse((await run(process.execPath, [path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs'), '-e',
      "const { sameShop } = require('" + path.join(ROOT, 'server', 'src').replace(/\\/g, '/') + "/backup.ts');"
        + " const mine = { shopName: '', shopNameWas: 'Restore Test Stores', shopNameKn: '', gstin: '' };"
        + " console.log(JSON.stringify([sameShop(mine, { shopName: 'Restore Test Stores' }), sameShop({ shopName: 'Restore Test Stores' }, mine), sameShop(mine, mine),"
        + " sameShop(mine, { shopName: 'Other Shop' }), sameShop({ shopName: '' }, { shopName: '' }), sameShop(mine, { shopName: '' })])); process.exit(0);",
    ], { cwd: path.join(ROOT, 'server'), encoding: 'utf8' })).stdout.trim().split('\n').pop());
    eq('a shop that emptied its name still knows its own backup', known.slice(0, 3).join(), 'true,true,true');
    eq("and not another shop's, nor one with no name at all", known.slice(3).join(), 'false,false,false');
    eq('still no bills', (await call('/bills')).body.length, 0);
    eq('and no safety copy taken for a refusal', safetyFiles().length, 0);

    console.log('\nRestore');
    const done = await restore(backup);
    eq('the backup is restored', done.status, 200);
    eq('it says how many bills', done.body && done.body.restored.bills, 4);
    eq('and the next number', done.body && done.body.restored.nextBillNo, 6);
    eq('the stored book is identical to before the erase', canonical(stored()), before);
    eq('the items are identical too', stored().items, ITEMS);
    eq('it says how many items', done.body && done.body.restored.items, ITEMS.length);
    eq('the bills read back identical', (await call('/bills?limit=500')).body, beforeApi.bills);
    eq('the customers read back identical', (await call('/customers')).body, beforeApi.customers);
    eq('the settings read back identical', (await call('/settings')).body, beforeApi.settings);
    eq('a customer\'s ledger reads back identical', (await call('/customers/' + a.id)).body, beforeApi.asha);
    const next = (await call('/bills', 'POST', { lines: [{ itemId: 'n1', qty: 1, rate: 10 }] })).body;
    eq('the numbering carries on after the deleted bill', next.no, 6);
    const again = await call('/bills', 'POST', { lines: [{ itemId: 'dup', qty: 1, rate: 1 }], clientId: 'dev-1' });
    eq('a restored device save is still recognised', again.status, 200);

    console.log('\nThe safety copy');
    eq('one safety copy was taken', safetyFiles().length, 1);
    const url = done.body.safety.url;
    check('its download link names it', url.endsWith(encodeURIComponent(done.body.safety.file)), url);
    const safety = await call(url.replace(/^\/api/, ''));
    eq('it downloads', safety.status, 200);
    eq('it holds the book as it was before the restore (erased)', safety.body && safety.body.bills.length, 0);
    eq('and is itself a backup', safety.body && safety.body.format, 'shridhar-billing-backup');
    eq('an odd name is not served', (await call('/restore/safety/..%2Fdb.json')).status, 404);
    // And it can be put back, which is the point of it.
    eq('the safety copy restores', (await restore(safety.body)).status, 200);
    eq('back to the erased book', (await call('/bills')).body.length, 0);
    eq('which took a second safety copy', safetyFiles().length, 2);

    console.log('\nAn older backup still restores');
    const v1 = {
      at: '2026-10-01T00:00:00.000Z',
      settings: beforeApi.settings,
      customers: beforeApi.customers,
      bills: (await (async () => backup.bills)()),
      payments: backup.payments,
    };
    const old = await restore(v1);
    eq('a version 1 backup restores', old.status, 200);
    eq('its bills', (await call('/bills?limit=500')).body.length, 4);
    eq('its customers, their balance worked out again', (await call('/customers')).body, beforeApi.customers);
    eq('numbering from its highest bill', (await call('/bills', 'POST', { lines: [{ itemId: 'v1', qty: 1, rate: 1 }] })).body.no, 5);

    console.log('\nThe items through backup, erase and restore');
    eq('the full backup restores', (await restore(backup)).status, 200);
    eq('the items are back as they were', stored().items, ITEMS);
    const noItems = await restore({ ...backup, items: [] });
    eq('a backup with no items restores', noItems.status, 200);
    eq('and empties the catalogue, as the file says', stored().items, []);
    const v2 = { ...backup, version: 2 };
    delete v2.items;
    const v2done = await restore(v2);
    eq('a version 2 backup (no items key) restores', v2done.status, 200);
    eq('saying no items were in it', v2done.body && v2done.body.restored.items, null);
    eq('and leaves the items as they were (still empty)', stored().items, []);
    eq('its bills', stored().bills.length, 4);
    eq('the full backup again', (await restore(backup)).status, 200);
    eq('every item back, identical', stored().items, ITEMS);
    const v2keep = await restore(v2);
    eq('a version 2 backup over a full catalogue', v2keep.status, 200);
    eq('leaves every item in place', stored().items, ITEMS);
    const v3missing = { ...backup };
    delete v3missing.items;
    const missing = await restore(v3missing);
    eq('a version 3 file without items is refused as damaged', missing.status, 400);

    // Quotations (version 4): carried, restored, and left alone by a file from before them.
    eq('the full backup brings the quotation back', (await restore(backup)).status, 200);
    eq('quotation 1 is there', (await call('/quotations')).body.map((q) => q.no), [1]);
    const v3 = { ...backup, version: 3 };
    delete v3.quotations;
    v3.counters = { billNo: backup.counters.billNo };
    eq('a version 3 file (no quotations) restores', (await restore(v3)).status, 200);
    eq('and leaves the quotations as they were', (await call('/quotations')).body.map((q) => q.no), [1]);
    const v4missing = { ...backup };
    delete v4missing.quotations;
    eq('a version 4 file without quotations is refused as damaged', (await restore(v4missing)).status, 400);
    eq('one quotation twice is refused', (await restore({ ...backup, quotations: [...backup.quotations, backup.quotations[0]] })).status, 400);
    eq('the next quotation follows the restored ones', (await call('/quotations', 'POST', { lines: [{ itemId: 'q2', qty: 1, rate: 5 }] })).body.no, 2);
    eq('the full backup again', (await restore(backup)).status, 200);
    check('saying so', /damaged/i.test(String(missing.body && missing.body.error)), JSON.stringify(missing.body));
    const dupItem = await restore({ ...backup, items: [...backup.items, backup.items[0]] });
    eq('an item twice is refused', dupItem.status, 400);
    eq('a refused file leaves the items alone', stored().items, ITEMS);
    eq('an item that is not a record is refused', (await restore({ ...backup, items: ['rice'] })).status, 400);

    console.log('\nA big book');
    const bills = [];
    for (let i = 1; i <= 2500; i++) {
      bills.push({ no: i, at: '2026-10-01T10:00:00.000Z', lines: [{ itemId: 'big' + i, nameEn: 'Item ' + i, nameKn: '', qty: 1, rate: i, ink }], total: i, paid: i, balance: 0, showBalance: false });
    }
    const big = { ...backup, bills, payments: [], customers: [], counters: { billNo: 2500 } };
    const size = JSON.stringify(big).length;
    check('the file is well past the usual 256 KB', size > 300 * 1024, String(size));
    const bigDone = await restore(big);
    eq('and restores', bigDone.status, 200);
    eq('every bill of it', stored().bills.length, 2500);
    const bloated = await call('/bills', 'POST', { lines: [{ itemId: 'z', qty: 1, rate: 1 }], note: 'x'.repeat(300 * 1024) });
    eq('other routes keep their 256 KB limit', bloated.status, 413);
    console.log('\nThe whole-shop file (billing + stock)');
    const wholeOff = await call('/backup/whole');
    check('with stock not linked, the whole file holds billing and says stock is absent',
      wholeOff.status === 200 && wholeOff.body.format === 'shridhar-backup' && wholeOff.body.stock === null
        && wholeOff.body.billing.bills.length === 2500, String(wholeOff.status));
    const wholeBack = await restore({ ...wholeOff.body, billing: backup });
    check('its billing half restores, and stock is said to be left alone',
      wholeBack.status === 200 && wholeBack.body.halves.billing === true && wholeBack.body.halves.stock === false
        && wholeBack.body.stock === null && wholeBack.body.restored.bills === 4, JSON.stringify(wholeBack.body));
    const stockHalf = await restore({ format: 'shridhar-stock-backup', version: 1, collections: {} });
    check('a stock-only file with no stock link restores nothing, and says so',
      stockHalf.status === 503 && /Nothing was restored/.test(String(stockHalf.body && stockHalf.body.error)), JSON.stringify(stockHalf.body));
    eq('the book is untouched by that refusal', stored().bills.length, 4);
    eq('only the last ten safety copies are kept', safetyFiles().length <= 10, true);
  } finally {
    child.kill();
    await sleep(300);
    fs.rmSync(DATA, { recursive: true, force: true });
  }

  console.log('');
  if (failures) {
    console.log(failures + ' check(s) failed');
    process.exit(1);
  }
  console.log('All restore checks passed.');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
