# Nexus ERP — Super Admin Guide (Web app + Windows app)

You manage **every customer from the web** (phone or computer): `https://app.erp-nexus.workers.dev/login?portal=super`.
On a phone, open it once and choose **Add to Home Screen**. The icon opens the Customers screen.

The menu has **Dashboard**, **Customers**, **Enquiries**, **Settings** (your contact and UPI details, block history,
GST codes) and **Infrastructure** (backups and data download).

## 1. Two kinds of customers

| | Web app | Windows app |
|---|---|---|
| Where they work | Any browser or phone | Their shop PC, also offline |
| Where their bills and stock live | Your web database | On their PC |
| Unpaid after the due date | Stays open until you press **Block** | Locks by itself 2 days after the due date |
| Staff logins | Visible and blockable by you | Managed inside the Windows app |

**Customers** is one list for every business and its people. The buttons above it show All, Web app,
Windows app, Needs approval, Due / overdue, Blocked or Archived, and the search finds a business, a person or a
phone number. Switch a customer between web and Windows from their page under **Which app they use**. Switching
does not copy bills or stock between web and PC.

Each row has:

- **T1–T4**: the business plan. You see what is added or removed before it saves.
- **Open the row**: its people, each with an access switch (never above the business plan), **Password**,
  **Block** and delete. Windows app staff are managed on the shop PC.
- **Manage**: the customer's own page.

## 2. How a new Windows app customer starts

1. They install `Nexus ERP Setup <version>.exe` and open it. The landing page appears.
2. They press **Sign Up** and enter business, phone and password (internet needed this once).
3. They see **Verification Under Review**.
4. You open **Customers**, press **Approve** on their row, choose plan, price, renewal date and (optional) a new
   password.
5. Their app opens by itself within a minute. No codes to copy.

### Or you create the account

**Customers → Add customer → Windows app**: business, owner, email, WhatsApp number, plan, price, renewal date
and shop state. A password is made for you. Press **Send on WhatsApp**, and give them the installer file
separately. They open the app and **Sign In** with that email and password (internet needed the first time), then
choose their own password. The same form adds web app customers.

## 3. The control panel (one screen per customer)

Press **Manage** to see status, days left, price, payment and last check-in, with:

- **Access**: Block / Unblock (one button). Archive.
- **Plan**: the T1–T4 switch. **Fine-tune features** for single modules.
- **People & sign-in**: set a password and send it on WhatsApp; block or delete a person.
- **Renewal date & days**: due date, price, +1 month / +6 months / +1 year. For Windows: **Give extra days**.
- **Payments**: record a payment; it moves the due date and can unblock.
- **Which app they use**: Web or Windows, linked PC, **Allow a new PC**.

The other tabs are **Features**, **Role permissions** (web app) and **Usage & limits**. **Add branch or staff**
is at the top of the page.

### When does a change reach the Windows app?

- Immediately when the shop presses **Check again** on the lock or waiting screen.
- Otherwise within 30 minutes while the PC is online, and each time the app starts.
- A PC kept offline follows its last key until the renewal date (plus 2 days) passes.

### When their renewal expires

The Windows app locks 2 days after the due date. Press **Record payment**, extend the date, or **Give extra
days**, then ask them to press **Check again**. With internet, no key is needed.

### Shops sending bills on WhatsApp

On **All Bills**, a bill's print page, and a customer or supplier ledger, press **WhatsApp**. The chat opens on
the saved number with the amounts filled in.

- Web app: the message carries a secure link to the PDF (valid 90 days). **Share the PDF file** attaches the
  document itself on phones that support sharing.
- Windows app: the PDF is saved and the chat opens; drag the file into the chat.
- WhatsApp does not let a free link attach a file or press send for you.

## 4. Shop with no internet

1. Ask for the **PC code** (starts with `NX-`) from their activation screen. On a new PC they reach it with
   **No internet? Use an activation key** on the sign-in or sign-up screen.
2. On the customer's page open **Shop has no internet? Create an activation key**, enter the code and press
   **Send on WhatsApp**. The key already includes plan, renewal date, extra days and block status.
3. They paste it and press **Use activation key**. A new PC then asks them to create the business: tell them to use
   the same email and password you have for them, so the PC connects to their web account the next time the owner
   signs in with internet.

One shop has one PC. For a different PC press **Allow a new PC** first. For a forgotten password:
**Password → Create offline reset code**.

## 5. One-time setup (do this before giving the app to anyone)

1. Create a signing key pair (keep `.license-keys/private.pem` secret and backed up):
   ```powershell
   npm run license:keygen
   ```
2. Store the private key on your Cloudflare Worker: dashboard → **Workers & Pages → app → Settings →
   Variables and Secrets → Add**, type **Secret**, name `NEXUS_LICENSE_PRIVATE_KEY`, value = the contents of
   `.license-keys/private.pem`. Then release the web app (this applies the database changes first):
   ```powershell
   npm run deploy
   ```
3. Build the installer. Set the web address if it is not the default one:
   ```powershell
   $env:NEXUS_CLOUD_URL = "https://your-web-app.example.com"
   ```
   ```powershell
   npm run desktop:build:win
   ```
4. Share `dist-desktop/Nexus ERP Setup <version>.exe`. Windows SmartScreen may ask on first run:
   **More info → Run anyway** (the installer is not code-signed).

Use version 1.8.0 or newer. Older installers miss billing, printing and update fixes, and cannot choose catalogue prices.

> Installers built before version 1.1.0 contained the private key. Do not share them. If one was already
> shared, create a new key pair (`npm run license:admin -- keygen --force`) before steps 2–4.

## 6. Command line fallback (no web access)

```powershell
npm run license:admin -- issue --shop="Royal Footwear" --machine="NX-XXXX-XXXX-XXXX" --due=2027-01-01 --amount=1499
```

Also available: `upgrade`, `grace`, `block`, `reset-pw`.

## 7. Backups and recovery

The Windows app saves encrypted backups every 6 hours and on exit, and rebuilds its database from the newest
backup if it is damaged. On a new PC: press **Allow a new PC**, install, sign in, then use
**Restore from backup** (`/desktop-recovery`) with a backup file from USB or your backup vault.

## 8. Tests

```powershell
npm test
```
