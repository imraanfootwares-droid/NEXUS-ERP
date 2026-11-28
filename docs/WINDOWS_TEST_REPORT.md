# Nexus ERP — test report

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
