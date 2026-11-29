# Nexus ERP — Complete User Guide

Version 1.8.0 · Web app and Windows app · Words in **bold** are the buttons and boxes you see on screen.

## Contents

1. [The whole app in one picture](#1-the-whole-app-in-one-picture)
2. [Super Admin flow](#2-super-admin-flow)
3. [Plans: who gets which feature](#3-plans-who-gets-which-feature)
4. [Shop owner: getting in](#4-shop-owner-getting-in)
5. [First-time shop setup](#5-first-time-shop-setup)
6. [Staff and permissions](#6-staff-and-permissions)
7. [Products and stock](#7-products-and-stock)
8. [Making a bill](#8-making-a-bill)
9. [GST bills](#9-gst-bills)
10. [After the bill: edit, history, revert, return, cancel, delete](#10-after-the-bill-edit-history-revert-return-cancel-delete)
11. [Customers and dues](#11-customers-and-dues)
12. [Suppliers and purchases](#12-suppliers-and-purchases)
13. [Sending stock between shops](#13-sending-stock-between-shops)
14. [Reports, expenses and day-end close](#14-reports-expenses-and-day-end-close)
15. [Bill designs](#15-bill-designs)
16. [Website, PDF catalogue, enquiries, stock value](#16-website-pdf-catalogue-enquiries-stock-value)
17. [Backups, restore and updates](#17-backups-restore-and-updates)
18. [A full day in the shop](#18-a-full-day-in-the-shop)
19. [Problems and answers](#19-problems-and-answers)

Tip: inside the app, every screen has a **How it works** button at the top.

---

## 1. The whole app in one picture

```text
SUPER ADMIN (you, the seller of the software)
   │  creates or approves businesses, sets plan and renewal date, blocks / unblocks
   ▼
SHOP OWNER
   │  sets up shop and GST details, adds products, branches and staff, sees everything
   ├──► BRANCH ADMIN (manager of the assigned shops)
   └──► COUNTER STAFF (makes bills, checks stock)

Goods:   Supplier ──purchase bill──► Stock ──bill──► Customer
Money:   Customer pays (Cash / UPI / Card) or owes ──► Ledger ──► Day-end close ──► GST reports
```

### Web app or Windows app?

| | Web app | Windows app |
|---|---|---|
| Used on | Any phone or computer browser | One shop PC |
| Bills and stock are saved | In the online database | On that PC |
| Internet | Needed (billing can queue for a short drop) | Needed for first sign-in (or use an activation key); billing works offline |
| Unpaid after renewal date | Stays open until Super Admin presses **Block** | Locks by itself 2 days after the due date |
| Record limits | Some list and history limits | No record or history limits |
| Trash | Clears after 15 days | Kept until you empty it |
| Use from a phone or another computer | Yes | No, only on that PC |
| Online shop for buyers | Website, enquiry inbox, catalogue link (by plan) | Optional capped **Online Catalogue** published from the PC (T4) |
| Limits | Storage, photos, history, staff and shops | Staff and shops by plan; no record limits |

The Super Admin chooses web or Windows for each business and can switch it later. Switching does **not** copy bills or stock between the website and the PC.

---

## 2. Super Admin flow

### 2.1 Sign in

1. Open `https://app.erp-nexus.workers.dev/login?portal=super`.
2. Choose **Super Admin**, enter email and password, press **Log In**.
3. On a phone, use **Add to Home Screen** to keep it as an icon.

Menu: **Dashboard**, **Customers**, **Enquiries**, **Settings** (your contact and UPI details, block history, GST codes), **Infrastructure** (backups and data download).

### 2.2 The two ways a new customer starts

```text
Way A: Customer signs up ──► "Verification Under Review" ──► You Approve ──► App opens
Way B: You add the customer ──► Send sign-in on WhatsApp ──► They sign in ──► They set own password
```

#### Way A — approve a customer who signed up

1. **Customers** → filter **Needs approval**.
2. Press **Approve** on their row.
3. Choose **Starting Plan Tier**, price, renewal date and (optional) a new password.
4. Press **Approve KYC & Activate Workspace**.
5. Their app or browser opens by itself within about a minute.

To refuse: press **Reject**, write the reason, press **Reject KYC**. They see your note, correct their details and press **Resubmit for KYC Approval**.

#### Way B — create the account yourself

1. **Customers** → **Add customer**.
2. Choose **Web app** or **Windows app**.
3. Fill: business name, owner name, email (their login), WhatsApp number.
4. Choose the plan (T1–T4), yearly price, renewal date and shop state (this decides GST).
5. Optional under **More options**: business type, password, GSTIN, own website domain.
6. Press **Create customer**.
7. Press **Send on WhatsApp** (or **Copy**) to send the sign-in details.
8. **Windows customer only:** also give them the installer file `Nexus ERP Setup <version>.exe`.

### 2.3 What to copy and where to paste

| What | You get it from | The customer puts it in |
|---|---|---|
| Email + password | **Send on WhatsApp** after creating | Login screen |
| Website address | `https://app.erp-nexus.workers.dev/login` | Browser |
| Installer file | Your build folder `dist-desktop` | Their PC |
| PC code (starts `NX-`) | Their activation screen (**Copy**) | You paste it in **Create activation key** |
| Activation key (starts `NX1.`) | **Create activation key** | Their **Use activation key** box |
| Password reset code (starts `NXPW1`) | **Password → Create offline reset code** | Their **Forgot password?** screen |

### 2.4 Manage a customer

Open **Customers** → **Manage** on their row. Tabs: **Control Panel**, **Features**, **Role permissions** (web customers), **Usage & limits**.

| I want to | Do this |
|---|---|
| Stop their access | **Block** → write the message they will see and the amount (optional) → **Block now** |
| Give access back | **Unblock** |
| Remove from the list (data is kept) | **Archive this customer** → confirm |
| Change plan | **T1 / T2 / T3 / T4** switch |
| Turn one feature on or off | **Fine-tune features** |
| Give a new password | **Password** → **Set password** → send on WhatsApp |
| Extend renewal | **+1 month / +6 months / +1 year** → **Save renewal** |
| Windows: a few extra days | **Give extra days** |
| They paid | **Record payment** (moves the due date and can unblock) |
| Move web ↔ Windows | Switch under **Which app they use** |
| See bills used (web) | **Customers** list: **Bills this year** shows used and limit for every customer |
| Raise or lower one customer's bill limit | **Manage** → **Bills this financial year** → **+500 / +1,000 / −500 / −1,000** or type a number → **Save limit**. **Use plan number** puts it back |
| Windows: size of the online catalogue | **Usage & limits → Online Catalogue Products** (50 by default, 0 = off, up to 500) → **Save Limits** |
| Windows: allow the online catalogue below T4 | **Features** → switch on **Live Website & Photo Showcase** |
| They changed PC | **Allow a new PC** |
| Add a shop or staff (web customers) | **Add branch or staff** at the top. Windows staff are added on the shop PC |

Password reset requests from web users appear on your **Dashboard**.

### 2.5 Windows shop with no internet

```text
Shop: copies PC code (NX-…)  ──►  You: customer page → "Shop has no internet? Create an activation key"
You: paste code → "Create activation key" → "Send on WhatsApp"
Shop: pastes key → "Use activation key"
```

- On a new PC the shop opens the code screen with **No internet? Use an activation key**.
- After the key, a new PC asks them to create the business. They must use **the same email and password** you have for them, so the PC links to their account when they next sign in online.
- The key already carries plan, renewal date, extra days and block status.
- Forgotten password offline: **Password** → **Create offline reset code** (valid 24 hours).

### 2.6 Renewal and locking

```text
Due date ──► 2 days grace (warning shown) ──► Windows app LOCKS (no data is deleted)
To open it again: Record payment / Give extra days  ──►  shop presses "Check again"
```

- With internet, no key is needed. An online Windows PC also picks up changes within 30 minutes and at every start.
- A PC kept offline follows its last key until the renewal date plus grace.
- Web customers do not lock by themselves. Press **Block** when needed.

---

## 3. Plans: who gets which feature

| Feature | T1 Simple Billing & GST | T2 Billing + Stock | T3 Multi-Branch | T4 Complete + Online Store |
|---|:-:|:-:|:-:|:-:|
| GST and Normal bills, PDF, bill designs | ✔ | ✔ | ✔ | ✔ |
| Discounts, split payment, cancel, returns and exchange | ✔ | ✔ | ✔ | ✔ |
| Products, sizes/colours, auto stock minus, alerts | ✔ | ✔ | ✔ | ✔ |
| Sales dashboard, day-end close, GST exports | ✔ | ✔ | ✔ | ✔ |
| Customers, ledger, collect dues | | ✔ | ✔ | ✔ |
| Excel product upload | | ✔ | ✔ | ✔ |
| **Edit finished bills, History, Revert, Delete, Trash** | | | ✔ | ✔ |
| Suppliers and purchase bills, AI bill scan, bill photos | | | ✔ | ✔ |
| Send stock between shops, profit reports | | | ✔ | ✔ |
| Automatic cloud backups (web), PDF catalogue | | | ✔ | ✔ |
| Web app: website and enquiries inbox | | | | ✔ |
| Windows app: online catalogue (capped) | | | | ✔ |
| **Users / shops** | 5 / 1 | 5 / 1 | 10 / 5 | 15 / 10 |
| **Web app: bills per financial year** | 1,000 | 2,000 | 3,000 | 4,000 |
| Windows app: bills | No limit | No limit | No limit | No limit |

The Super Admin can switch single features on or off for a business. If a button or menu item is missing, check the plan first, then the person's permissions.

---

## 4. Shop owner: getting in

### 4.1 Web app

**Create your own account**

1. Open `https://app.erp-nexus.workers.dev/signup`.
2. Fill business name, industry, your name, email, phone, GSTIN (optional), address, password.
3. Tick the agreement box and press **Sign Up**.
4. Wait on **Verification Under Review**. Press **Check Approval Status** if you like; it also checks by itself.

**Already have an account:** open `/login`, choose **Owner**, enter email and password, press **Log In**. If asked, set your own new password.

### 4.2 Windows app

1. Run `Nexus ERP Setup <version>.exe`. If Windows shows SmartScreen, press **More info → Run anyway**.
2. Accept the terms.
3. Press **Create account** (new) or **Sign in** (account made by the Super Admin). Keep internet on this first time.
4. New accounts wait for approval. The app opens by itself once approved.

**No internet:** use **No internet? Use an activation key** → **Copy** the PC code → send it to the Super Admin → paste the key → **Use activation key**.

**Locked screen:** shows the reason and amount due. After paying, press **Check again**, or paste a key. Locking never deletes data.

### 4.3 Forgot password

| Who | Steps |
|---|---|
| Counter staff or manager | Ask the owner: **Shops & Team** → the person → **Reset Password** |
| Web owner | Login screen → **Forgot password?** → enter email → send. The Super Admin sets a new one |
| Windows | Login screen → **Forgot password?** → send your PC code to the Super Admin → paste the code → new password → **Reset Password Offline** |

---

## 5. First-time shop setup

Do these once, in order.

```text
1 Shop + GST details → 2 Tax rules → 3 Look & categories → 4 Bill design → 5 Branches → 6 Staff → 7 Products → 8 First bill
```

### 5.1 Shop, GST and bank details

**Profile & Settings → My Profile, Bank & GST**

- Shop name, **GST Number (GSTIN)**, address, phone, email, signature name, logo.
- Bank account, IFSC, UPI ID.
- Press **Save Shop & Bank Details**. These print on every bill.

### 5.2 Tax and billing rules (same tab, lower down)

| Setting | Meaning |
|---|---|
| **Charge GST on Bills** | Off if your shop is not GST registered |
| **Allow Non-GST Estimates** | Lets staff make Normal Bills |
| **Allow Billing at 0 Stock** | Warns instead of stopping the sale |
| **How are your product prices set?** | **Tax Included in Price** (retail MRP) or **Add Tax on Top** (wholesale) |
| **HSN code length** | 4 digits (turnover up to ₹5 Cr) or 6 digits (above) |
| **Your shop state** | Decides CGST+SGST or IGST |

Press **Save Tax & GST Settings**.

### 5.3 Look and product categories

- **Shop Look:** theme, brand colour, tagline, ledger columns → **Save Brand Settings**.
- **Product Options:** categories (Men's, Women's, Children's, Baby…) with their sizes, colours, extra fields and pairs per box.

---

## 6. Staff and permissions

### 6.1 Add a shop

**Shops & Team → Add Branch / Shop** → name, short code, type, state → **Create Branch**. The short code starts the bill numbers.

### 6.2 Add a person

1. **Shops & Team → Add Staff**.
2. Full name, role (Branch Admin or Counter Staff), login username, temporary password, shops.
3. **Create Staff**.
4. Give them the username and password. They choose **Staff** (or **Branch**) on the login screen and must set a new password the first time.

### 6.3 What each role can do (default)

| Task | Owner | Branch Admin | Counter Staff |
|---|:-:|:-:|:-:|
| Make GST and Normal bills, view bills | ✔ | ✔ | ✔ |
| Add customers, collect dues | ✔ | ✔ | ✔ |
| View stock, record incoming stock, receive transfers | ✔ | ✔ | ✔ |
| View enquiries | ✔ | ✔ | ✔ |
| Edit bills, History, Revert | ✔ | ✔ | |
| Discounts, returns, cancel, day-end close | ✔ | ✔ | |
| Create products, Excel upload, suppliers, send stock | ✔ | ✔ | |
| Sales and GST reports, Trash, PDF catalogue | ✔ | ✔ | |
| **Stock Value** page (cost and profit) | ✔ | ✔ | |
| Bill designs, website, tax settings, backups, staff accounts | ✔ | | |

Change these in **Shops & Team → Staff Access**: tap a box to allow or block. It saves by itself.

---

## 7. Products and stock

### 7.1 Add one product

1. **Stock & Products → Add Product**.
2. Photo (optional), **Product name**, **Model / article code**.
3. Pick a **Category** — its sizes and fields appear.
4. Enter stock as **Pairs / Pieces** or **Cartons / Boxes**, and the shop.
5. **Retail**, **Wholesale**, **Cost** and **MRP** prices.
6. **HSN / SAC code** and **GST %**.
7. **Save Product**.

Fill **Cost price** (needed for profit and stock value) and **MRP** (printed on labels).

### 7.2 Add many products with Excel

**Stock & Products → Upload Excel** → choose the shop → **Download .xlsx Template** → fill it → upload (.xlsx or .csv) → check the rows → **Commit All Rows**.

### 7.3 Daily stock work

| Task | Where |
|---|---|
| Add or reduce stock | Product card → **Open sizes & add/deduct stock** |
| Change details or price | **Edit Product** |
| Hide an old product | **Delete / Archive Product** |
| See low or finished items | **Low Stock**, **Out Stock**, **Alerts** |
| See every stock movement and who did it | **Ledger** |
| Print box stickers | **Barcodes** → **Print Sticker Sheet** (300 labels per set) |
| Change sizes or categories | **Categories** |
| Switch view | Cards, Table, Size × Colour matrix |

### 7.4 How stock moves by itself

| Action | Stock |
|---|---|
| Finalize a bill | Goes down |
| Hold a bill (draft) | No change |
| Edit or revert a bill | Corrected to match |
| Return, cancel or delete a bill | Comes back |
| Restore a bill from Trash | Goes down again |
| Purchase bill | Goes up |
| Send stock to another shop | Leaves the sender; added when the other shop presses **Receive** |
| **Quick Item** on a bill | No change (it is not a saved product) |

---

## 8. Making a bill

```text
New Bill → Normal or GST → add items → customer → discount → payment → Preview → Finalize & Print
```

### 8.1 Steps

1. Press **New Bill**.
2. Choose **Normal Bill** or **GST Bill** (top right of the bill).
3. Add items:
   - Tap a product, or
   - type in **Scan barcode, or search name, model or SKU...**, or use a barcode scanner or the camera button, or
   - **Quick Item** for something not saved (name, HSN, qty, GST %, price → **Add to Bill**).
4. Adjust **quantity** (+ / −), **price** per piece, **Box/Ctn**, **HSN**.
5. Customer:
   - Walk-in: leave as is.
   - New buyer: type name and phone. They are saved to Customers automatically.
   - Saved buyer: press **Change** and search by name, phone or GST number (filters: All, Wholesale, Retail, Has Due).
6. Discount: **Item discounts** for one item, or **Bill discount** in ₹ or %.
7. Payment:
   - Tap **Cash**, **UPI** or **Card** to pay the full amount.
   - Part or split payment: type the amounts.
   - Anything unpaid stays as the customer's **due**. Always add a phone number when leaving a due.
   - If the customer has store credit, **Credit available** appears; enter how much to use.
8. Press **Preview** to check, then **Close & Edit Bill** or **Finalize & Print**.

Wholesale customers get wholesale prices, tax added on top (if GST is on) and their saved discount.

### Web app: yearly bill limit

Web shops can make a set number of bills from 1 April to 31 March (see [plans](#3-plans-who-gets-which-feature)). The Super Admin can change it for any shop. The Windows app has no limit.

| | What happens |
|---|---|
| From 80% used | A warning on **Home** and **New Bill** shows how many are left |
| Limit reached | New GST and Normal bills stop. **Hold**, viewing, printing, editing, returns, exchanges and receiving payments still work |
| 1 April | The count starts again |

- Counted: GST and Normal bills, including an exchange's replacement bill. Cancelling or deleting a bill does not give it back.
- Not counted: held bills and return credit notes.
- A bill made while offline is still accepted when it uploads, and is counted.

### 8.2 Hold a bill for later

Press **Hold**. It appears in **All Bills** as **DRAFT** with no bill number and no stock change. To finish it: **All Bills → Edit** → **Finalize & Print**. To throw it away: the **Delete Draft** icon.

### 8.3 Print and share

On the bill page: **PDF**, **Send on WhatsApp**, **Share PDF**, **Print**. For GST bills choose **Copies to print**: Original only, Original + Duplicate, or All three.

**WhatsApp**

| App | What happens |
|---|---|
| Web | The chat opens with the amounts and a PDF link (valid 90 days). Press send |
| Windows | The chat opens. Press **Ctrl+V** to attach the bill, then **Enter** |

Use the pencil button to change the number or message first.

### 8.4 If the internet drops (web app)

Keep the **New Bill** screen open and bill as usual. The bill is saved on that device with a number like `MAIN1/26-27/0001` and uploads when the internet returns. Check the connection icon at the top → **Sync Now**. Do not clear browser data before it syncs. The Windows app does not need this.

---

## 9. GST bills

### 9.1 Before your first GST bill

- GSTIN, address and shop state saved ([section 5](#5-first-time-shop-setup)).
- Every product has an **HSN code** and **GST %**.

### 9.2 Make a GST bill

1. **New Bill** → **GST Bill** → add items.
2. Open **GST & delivery**:
   - **How is GST calculated?**
   - **GSTIN** of the buyer (if they have one)
   - **State / place of supply**
   - **Billing address**
   - **Deliver to a different address** (optional)
3. Check the tax at the bottom, take payment, **Finalize & Print**.

### 9.3 Tax Included, Add Tax Extra, No Tax

Example: price ₹300, GST 5%.

| Choice | Taxable value | GST | Customer pays |
|---|---|---|---|
| **Tax Included** | ₹285.72 | ₹14.28 | ₹300 |
| **Add Tax Extra** | ₹300 | ₹15 | ₹315 |
| **No Tax** | ₹300 | ₹0 | ₹300 |

### 9.4 CGST + SGST or IGST

```text
Buyer in YOUR state      → CGST + SGST (half each)    e.g. 2.5% + 2.5%
Buyer in ANOTHER state   → IGST (full rate)           e.g. 5%
```

- The app decides from the **place of supply**.
- To bill another state: press the **IGST** tab at the bottom → **Choose the buyer's state**.

### 9.5 Change the rate while billing

| Change | How |
|---|---|
| One item, same state | Edit its **CGST %** or **SGST %** box. The other one follows |
| One item, other state | Edit its **IGST %** box |
| Every item at once | Use the rate boxes in the bottom panel |

Press **Tax details** (beside the item count, near the total) to see the breakdown.

### 9.6 Rules the app checks

- Items without at least a 4-digit HSN show a warning.
- A GST bill with ₹50,000 or more taxable value needs the buyer's **name and billing address**, or their **GSTIN**.
- For bills of ₹50,000 or more an **E-Way Bill No** box appears (type the number you got from the government portal).
- Footwear is normally 5% up to ₹2,500 per pair and 18% above. Confirm rates with your accountant.

### 9.7 What prints on a GST bill

Your name, address and GSTIN · **TAX INVOICE**, ORIGINAL FOR RECIPIENT · bill number and date · place of supply · buyer and delivery address · per item: HSN, GST %, quantity and unit, rate, taxable value · CGST + SGST or IGST · total and amount in words · paid and balance due · HSN-wise tax table · state codes, "reverse charge: No" · bank details and signature.

### 9.8 Not included

The app does not register e-invoices (no IRN or QR code), and does not handle reverse charge or composition-scheme wording. **GST & Reports** only gives you JSON files for e-invoice and e-way bill portals.

### 9.9 Normal Bill vs GST Bill

| | Normal Bill | GST Bill |
|---|---|---|
| Tax shown | No | Yes |
| Number looks like | `MAINE/26-27/0001` | `MAIN/26-27/0001` |
| Stock goes down | Yes | Yes |
| **Return / Exchange** button | No — use Edit or Cancel | Yes |

Numbers restart each financial year. `MAIN` is the shop's short code. Return credit notes look like `MAINC/26-27/0001`.

---

## 10. After the bill: edit, history, revert, return, cancel, delete

Everything is on **All Bills**. Use **Search all bills** to find a bill, and **Older bills / Newer bills** to page through.

### 10.1 Which one should I use?

```text
Wrong item, price, quantity or payment typed?        → EDIT
Want the earlier version back?                       → HISTORY → Revert
Customer brought goods back or wants another size?   → RETURN / EXCHANGE
Sale did not happen, keep it on record?              → CANCEL / VOID
Test or duplicate bill, remove it from the list?     → DELETE (goes to Trash)
Customer is paying an old due?                       → RECEIVE
```

| | Bill stays in list | Stock | Customer due | Can undo |
|---|---|---|---|---|
| Edit | Yes, same number | Corrected | Corrected | Yes, History → Revert |
| Return | Yes, plus a credit note | Comes back | Reduced first | No |
| Cancel | Yes, marked **cancelled** | Comes back | Removed | No |
| Delete | No, in Trash | Comes back | Removed | Yes, Trash → Restore |

Edit, History, Revert and Delete need plan T3 or T4 and permission. On T1 and T2, **Cancel** the wrong bill and make a new one.

### 10.2 Edit a bill

1. **All Bills → Edit**.
2. The top says **Editing Bill …**. Change items, price, customer or payment.
3. **Save Bill Changes** (or **Cancel Edit** to leave it unchanged).

The bill number stays. Stock and dues adjust. The change is written to History.

### 10.3 History and Revert

1. Press **History** on the bill.
2. Each change is a version (**v1, v2, …**) showing who, when, and **What changed: Before → After**.
3. Press **Revert to Before vN** and confirm.

```text
Original bill (₹300)
   └─ v1  edited    ₹300 → ₹600        "Revert to Before v1" = back to the original
        └─ v2  reverted ₹600 → ₹300    "Revert to Before v2" = back to ₹600
```

- A revert is itself saved as a new version, so you can undo it.
- Stock and balances are corrected automatically.
- **Change & Delete History** (top of All Bills) lists recent edits, reverts and deletions for all bills.
- Purchase bills and ledger entries have history too.
- Web app keeps the latest 50 versions per bill for 180 days (the Super Admin can change this). Windows keeps every version.

### 10.4 Return or exchange (GST bills)

1. Press **Return / Exchange**.
2. Enter **Return Qty** for each item coming back.
3. Optional: pick a **Replacement size / variant** for an exchange.
4. **Settlement Mode** (named **Refund Difference Mode** during an exchange): **Give the money back** or **Add to Customer Credit Balance**. If giving money back, choose Cash, UPI, Card or Bank Transfer.
5. Add a note, then **Issue Credit Note & Restock**.

How the money works:

- Any **unpaid** part of that bill is cancelled first; only the rest is refunded or kept as credit.
  Example: bill ₹300, ₹100 still unpaid, full return → ₹100 removed from the due, ₹200 given back.
- Exchange: the app makes a credit note for the old item and a new bill for the replacement. Collect the extra, or refund / credit the difference.
- You cannot return more than was sold.
- After a return, that bill can no longer be edited, cancelled or deleted. The credit note cannot be edited or cancelled either.

### 10.5 Cancel (void)

1. Press the **Cancel / Void Bill** icon.
2. Type the reason → **Confirm Void & Restock**.

The bill stays with status **cancelled** and cannot be edited. Stock returns and the due is removed. If money was already taken, hand it back yourself; the day-end close no longer counts that bill's payments.

### 10.6 Delete and Trash

1. Press the **Delete bill permanently** icon and confirm. Stock and balance are reversed and the bill moves to **Trash**.
2. **Trash → Restore** brings it back (stock goes down again). **Delete Forever** or **Empty Trash** removes it for good.

Trash holds sales bills, purchase bills and expenses. Web clears items after 15 days.

### 10.7 Receive a due payment

1. **All Bills → Receive** on that bill.
2. Check the amount (part payment is fine), choose **Paid by**, **Save payment**.

You can also take money on the customer's account ([section 11](#11-customers-and-dues)). Use one way for each payment, not both. If money was already taken on account, the app will not let you collect it again on the bill.

### 10.8 Bill status

| Status | Meaning |
|---|---|
| draft | Held, not finished |
| paid | Nothing owed |
| partial | Part paid |
| unpaid | Nothing paid yet |
| cancelled | Voided |

---

## 11. Customers and dues

1. **Customers → Add Customer / Dealer** (or they are saved from New Bill).
2. The top shows total customers, money to collect and accounts with dues.
3. Press **Open** for the statement (ledger): every bill, payment, return and the closing balance.

| On the statement | Use it for |
|---|---|
| **Add / Deduct ₹** | **− Customer Paid Me** (record money received) or **+ New Bill / Due** (add an amount owed) |
| **Send** | Send a bill on WhatsApp |
| **Edit Bill** | Correct a bill |
| **Download** | Statement as a file to share |
| **Manage** / **More** | Extra actions on the statement |

**Dr** means the customer owes you. **Cr** on a customer's balance means they are in advance.

---

## 12. Suppliers and purchases

```text
Add Supplier → Open → New Purchase Bill → stock goes up, balance you owe goes up → Pay / Adjust ₹
```

1. **Suppliers → Add Supplier** (only the name is required).
2. **Open** → **New Purchase Bill (Adds Stock)**.
3. Choose the shop, supplier bill number, and a photo (**Upload Bill Photo**, optional).
4. Add items:
   - choose an existing product, or
   - **Create New Product** → **Create & Add to Bill**, or
   - **Other item** (soles, boxes, transport — no stock).
5. Enter **Paid today** and **Paid by**.
6. **Save Bill & Add Stock**.

**AI scan (optional):** press **Scan Physical Bill with your AI tool** → copy the prompt → upload the paper bill's photo to your AI tool → paste its reply → check every row before saving.

Later: **Pay / Adjust ₹** to record payments, **Edit Bill** to correct, **Bill Photo** to view the paper bill, **Download** for the statement.

---

## 13. Sending stock between shops

Needs at least two shops.

1. **Send Stock** → **From** shop and **To** shop.
2. Choose **Cartons / Boxes** or **Pairs / Pieces**, the model, and the sizes → **Add Selected**.
3. Transport name, LR number, vehicle number (optional).
4. **Send Stock & Print Slip**.
5. When goods arrive, the receiving shop presses **Receive** in **Transfer History**.

---

## 14. Reports, expenses and day-end close

**GST & Reports** has three tabs.

### 14.1 GST & Accounting Exports

Choose **From date**, **To date**, **Format** (Excel, CSV, PDF), then press a report:

| Report | For |
|---|---|
| Sales Register (GSTR-1) | All sales and returns |
| Purchase Register (ITC / GSTR-3B) | Purchases and input tax |
| HSN Summary Report | HSN-wise totals |
| Stock Valuation | Value of stock in hand |
| E-Way Bill JSON / E-Invoice IRP JSON | Files for the government portals |

The Sales Register lists Normal Bills as well as GST bills (see the invoice type column); returns count as minus and cancelled bills as zero. Let your accountant check it before filing.

### 14.2 Expenses

Shop, category, amount, payment mode, note → **Save Expense**.

### 14.3 Day-end cash close

1. **Day-End Cash Reconciliation**.
2. Choose the shop, count the drawer, type **Physical counted cash**.
3. **Lock Day-End Close**.

The app compares your count with the expected cash: cash sales and cash received, minus cash expenses, cash refunds and cash paid to suppliers. Count first, then lock.

---

## 15. Bill designs

1. **Bill Designs** → **GST Bills** or **Normal Bills**.
2. Pick one of the 5 layouts and the paper: A4, A5, 80 mm or 58 mm roll.
3. Set colour, titles, thank-you message, return note, and switch logo, bank details, HSN, delivery address, UPI on or off.
4. Press **Save as Default** for that bill type.

**New Bill Screen** changes how the billing screen looks. Shop and bank details come from **Profile & Settings**.

---

## 16. Website, PDF catalogue, enquiries, stock value

### Website (web app, T4)

Buyers see a saved copy of your pages, so the site stays fast. Changes you make to products, prices, photos or website settings show at once; stock changes from billing can take about 5 minutes.

**Website** → switch **Show on Website** for each product, mark **New Arrival**, upload photos → **Website Settings** → **Copy Website Link** and share it. Products are hidden until you switch them on.

### Online Catalogue (Windows app, T4)

A Windows shop keeps everything on its PC, but can publish a small catalogue that buyers open on any phone. Needs internet.

```text
Online Catalogue → switch on Show Online → WhatsApp number → Publish Online → Copy Link → send to buyers
```

1. Open **Online Catalogue** in the menu.
2. Switch on **Show Online** for each product (up to your limit, normally 50). **New Arrival** products are listed first.
3. Check **Catalogue Title** and **WhatsApp Number for Buyers**. Under **Prices shown online** pick any of **MRP, Retail, Wholesale, Cost**, or **No prices**, and switch **Show descriptions** on or off.
4. Press **Publish Online**, then **Copy Link**.
5. After changing products or prices, press **Update Online Catalogue** (wait a minute between publishes).
6. **Remove from Internet** takes it down.

What goes online: product name, model code, category, description (if shown), the prices you picked and one small photo. Bills, stock and customers never leave the PC, and a price you did not pick (including cost) is not sent. Buyers enquire on WhatsApp; there is no online inbox.

The page is hidden if the account is blocked, the renewal is overdue past the 2 days' grace, the plan no longer includes it, or the limit is 0. A lower limit shows fewer products. Publishing and removing show to visitors at once. Changes made by the Super Admin can take about 5 minutes, and the first visitor after that may still see the old page.

After the Super Admin switches the feature on, the shop PC picks it up within 30 minutes, or at once with **Check again** (**Profile & Settings → Backups → License / Code**).

### PDF Catalogue (T3, T4)

**PDF Catalogue** → title, **Prices shown in the catalogue**, WhatsApp number, what to show → **Save** → **Preview Catalogue** → **Download PDF** or **Copy Catalogue Link**. The web app puts up to 150 products in one PDF. The Windows app only makes the PDF file; use **Online Catalogue** for a link.

**Prices:** tick any of **MRP, Retail, Wholesale, Cost**, or **No prices** for a catalogue of photos and descriptions only (keep **Description** switched on). Where sizes differ in price, the lowest is shown; a price left at zero is left out.

- **Download PDF** uses what is ticked at that moment.
- The shared catalogue link (and the website's PDF button) shows only the prices you **saved**. Nobody can ask for other prices by changing the link.
- **Cost** is what you pay. To make a private price list with cost, tick it and press **Download PDF** without saving.
- An enquiry quotes the Retail price, otherwise Wholesale, otherwise MRP, never the cost.

### Enquiries (web app, T4)

Buyers' orders appear in **Enquiries**. Contact them and mark **New → Contacted → Closed**. Under delivery settings choose Inbox, WhatsApp or Both → **Save Enquiry Settings**.

### Stock Value

**Stock Value** shows sales, cost, profit and margin for Today, This Week, This Month, This Year or All Time, plus what your stock cost and what it can sell for. Sales are shown after returns. Profit is only right when products have a cost price.

---

## 17. Backups, restore and updates

### Web app

**Profile & Settings → Backups**. On any plan, the owner can download all business data as **Excel**, **CSV** or **PDF**. T3 and T4 also back up automatically every 2 days and can press **Backup Now**.

### Windows app

- Saves an encrypted backup every 6 hours and when you close it.
- **Profile & Settings → Backups**: **Backup to PC Now (Offline)**, **Save Copy**, **Open folder**, **Restore from .nexusbackup File**.
- Copy a backup to a USB drive regularly. A backup that exists only on the same PC is lost if the PC is lost.

### Move to a new or repaired PC

```text
Old backup file on USB → Super Admin "Allow a new PC" → install → sign in → Restore from backup → choose file
```

If the database is damaged, the app tries to rebuild it from the newest backup.

### Updates (Windows)

**Check for App Updates** in the Backups tab. When an update is ready, press **Restart & Install Now**; the app backs up first. Updates arrive only after the administrator publishes them; until then, run the newer installer on the PC.

---

## 18. A full day in the shop

```text
MORNING
  Open app → Home: check low stock and dues
  New goods arrived? → Suppliers → New Purchase Bill

DURING THE DAY
  Sale          → New Bill → Finalize & Print → Send on WhatsApp
  Customer waits→ Hold, finish later
  Mistake       → All Bills → Edit
  Return        → All Bills → Return / Exchange
  Old due paid  → All Bills → Receive
  Shop expense  → GST & Reports → Expenses → Save Expense

CLOSING
  Count cash → Day-End Cash Reconciliation → Lock Day-End Close
  Windows: close the app (it backs up)

MONTH END
  GST & Reports → Sales Register, Purchase Register, HSN Summary → send to accountant
```

---

## 19. Problems and answers

| Problem | What to check |
|---|---|
| A menu or button is missing | Plan ([section 3](#3-plans-who-gets-which-feature)), then **Staff Access** |
| "Verification Under Review" stays | The Super Admin has not approved yet |
| Windows app is locked | Pay, then **Check again**; offline, use an activation key |
| "Reduce items that are over available stock" | Lower the quantity, add stock, or turn on **Allow Billing at 0 Stock** |
| "UPI and card are more than the bill amount" | Lower those amounts |
| "You have used all … bills for this financial year" (web) | Ask the Super Admin to raise the limit, or upgrade the plan |
| GST bill of ₹50,000+ will not finalize | Add buyer name and billing address, or GSTIN |
| Bill shows IGST but should be CGST + SGST | Check shop state and buyer's place of supply |
| GSTIN not on the bill | Save it in **My Profile, Bank & GST** |
| Cannot edit, cancel or delete a bill | It has a return, it is cancelled, or it is a credit note |
| No **Return / Exchange** button | Only GST bills have it |
| Deleted a bill by mistake | **Trash → Restore** |
| Wrong edit | **History → Revert to Before vN** |
| Profit or stock value shows ₹0 | Add cost prices to products |
| Label shows MRP ₹0 | Add MRP to the product |
| WhatsApp has no PDF (Windows) | Press **Ctrl+V** in the chat |
| Windows: **Publish Online** is greyed out | Check the reason shown, switch on at least one product, and stay within the limit |
| Windows: online catalogue link does not open | Plan, renewal or block status; wait 5 minutes after a change |
