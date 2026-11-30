# Nexus ERP — test report

## 1.8.3 (30 November 2026): products for every business type

Installer: `dist-desktop/Nexus ERP Setup 1.8.3.exe`. Web: Cloudflare version ea8d92ce (before: 6cfc7f10).
140 unit tests and 72 Windows feature tests pass; checked in the app's code against the test shop's database.

- **Article / item code is optional** in Add Product, the supplier bill's "new product" and Excel import. A blank code
  becomes the name's initials and a number (Green Sandal → GS-0001). A blank code on edit keeps the old one. Only the
  product name is needed. The supplier form no longer forces HSN 6403 and the unit "Pair" on every business.
- **Words follow the unit**: Stock, Send Stock, supplier bills, import, settings and Stock Value say pairs, pieces,
  units, packs, kg… from the business type or the product's own unit. Stock quantities accept decimals (2.5 kg).
- **Quick restock**: "Add Stock" on Home's low-stock list and a Restock button on low / out-of-stock products open one
  form with every size and colour, what is left, a box for each and "same number for every item"; saved together.
- **IMEI / serial, batch and expiry on bill lines**: shops whose products have an IMEI/serial field (electronics) or
  batch/expiry fields (grocery) get boxes on each bill line, printed on every bill design and PDF
  ("— IMEI/S.No: …, Batch B24, Exp 2027-03"). Any shop gets them by adding such a field in Product Options.
- **Stock Value graph**: monthly sales, profit and cost for 12 months, continuing (dashed) to what the stock on hand
  brings at retail and wholesale; hover shows the figures.
- **Safer start-up**: a database that is slow to start after an update or crash is tried four times before it is
  treated as damaged, and the data folder is never deleted (it is only moved aside). Automatic recovery skips backups
  that hold no shop, and says in the log why a backup was skipped.

Not done yet: stock is not tracked per batch (no "expiring soon" list, no oldest-batch-first at billing); batch and
expiry are not asked for on supplier bills.

**Test-PC incident:** the test shop's database was found empty after the app was force-closed and reinstalled from
the testing tools on 29 Nov 22:00. It was restored from that evening's backup (30 tables, 272 rows, 8 photos). The
cause was not proven; the copy of the app started by the testing tools also could not see its own licence and backup
files, so it is most likely an artefact of how it was started. The start-up changes above remove the one code path
that could delete data.

## 1.8.2 (29 November 2026): open items closed

Installer: `dist-desktop/Nexus ERP Setup 1.8.2.exe`, installed over 1.8.1 on the test PC with its data.

- **All Bills**: every bill has a "GST Bill" or "Normal Bill" tag, and tabs filter All / GST bills / Normal bills
  (with counts). The filter works with search and across pages. Credit notes come from GST bills, so they are listed
  with GST bills.
- **Normal Bills now count** in Home (today, month, dues, chart, recent bills) and Stock Value sales and profit.
- **Excel has product photos**: Stock Value Excel (photo column) and the Products sheet of "download all data".
  The web app adds photos for the first 300 / 200 products; the Windows app for all. Checked with a second
  spreadsheet reader. The Reports page and Stock page "Stock Valuation" PDF and Excel now open the same export with
  photos.
- Footwear HSN price rule is explained under GST % in Add and Edit Product.
- Supplier statements: purchases are "Purchases (Cr)", payments "Payments (Dr)", money owed shows "Cr"
  (on screen, Excel, CSV, PDF). Amounts are unchanged.
- Delete on the customer and supplier statement says "Move to Trash" when Trash is on.
- Online Catalogue on an unlinked PC says "Not connected to the website" with what to do.
- Windows Backups tab no longer shows cloud wording or "R2"; the cloud "Backup Now" button is web only.
- Empty sales chart axis reads ₹250 … ₹1k instead of ₹1, ₹1, ₹1.
- "make 1 bills" reads "make 1 bill".

137 unit tests and 70 Windows feature tests pass; the web build was run in the local Cloudflare preview.
`fflate` (used for Excel photos) comes in through existing packages; `npm install fflate --save` failed on an
unrelated peer-dependency conflict, so add it to `package.json` when that conflict is fixed.

Still not done: WhatsApp send not pressed; publishing auto-updates needs a public download address for the installer.

## Last pass before testers: 1.8.0 → 1.8.1 (29 November 2026)

The old 1.0.0 install on the test PC was removed (development data, backed up to
`C:\Users\offic\NexusERP-backup-before-1.8.0-2026-11-29`), then `Nexus ERP Setup 1.8.0.exe` was installed with its
installer and used as a shop would: offline activation key, sign-up, products with JPG, PNG and WebP photos, GST and
Normal bills, return, cancel, delete, Trash restore, supplier purchase with bill photo, second branch, staff login,
stock transfer, logo, every report and download, backups and the update check.

### Fixed in 1.8.1

| Problem found | Effect | Fix |
|---|---|---|
| Shops set up before 1.6.0, or restored from such a backup, are saved as web app shops | After updating, the web app's yearly bill limit (1,000 bills on Tier 1) would stop billing on the PC | The app marks its own shop as a Windows shop at every start and after every restore |
| Profit on Stock Value included GST | Profit and margin too high by the GST collected | Profit is worked out before GST |
| GST report and full-data dates | A bill made on 29 Nov showed as `"2026-11-28T18:30:00.000Z"` | Plain dates (2026-11-29) in India time |
| Send Stock with more than is in stock | Screen showed "Minified React error #441" | "Not enough stock to send …: 7 in this branch" |
| Add Product after saving a product | The next product's form kept the old prices | Prices start empty |
| Shop address from sign-up not used | First bills had no seller address | Sign-up address and phone go on the main branch |
| Sign-up box takes "GSTIN / PAN / Reg. No." | A PAN or a GSTIN with a wrong check digit was printed as the GSTIN on tax invoices | Only a valid GSTIN is used on bills |
| Delete bill asked "Delete permanently?" | Bills actually go to Trash | Says "Move to Trash" when Trash is on |
| Owner sign-in on a PC activated with a key | Waited up to 30 seconds for the website | Waits at most 5 seconds |
| Delivery challan on screen | Transport, LR and vehicle missing (they were in the PDF) | Shown |

All fixes were rechecked in the installed app after updating 1.8.0 → 1.8.1 over the test data (bills, products and
stock unchanged). 137 unit tests and 70 Windows feature tests pass. The web app gets the same fixes only at the next
`npm run deploy`.

### Checked and working

- Windows has no bill limit: with the Tier 4 limit set to 1 in the PC's database, more bills still went through.
- Photos: JPG, PNG and WebP upload from the Add Product form and from the product card; replacing a photo removes the
  old file. Photos and the logo appear in the PDF catalogue (all price choices), Stock Value PDF and bill PDF; the logo
  appears in every report PDF.
- Bills: GST totals (₹5,235.24 + ₹261.76 = ₹5,497), Normal bill, return with refund, cancel, Trash and restore, stock
  correct after each.
- Home chart: Weekly, Monthly, Yearly views with hover details.
- Reports: every report in Excel, CSV, PDF; e-way and e-invoice JSON; full data in Excel, CSV zip and PDF; ledgers.
- Staff: must set a new password first, sees only allowed menus, blocked from GST and full-data exports.

### Still open (decisions or larger work)

- **Normal Bills are left out of Home and Stock Value sales and profit** (they are in reports and stock). Decide
  whether they should count.
- **Excel exports have no pictures.** CSV cannot hold pictures; Excel can, but needs new export code.
- The report-page "Stock Valuation" PDF shows the logo but not product photos (the Stock Value page PDF does).
- The footwear HSN price rule (5% up to ₹2,500, 18% above) overrides the GST % typed on a product, without saying so.
- Supplier statements show money owed to a supplier as "Dr"; accountants expect "Cr".
- Online Catalogue on a PC activated with a key says "Could not reach the website" instead of "not connected to an
  account".
- Your website has no update file yet (`/updates/latest.json` is missing), so apps report "up to date".
- WhatsApp sending was not pressed (it would open a chat with the test number).

## Earlier pass

Installer: `dist-desktop/Nexus ERP Setup 1.6.0.exe` (29 November 2026).

## How it was checked

- A side-by-side **test copy** of the installer ("Nexus ERP Test") had version 1.5.0 installed, was updated to 1.6.0
  with the app's own updater, then filled with large test data and used through browser control. It is the same code
  with throwaway licence and update keys and its own data folder. The existing Nexus ERP install and its data on the
  test PC were not changed.
- Test shop size: 100,000 bills, 15,000 products (35,000 sizes), 30,000 customers, 10,000 suppliers, 20,000 expenses,
  6,000 photo files.
- Automatic tests: 131 unit tests, 61 Windows feature tests, updater tests, desktop end-to-end tests and security
  tests. All pass.

## Passed in the installed app

| Area | Result |
|---|---|
| Update 1.5.0 to 1.6.0 | Installed and reopened by itself; bills, money and stock unchanged |
| New Bill with 15,000 products | Opens in 2 seconds; search 25 ms; bill saved in under 1 second |
| All Bills, search, ledger, other screens | Under 3 seconds each; every old bill reachable by page or search |
| Bill preview | Opens; if the app's service does not answer it says so and **Try again** works |
| Send on WhatsApp | One click saves the PDF and opens the customer's chat; asks for a number when none is saved |
| GST on New Bill | CGST/SGST or IGST shown; rate changed per item or for all items; state chosen for IGST; saved and edited correctly |
| GST bill layout | All ten designs on A4 and A5, receipt paper and PDF; one to three copies; buyer details required from ₹50,000 |
| Uploads | 48-megapixel photo, 36 MB logo, damaged file (explained), 5,000-line CSV with Hindi names |
| Backup and restore | 217 MB backup in 28 s; restore in 38 s with every row and photo identical; damaged file refused |
| Downloads with all data | Sales CSV 1 s, stock Excel 1 s, all-data Excel 25 s, report PDF 15 s, stock value PDF 79 s, 2,500-page catalogue about 95 s |
| Billing during a long PDF | Stays usable (slowest request 0.6 s) |

WhatsApp opening was recorded rather than performed in the test copy. Putting the PDF on the clipboard was checked
separately on the test PC.

## GST invoice rules followed

Based on rules 46 and 48 of the CGST Rules, 2017, read from
[CBIC's invoice rules page](https://cbic-gst.gov.in/gst-invoice-rules.html) and a
[copy of rule 46](https://gstzen.in/a/tax-invoice-cgst-rule-46.html). The official rule 46 page could not be opened.
**Ask your accountant to confirm one printed bill before relying on it.**

- Supplier name, address, GSTIN and state; bill number (16 characters at most); date.
- Buyer name, address, GSTIN; both required in the billing screen from ₹50,000 for buyers without a GSTIN.
- HSN code, description, quantity with unit, taxable value, tax rate and tax amount for every item.
- HSN-wise table of CGST + SGST (same state) or IGST (other state); place of supply; reverse charge "No".
- Signature space; "Original for Recipient", with Duplicate and Triplicate copies on request.
- CGST and SGST are always equal. Tax is now rounded on each half, which can differ by one paisa from older versions.
  Saved bills are not changed.

## Releasing an update

1. Raise `version` in `desktop/package.json`, then `npm run desktop:build:win`.
2. Upload `dist-desktop/Nexus ERP Setup <version>.exe` to a public `https://` download address.
3. `npm run desktop:publish -- --url="<that address>" --notes="What changed"`
4. `npm run deploy` (this also updates the live database).

Back up the `.license-keys` folder. Without `update-private.pem`, installed apps cannot be updated automatically.

## Not tested

- Clicking through the installer window by hand, and the Windows print window.
- Real printers (A4, 80 mm, 58 mm), barcode scanner and camera.
- Pasting the bill into a real WhatsApp chat.
- Upgrading from an installed 1.0.0 to 1.4.0 copy with real data.
- Sign-up, approval, sync and updates against the **live** website.
- The AI bill scanner, restoring a backup on another PC, a slow PC.

## Known limits

- Plan limits on users and branches still apply, as set by the Super Admin for each licence.
- PDF reports stop at 5,000 rows and the "all data" PDF at 1,000 rows per table and 7 columns. Excel and CSV are complete.
- "Recent changes" across all bills shows the latest 500; each bill's own history is complete.
- Very large screens load every product and customer; a slow PC will feel this with tens of thousands of them.
- The Windows app keeps its newest 10 backups, one a day for 30 days and one a month for 2 years, and removes older
  copies sooner when the drive is nearly full.
- Cloud backup is not configured. One cloud upload also cannot exceed 100 MB.
- WhatsApp does not let another program attach a file or press Send: press Ctrl+V, then Enter.
- Not supported: e-invoice IRN/QR printing, reverse charge, composition-scheme wording.
- Products saved at 0% GST before version 1.5.0 stay at 0%: check **GST %** on existing products.
- Shops created before version 1.5.0 have the main branch set to Maharashtra: check **Shops & Team**.
- GSTR-1 and the HSN summary include "Normal Bill" sales; the Home dashboard leaves them out.
- Excel and CSV exports do not contain pictures.
- Versions 1.4.0 and older cannot update themselves: install the new version once by hand.
- The installer is not code-signed, so Windows shows a warning.
- Returns or restores made before the 1.5.0 fixes are not corrected retroactively.
