# Simple Sales Book (billing): notes for Claude

This folder is the **billing app** for Shridhar Kirani Stores, a Kannada kirana shop. It is the
only place billing APKs and over-the-air updates are built from.

- Android package `com.shridhar.billing`, app name "Simple Sales Book".
- npm workspaces: `shared/` (receipt, i18n, rules), `server/` (Express + Mongo), `client/`
  (web), `mobile/` (Expo APK).
- It is **live**: `https://3.111.82.220.sslip.io` on EC2, with its data in MongoDB Atlas. The box
  pulls `main` every five minutes and rebuilds itself.

## Not this folder

The stock / inventory system is a **separate project** in `D:\Shridhar\stock-app`, with its own
repo (`Abhishekjohri1998/shridhar-stock`), server and website (no APK of its own). It only
*reads* bills from this server.

The tablet app has a **Billing | Stock** switch in its header (build 50). The Stock side is
`mobile/src/screens/StockScreen.tsx`: a WebView of the stock *website* (`extra.stockUrl` in
`app.json`), nothing more. **Never add inventory, stock or catalogue code here**, and never edit
this folder from the stock project. The client asked for the two codebases to stay apart.

**One app (owner decision, 2026-11-17):** one sign-in, one backup and one Settings over both
projects. Billing's server asks stock over the link (`server/src/stockLink.ts`): `/api/stock/session`
and `/api/stock/renew` renew the Stock tab's session (the stock site posts `need-session`, never
shows its own sign-in inside the app); `/api/backup/whole` is the `shridhar-backup` v1 file
`{billing, stock}`; `/api/restore` takes it (or either half alone, stock first); `/api/reset` with
`stock` erases both. Settings → Stock settings opens stock pages via `mobile/src/lib/stockNav.ts`.
`npm run wholeshoptest`. The code itself still stays in two projects.

**Barcode scanner (build 87):** a Bluetooth scanner paired as a keyboard. Billing keeps no codes:
`GET /api/stock/barcode` asks stock (`stockBarcode` in `stockLink.ts`), unknown codes wait in
stock for the admin. Scan vs typing is `shared/src/scan.ts`; the web reads it in
`client/src/lib/useScanner.ts`, the tablet natively (`withStylus.js` item 12, `hwScan`,
`setScanCatch` on the Bill tab only) -- a new APK, not an OTA. `addScanned` in both
`useStockSuggest.ts` copies fills the line or adds 1.

**Quotations:** `Quotation` in `shared/src/types.ts`, its own `quotations` collection and
`quotationNo` counter (backup v4), `/api/quotations`. Never a sale: no customer figures move,
stock never sees them. A bill tab becomes one with `setQuotationMode`; `commitBill` then saves a
quotation and returns `quotationAsBill` (kind 'quotation') so every printer path prints it headed
QUOTATION. History → Quotations → Make bill opens a tab with `fromQuotation`. Edit (build 98) opens it as a
quotation tab with `Draft.editsQuotation`; Save is `PUT /api/quotations/:no` (`Repo.editQuotation`, open
ones only): same number, `rev`/`editedAt`, printed with the day it was changed. Switching such a tab to a
bill makes it the bill from that quotation.

**Customer filters:** `shared/src/customerFilters.ts`, worked out on the device.

**Build 91:** History -> Edit bill (`PUT /api/bills/:no`, `Repo.editBill`, `Draft.editsBill`): same
number, customer figures redone, `rev`/`editedAt` on the bill; stock reverses and reposts on a new
`rev` (`saleKeyOf` in stock's sync) and reads `?editedAfter=`. A customer's advance (balance < 0)
comes off the next bill (`advanceFor`, `Bill.advance`, saved by the server). `Settings.receiptKannada`
(`receiptLangOf`) sets the paper's language apart from the app's. Shared bills are an A4 PDF
(`shared/src/billPdf.ts`). Item search splits a typed quantity off the name (`stockQueryOf`).

**Build 97:** a price typed on a typed line whose rate is known and whose quantity nobody touched
says the quantity (`shared/src/priceQty.ts`, `onPriceTyped` / `onLineRate` in both `useStockSuggest.ts`
copies); a quantity typed after that keeps the price and moves the rate. Written lines never. A scanner
connecting is an Android configuration change: `CONFIG_CHANGES` in `withStylus.js` must list it or the
activity restarts; `signedInSinceOpened` keeps a remade screen from asking for the PIN. Slips go through
the native `printWrite` (own thread, time limit): the library's own write blocks the thread that lays out
every screen. Hidden tabs are frozen with `ShopGate`/`PrintGate`, and `InkPad` redraws only for its `slot`.

**Build 99:** the pen wakes only the page under it (`pageAt`, `isPage` in `withStylus.js`), never one
that already has the focus, and the 1x1 receipt renderer never takes the focus. The printer is let go
45 s after the last slip (`releasePrinterLater` in `bluetooth.ts`) so other apps can print; a held
connection another app took over is replaced before the first band, never half way. Build 101: let go
3 s after the slip, not 45.

**Build 100:** WebViews are left with the handwriting setting their page gives them (Chrome starts
handwriting itself, over text boxes only); forcing Android's on (builds 69-99) made a pen stroke anywhere
in the stock page count as handwriting. The old way is a switch, Settings -> This device (`webPen.ts`,
`setWebHandwriting`, `webPen` in `withStylus.js`). Billing's item suggestions and unit chips come from
stock already ordered by sales.

**Build 101:** a pen tap on a box in the stock page opens the app's own writing strip under it
(`PEN_FIELDS` in `StockScreen.tsx`; S Pen to text works in a native box, not reliably in a page's);
what is written there goes into the page's box, Done leaves the box. A slower scanner (digits up to
`SCAN_SLOW_GAP_MS` apart) is a scan, and a code typed into a number box is taken out at Enter
(`scanInBox`, `scanFromBox`). Old balances are payments of minus that much (`Payment.kind 'oldBalance'`,
`POST /customers/:id/old-balance`, `oldBalanceOf`). Stock sends each unit's cost; it shows under the line.

**Build 102:** the writing strip shows for any box in use in the stock page; it takes the cursor when the
tablet itself saw the S Pen within 3 s (`msSinceStylus`), since the page's pointer events never said "pen"
on the shop's tablet. The cost under a line is for its quantity (10 kg at 40.40 = 404); not in suggestions.
Calculator billing: a keypad (`CalcPad` in both apps, `shared/src/calcBill.ts`) where each + puts one
item on the bill (`addCalcLine`, above the blank foot line); `2x3` is 2 each, 3 of them.
Payment slips: Customers -> a payment (or straight after Receive payment) prints or shares a slip
(`buildPaymentReceipt`, `paymentAsText` in shared; `printPayment`/`sharePayment`/`whatsappPayment` in
both `usePrint`), the existing row kinds only, with the customer's balance as it is now.

**Build 103:** the keypad as the shop drew it: AC C ÷ 🖨 / 7 8 9 − / 4 5 6 × / 1 2 3 and 0 = . beside a
tall +. 🖨 adds what is typed, then asks for Print (`calcPrintAsk`), done after the render that has the line.
Build 104: the keys are a block about 60% wide in the middle. The item being typed is on its line from
the first key (`calcTyping`, `calcType`, `calcLive`): the rate box, then the quantity after x; + leaves it
there. `addCalcLine` updates a line already on the bill by id, `dropCalcLine` takes it off (AC).

**Build 105:**
- **Update balance** replaces "Add old balance" on a customer: the total they owe on a day.
  - `POST /customers/:id/set-balance` works the difference out from all their bills and payments
    (`balanceAsOf`/`balanceStep`/`setBalanceAt` in `shared/src/balance.ts`; the balance then is the
    balance now less what came after).
  - Up is an old-balance entry, down is an ordinary payment, with its slip.
- **Dates by touch:** `mobile/src/components/DateTimeField.tsx` is a calendar and clock with no
  package; the web uses `datetime-local`.
- **The calculator belongs to the bill** (`Draft.calc`, `shop.calcOn`); `CALC_BILL_KEY` is gone.
  - Its item is kept in view: `keepInView` in `slip.ts` on the tablet, `scrollIntoView` on the web.
  - Web `.bill-layout` rows are named; with the keypad on a wide screen it stands beside the lines.
- **Paid:** a customer's blank Paid box is 0 (`parsePaid(paid, customer ? 0 : toPay)`).
- **Customer QR cards:** `SSBC-<id>` (`shared/src/qr.ts`, the `qrcode-generator` package).
  - The receipt row kind `qr` is drawn by all four renderers; `rastertest` checks each module.
  - Scanned on the Bill screen, it attaches the customer (`customerIdFromScan` in both `onScan`).
  - The test compilers in `scripts/` pass `--esModuleInterop` for it, except `printertest`, whose
    storage mock needs the old import.
- **Camera scanning:** `mobile/src/components/CameraScan.tsx` uses `expo-camera`, a native module,
  so it needs a new APK. `build-apk.sh` removes the camera module's `RECORD_AUDIO`.
- **Stock tab:** the writing strip is off unless Settings -> This device turns it on
  (`readPenStrip`). `KEEP_IN_VIEW` scrolls the stock box in use above the keyboard.
- Item suggestions ask stock for 40 (`SUGGEST_LIMIT`), so a group's name lists the whole group.

**Build 106: Diwali gifts.**
- Stored on the customer: `Customer.gifts` is a list of `{year, at, note?}`.
- `POST /customers/:id/gift {year, given, note}` saves one (`Repo.setCustomerGift`, `withGift`).
  Customer edits keep the gifts.
- The profile shows this year's gift (`giftYear`: a January mark counts for last Diwali), or "Mark
  gift given".
- The list puts 🎁 on customers who got this year's gift; the filters are `gifted` and `noGift`.

**Build 107:**
- **Payment slips** show the old balance, what was received and the balance after it, as of the
  payment's own time (`PaymentSlip.before`/`balance`, `balanceAsOf` in both `slipOf`), not the
  balance now.
- **Old balance date:** `previousBalanceAt` and `balanceAt` are the customer's newest bill or
  payment (`lastSeen` in both stores), null when nothing is owed.
- **Labels (2 x 1 inch stickers):** a `ReceiptDoc` with `height` is a label: drawn exactly that
  tall and sent whole with no feed (`encodeRasterEscPos(..., exact)`).
  - `buildCustomerCard` is now a label: QR at the left, name and phone beside it (`qr` row `side`).
  - `buildBarcodeLabel` (row kind `bars`) replaces `labelBytes` for stock's `print-labels`, which
    sends `heightMm`. The height is typed in mm where the label is printed (default 25).
- Commit trailer from this build: `Co-Authored-By: Claude Fable 5.2 <noreply@anthropic.com>`.

**Build 108:** Update balance takes the difference from the balance NOW (`balanceStep(current,
target)`), dated the day picked, so the total afterwards is exactly what was typed. Builds 105-107
used the balance on the day picked, which left out entries dated later (500 became 790).

**Build 109:** a customer's profile lists bills and payments as one list, newest first by date
(`customerTimeline` in `customerFilters.ts`), not payments above bills. The slip's on-screen line
says a negative balance as an advance (`pay.advanceAmt`).

**Build 110:**
- **Customer chip:** `CustomerBar` (both apps) closes its boxes whenever `shop.customer` becomes a
  different object, so a QR scan after Change/F2 shows the chip. Change has its own compact style
  (`chipButton`), so the name keeps the room.
- **Total transaction** = bills + old balance (`customerTotals`/`customerTotal` in
  `customerFilters.ts`), so Total - Paid = Balance. `GET /customers`, `/customers/search` and
  `/customers/:id` add `oldBalance` (`Repo.oldBalances`, every payment); stores never emit a stored one.
- **Printer let-go mode** per device (`LET_GO_KEY`, Settings -> printer): `leave` (default: held
  while in front, let go on background or after 5 min with no slip), `minute`, `now` (old 3 s).
  Quiet warm-ups (`warmPrinter`, `usePrint.warmUp`) at the first line, the details view and back to
  front; one connect in flight per printer (`connectShared`).
- **Suggestions by category:** `groupByCategory`/`categoryHeads` in `shared/src/stock.ts`, applied in
  both `useStockSuggest.ts` copies; headers are rows, not items (no index, no highlight).

**Build 111:**
- **No category headings in item suggestions** (the shop's asking): both `useStockSuggest.ts`
  copies keep stock's order. `groupByCategory`/`categoryHeads` stay in `stock.ts`, unused.
  Typing a group's name still lists its items (stock's search).
- **AC** on the keypad clears the box and every item the keypad put on the bill
  (`onClearAll`/`calcClearAll`).
- **Print shows the bill first:** the Print button, the keypad's 🖨 and the print shortcut open
  the preview; its footer has Print bill (`bill.printBill`), which saves and prints.
- **Camera quantity:** after an item scan, the camera shows one less / the quantity / one more
  for that line (`camQty` -> `stock.onQty`).
- **Bills open on other devices:** each device sends its open bills (`draftForDevices`, every
  `LIVE_POLL_MS` when changed, or every `LIVE_HEARTBEAT_MS`), and lists the others'
  (`useLiveDrafts` in both apps, `/api/live/drafts`).
  - The server keeps them in memory only (`server/src/liveDrafts.ts`, 10 min TTL).
  - "Take over here" opens a copy as a new tab (`openLiveDraft`); the owner learns it was taken
    and closes its tab.
  - Saved bills already reached every device through the book stamp (`BOOK_STAMP_MS`).

**Build 112:** the keypad's items are read off the bill by their `calc-` ids (`calcLines`,
`calcDone`), not kept in a list beside it: that list (`calcTerms`, builds 102-111) was emptied by
a tab switch and a restart, and AC then took nothing off. The typed item changes through `setLive`,
which redraws (`setCalcBeat`), so the top line and C never read a stale state.

**Build 113:** every label (customer QR, barcode) is its height plus `LABEL_GAP_MM` (1 mm) of blank
paper, so a run of labels lands one per sticker. The label's content still fits the height typed.

**Build 114: lines grouped by category** (the shop's asking). A picked or scanned stock item puts
its `category` on the line (`BillLine.category`, saved only beside a `stockItemId`); `pickStockItem`
in both `useShop.tsx` then moves the line to just after the last other line of that category
(`groupLineByCategory` in `stock.ts`), only when the category is new to the line. Uncategorised
lines never move; typing over, NOS and handwriting drop it. Anything a caller does to the line by
index goes BEFORE `pickStockItem` (pick sets a typed quantity first); after it, by itemId only.

**Build 115** (the shop's list of 19-21 Dec):
- **Bill details:** no Preview button (Print shows the bill first). Its room holds 📄 (quotation)
  and 👁️ (hide item descriptions on the paper) as icon switches.
- **Summary under the items** (customer bills only): Today's total, Old balance with its date,
  Grand total (old balance in, whether or not it prints), Paid, Remaining. ✏️ makes Paid and
  Remaining editable; typing Remaining sets Paid = old + today - remaining (`onLeftTyped`). Web: at
  the top of `.cart`, NOT a `.bill-layout` grid child (the grid rows are named; a new child falls
  to the bottom).
- **This device's switches** (both `useShop`): `groupOn` (`shridhar.groupByCategory`, on unless
  '0'; the 🗂 button beside 🧮; `pickStockItem` reads it through `groupRef`), `quoteOnly`
  (`shridhar.quoteOnly`, Settings -> This device; every tab but a bill being edited becomes a
  quotation, and 📄 is hidden).
- **Camera:** stops after each read (`paused`, `onBarcodeScanned` undefined) until **Next**; the
  scanned line's units as coloured chips (`onUnit` -> `stock.changeUnit`), and the quantity box.
- **Units by size:** `unitSize`/`unitTone` in `stock.ts` (by price of one: light small, bright big)
  colour the line's unit button (big) and every unit chip.
- **Visits:** a payment or balance update moves `lastVisit` (`$max` in Mongo; file store), and
  `withOldBalances` also lifts it to the newest payment (`Repo.lastPaidAt`) for old data. "Last in"
  counts calendar days (`daysAgo` in `quiet.ts`; yesterday is "yesterday", not "today"), and shows
  for customers with no bills too.
- **Preferred name:** `Customer.preferredName` (create, edit via `customerPatch`, both stores);
  `billingName` shows "Renu (Renuka Begur)" in the customer bar while billing; bills print the full
  name; customer search finds it.
- **History:** a payment row opens `PaymentDialog` (both apps): balance before/after and the slip.
- **Quantity box** keeps a typed quantity with no rate yet (`line.qty !== 1`).
- **PDF:** the line table is `PDF_TABLE_W` (430 pt) wide and centred, items 14 pt, totals 18 pt.
- **Speed:** `writeParked` writes only open bills that changed (`writtenDrafts` WeakSet) and looks
  for stale keys only when the list of bills changed; `useLiveDrafts` packs a bill once per version
  (WeakMap) and sets `others` only when the list changed (a new array every 4 s redrew the Bill
  screen under the pen).

**Bare-IP address (2026-12-21):** some public wifi resets any connection whose TLS name is
`*.sslip.io` (ERR_CONNECTION_RESET; DNS resolves fine, so Private DNS does not help). Billing is
also served at `https://3.111.82.220`: a Let's Encrypt IP certificate (`profile shortlived`, about
7 days, Caddy renews it via http-01 on port 80) and `default_sni 3.111.82.220` in the Caddyfile's
global block, since clients send no SNI to an IP. Tablets on such wifi: Change server address ->
`3.111.82.220`. The Caddyfile lives only on the server (backups beside it in `/etc/caddy`);
`deploy/bootstrap.sh` OVERWRITES it, so re-add the IP block and the stock block after running it.
Stock is the `/stock` folder of the same address (`https://3.111.82.220/stock`; only ports 80/443
are open): Caddy sends `/stock*` there unchanged and stock's server takes the prefix off. The Stock
tab's "Change the address" takes that; `goTo`'s root paths are pulled back into the folder by the
stock site (`keepInsideBase`), so APK 115 works as it is.

**Build 116:** ships `https://3.111.82.220` and `https://3.111.82.220/stock`. A device whose saved
address is one an earlier build shipped (`retiredServerUrls`/`retiredStockUrls` in app.json) moves
to the new one once (`movedAddress`; `shridhar.serverMoved`/`shridhar.stockMoved` mark it asked),
so an address set by hand afterwards, sslip.io included, is kept. Settings' stock pages go through
`stockPagePath` (the folder of the stock address).

**Build 117** (the shop's list of 21 Dec):
- **Group by sorts the whole bill:** switching it on runs `shop.groupNow()` (both `useShop`), and
  every pick runs `groupLinesByCategory` over the whole bill (`stock.ts`; stable, groups in order of
  first appearance, uncategorised lines keep their order, the blank foot line stays last). Before,
  only the line being picked moved, so lines already on the bill when it was switched on (or from a
  quotation / another device) never grouped -- the shop's "Group by is not working". The live data
  had categories all along (Pan Masala, Grocery, Serial and Pulses).
- **Unit colours against the default selling unit:** `unitStep(units, code, sell?)`: 0 the default
  (golden yellow for every item), -1/-2 smaller (lighter), 1/2 bigger (brighter), by price of one;
  `UNIT_TONES` is keyed by step plus `unknown`. A line's units are kept selling unit first
  (`unitsSellFirst` in both `useStockSuggest` copies); suggestion chips pass `item.sellUnit`.
- **Payment details are rows of the item list** (the shop's drawing): Today's total, Old balance ·
  date, Total, Paid (✏️), Remaining balance, after the lines (after the blank foot line, so the line
  being written never moves), figures under PRICE: tablet `SumLine` in the `sheet` ScrollView
  (colNo/colTick/colPrice/colIcon), web `<li className="slip-sum">` with `.sum-line` on the
  `.slip-line` grid. Customer bills only (a walk-in has no old balance and pays in full); the
  footer strip / `.sum-row` are gone. `sum.grand` reads "Total", `sum.left` "Remaining balance".
- **The receipt and PDF in the same order** when the balance prints (`showBalance`): Today's total,
  Old bal. date, (Advance), TOTAL, Paid, Remaining balance (`paymentRows` in `doc.ts`, labels
  `today`/`left`); the old balance is no longer a numbered table row. Unticked: TOTAL alone.
- **No price prints "--"**, not 0 (`lineAmountText`, `NO_PRICE` in `money.ts`): receipt, PDF, link text.
- **One spelling per unit** (`unitText` in `stock.ts`, used by `printedUnit` and the unit buttons):
  weights small (kg, gm, 500g), litres capital L, NOS, the rest capitalised (Pkt, Box). Display
  only; the line keeps stock's code.
- **History names the customer** on bill and payment rows; `GET /payments` (no `customerId`) adds
  `customerName` from the customers now.
- **Towns renamed for everyone in them:** ✏️ on a town heading (Customers sorted by town) ->
  `POST /customers/towns/rename {from, to}` (case and spaces ignored; only `town` changes).
- **Quotation-only switch** is now first under Settings -> This device on the tablet.
- **Write mode keeps the pen out of text boxes:** the catcher switched Android's handwriting on
  for every EditText (build 76), and a stroke NEAR the price box started handwriting in it.
  `setTextPen` (`withStylus.js` item 19) turns it off while the Bill screen shows in Write mode
  (`setBillShowing` in App.tsx, `setBillWriting` in BillScreen, `native.ts`); a tap still opens the
  keyboard, Type mode gives it back. Native: needs the APK.
- **PDF:** items 16 pt, the table 404 pt wide with qty/rate/price nearer the name.

**Build 118** (the shop's list of 23 Dec):
- **"Not a bill" is off the quotation** (receipt and PDF); QUOTATION and "Quote #" stay.
- **The Paid now box is gone** from Bill details, both apps. Paying is done in the payment rows of the
  item list (Paid, Remaining, ✏️), which scroll into view when the tablet's details open. The balance
  lines print by themselves whenever the customer owes or is left owing; `printBalanceTouched` is gone.
- **Group by off restores the order:** `Draft.order` holds the line ids as written while grouped.
  `groupDraft`/`ungroupDraft` (`shared/src/drafts.ts`); `setGroupOn` moves every open bill at once.
- **Unit colours follow stock:** `useStockSuggest.ts` keeps units per stock item (`book`), not per
  line, and asks for unknown ones with `GET /stock/items?ids=` (stock's `/billing-link/items?ids=`). A
  line used to keep the units it was picked with, and had none after a restart. A selected chip gets a
  thick edge, never another colour. NOS is cream: it is not a stock unit.
- **Pages:** `/bills`, `/payments`, `/quotations` take `?skip=`; `PAGE_SIZE` 50 (`shared/src/pages.ts`).
  `usePages`/`useTimeline` in `lib/usePages.ts` (two identical copies, as `useStockSuggest.ts`: a test
  compares them) and `components/More.tsx`. Bills and payments shown as one list stop at `loadedFrom`,
  or the longer list would stand alone below the other's end. Tablet History and Customers are FlatLists.
- **`GET /customers/:id` sends no handwriting** (963 KB -> 80 KB for 100 written bills);
  `BillDialog` fetches the one bill it opens.
- **Every open tab is told to stock,** the ones not showing once a minute (`parkedToTell`): stock's
  worker screen lists open bills only, and a bill waiting in a tab used to drop off it.

**Build 119** (24 Dec: the pen on a writing line went into the line above):

In Type mode with one line turned to writing (its pen button), the cursor stayed in the line above, and
Android starts pen-to-text from a stroke NEAR the focused box. Build 117 only switched that off in
Write mode.
- `setPenStrips` (`withStylus.js`, item 20; `setBillStrips` in `native.ts`): while a typed bill has a
  writing strip, the pen types only when it is right on a text box, looked up on every pen touch and
  as it hovers. Bills with no strip, and other screens, are as before.
- The pen button also takes the cursor out of whatever box it was in (`Keyboard.dismiss`).
- **Compile the Kotlin alone** with build-apk.sh's exports (JAVA_HOME, ANDROID_SDK_ROOT,
  `EXPO_NO_METRO_WORKSPACE_ROOT=1`) and `./gradlew :app:compileReleaseKotlin --no-daemon`, about 3 min.

**Build 120** (24 Dec: the shop name taken off in Settings still printed):
- **The paper prints the boxes of its own language only** (`paperText`, `shopNameOnPaper` in `types.ts`):
  name, address, footer. An empty box prints nothing and leaves no blank row. Before, a Kannada bill with
  the Kannada name emptied fell back to the English one. Slip, PDF, payment slip and WhatsApp text alike;
  use these, never `pickLang`, for the shop's own words on paper. Customer and item names still fall back.
- **The main shop name may be empty** too. The app's screens then show `app.brand`; the server keeps
  the old one in `shopNameWas`, by which a backup is still known as this shop's (`shopNamed`).
- Settings says which boxes print now (`set.slipNoteEn`/`set.slipNoteKn`).

**Build 121** (the shop's list of 25 Dec):
- **Cash and digital** (`shared/src/pay.ts`): `paid` is still all the money taken, and `digital` is the part
  of it that was digital, on `Bill`, `Payment` and `Draft.digitalInput`. Money nobody said how is cash.
  - Every bill has the two rows, walk-ins too; Remaining is for customers only. Remaining typed as 0
    puts the rest down as cash. An amount that cannot be read stays red and the bill is not saved
    (`readPay`, `typePay`, `amountOf`; `parsePaid` is gone).
  - Receive payment has both boxes. Slips, rows and History's day total say how it was paid (`howSaid`).
- **Old balance date:** at once from `lastVisit` (`owedSince`), then from the server, put on the bill by
  CUSTOMER (`dateBalances`), not on whichever tab was in front. Missing ones are asked again every 20 s.
- **The app that looked stuck:** an Android Modal belongs to the window, not to its tab, so a dialog left
  open on a hidden tab swallowed every touch. `Dialog` and `CameraScan` show only while their own screen
  does (`useScreenShowing` in `mobile/src/lib/showing.ts`). Any new Modal must do the same.
- **Live drafts no longer move the book stamp:** each stroke made every device read its lists again.
- **Labels:** gap 3 mm and 2 mm of space at the top, both typed where a label is printed (`LabelRoll`).
  With 1 mm each label crept up about 1.8 mm on the shop's roll.
- **Cost under a line** is read from the item's units again (lost in build 118).
- **Ticked count** "n / m" beside the tick-all box.
- **Web:** a dialog takes the cursor once, as it opens (it did after every key), and messages stand above
  the lines, not beside them (`.slip-pane`).

**Build 122** (the shop's list of 28 Dec):
- **Heading row:** one fixed height (`SLIP_HEAD_H`, web `.slip-head`), and the ticked count is laid over
  the ITEM cell. Nothing put in that row may change its height or move ITEM.
- **Group by waits:** a picked item stays where it is until 8 s after it was last touched (pick, quantity,
  rate, unit, price), and nothing moves while the cursor is in a number box or a unit list is open (up to
  20 s after the last key). `GroupWait` in `shared/src/groupWait.ts`; `groupWhenDue`, `lineBox` in both
  `useShop.tsx`; `groupLinesByCategory(lines, held)` keeps waiting lines in their place.
  - Print, Preview and Save do not wait: they use `linesForPaper`. The switch itself acts at once.
  - A line can now move between a tap and an answer from stock: after any `await`, find it by itemId.
- **Old balance in the bill or out of it:** Remove / Add on its row (`Draft.balanceOut`,
  `Bill.balanceOut`; absent means in, the default for every bill). Out, the bill asks for its own lines
  alone, on screen and paper ("Balance of this bill" when part is unpaid); what the customer owes in all
  is worked out as ever.
  - **Its date:** in, the balance takes the bill's day. Out, and the bill paid exactly, it keeps the date
    it had (`keepsBalanceDate`, read by `lastSeen` in both stores and by `GET /customers/:id`). Out but
    part unpaid, or paid over, the balance itself changed that day, so that day it is. Payments and
    Update balance move it as before.
  - `Customer.balanceOutAt` marks a last visit that did not move the date: `owedSince` then says nothing
    and the server is asked (`Repo.balanceSince` when the newest hundred bills do not tell).

**Build 123:** the Remaining box and Update balance open the number pad. `keyboardType` must be a name
Android knows (`numeric` is the number pad with a minus key); iOS-only ones such as
`numbers-and-punctuation` open the whole keyboard without any warning. A check lists every one used.

## Rules that have cost real time before

- **Never write test data to the live Atlas database.** The shop bills on it. Test against a
  scratch server on the JSON file store, then delete `server/.data`:
  `cd server && MONGO_URI= PORT=4100 AUTH_PIN=246810 JWT_SECRET=scratch node dist/index.js`.
  Read-only GETs against the live server are fine.
- **The APK is built locally, in the foreground:** `bash mobile/build-apk.sh`, with a 10-minute
  tool timeout. A backgrounded build gets killed.
  - Bump `android.versionCode` in `mobile/app.json` first.
  - The first build after a folder move or a cache clean recompiles native code, about 25
    minutes.
- **The signing key** is `C:\Users\hp\.keystores\shridhar-release.jks`. Its passwords are only in
  the gitignored `mobile/android/gradle.properties`. Never put either in the repo, which is
  public.
- **Over-the-air updates go to the `preview` channel:** `cd mobile && npx eas update --branch
  preview`. If Metro says "dependencies is not iterable", clear its cache and use
  `--clear-cache`.
- **Push with `git push origin master:main`.** The local branch is `master`.
- **Every receipt change must keep the printers in step.** There are four renderers: two
  printers and two previews. `npm test` includes the dot-for-dot raster parity check.
- **Heredocs eat backslashes.** For edit scripts, write a file with the Write tool and run it.
- Don't sign in to the owner's AWS or Expo accounts, and don't write AWS keys into config.
- Commit trailer: `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Checks

`npm test` covers typecheck, field rules, i18n, raster parity, printer, schema and the API against
a file store.
