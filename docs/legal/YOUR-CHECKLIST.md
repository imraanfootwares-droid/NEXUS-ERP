# Your legal checklist

The app now has terms and policies, but documents alone cannot stop a claim. These are the things only you can
do. This is not legal advice; ask a lawyer and a chartered accountant to confirm.

## Before publishing the documents

- [x] Fill in `src/lib/legal/operator.ts`: full legal name, address, email, phone, city, state.
- [ ] Add your PIN code to the address.
- [ ] Have a lawyer read `docs/legal/Nexus-ERP-legal-documents.md`, especially liability, no refunds,
      blocking for non-payment and arbitration.
- [ ] Deploy (`npm run deploy`), then share only `Nexus ERP Setup 1.5.0.exe` or newer, which shows the terms
      during installation. Rebuild it if you change your details.

## Your biggest risk: you are not a company

As an individual, a claim can reach your **personal** money and property, whatever the terms say.

- [ ] Ask about a One Person Company, LLP or private limited company, then put its name in the documents.
- [ ] Ask about professional indemnity and cyber insurance.
- [ ] Ask your accountant whether you must register for GST (services have a turnover threshold) and how to
      invoice your fees.

## Promises the documents make that you must keep

- [ ] Reply to complaints within **48 hours** and resolve them within **30 days**.
- [ ] Delete a customer's data within **90 days** of a verified request. The console only archives customers, so
      a permanent deletion currently needs a manual database step.
- [ ] Give a data export on request, including to a blocked customer.
- [ ] Give **30 days' notice** and refund unused fees if you stop the service.
- [ ] Open a customer's account only for support, billing, security or legal reasons.
- [ ] Refund double payments, rejected applications and anything the law requires.

## If something goes wrong

- [ ] Cyber incidents (a hack, leaked data, leaked keys) must be reported to **CERT-In within 6 hours**
      (incident@cert-in.org.in). Tell affected customers too.
- [ ] Personal data duties under the DPDP Act and Rules apply in full from **13 May 2027**. Book a review before
      then.

## Marketing

- [ ] Keep **written permission** from every person quoted on the home page, and remove a quote if asked. If
      anyone quoted is you, family, a partner, or got a discount or payment, say so next to the quote.
- [ ] Only claim what the app does today. Re-check the home page whenever a feature changes.
- [ ] Search "Nexus ERP" on the IP India trade mark register. The name is common; someone else may own it.

## Housekeeping

- [ ] Never share the old `Nexus ERP Setup 1.0.0.exe`: it contains a private signing key. Delete it.
- [ ] Change the signing key that was visible in a chat screenshot, when you can.
- [ ] Keep invoices, payment records and written agreements for each customer.
