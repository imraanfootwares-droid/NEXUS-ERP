import { LEGAL_EFFECTIVE_DATE, OPERATOR, PRODUCT_NAME, WEB_ADDRESS, type Operator } from "./operator";

export type LegalBlock = string | { list: string[] };

export interface LegalDocument {
  slug: string;
  title: string;
  summary: string;
  sections: Array<{ heading: string; blocks: LegalBlock[] }>;
}

/** Slugs a business owner agrees to when creating or first using an account. */
export const ACCEPTED_SLUGS = ["terms", "privacy", "refunds"] as const;

export function legalDocuments(operator: Operator = OPERATOR): LegalDocument[] {
  const name = operator.fullName || "[Your full legal name]";
  const address = operator.address || "[Your postal address]";
  const email = operator.email || "[Your email]";
  const phone = operator.phone || "[Your phone number]";
  const city = operator.city || "[City]";
  const state = operator.state || "[State]";
  const us = `${name}, an individual operating ${PRODUCT_NAME}, ${address} (“we”, “us”)`;
  const contact = `${name}, ${address}. Email: ${email}. Phone: ${phone}.`;

  return [
    {
      slug: "terms",
      title: "Terms of Service",
      summary: "The agreement between you and us for using Nexus ERP.",
      sections: [
        {
          heading: "1. Who we are and what this is",
          blocks: [
            `${PRODUCT_NAME} is billing, stock and business management software offered by ${us}. We are not a company, bank, accountant, tax consultant or law firm.`,
            `These Terms, together with the Privacy Policy, Refund and Cancellation Policy, Data Processing Terms, Acceptable Use Policy, Windows App Licence and Disclaimer, form one contract between us and the business that uses ${PRODUCT_NAME} (“you”). It is an electronic contract and needs no physical signature.`,
            "You accept it by ticking the acceptance box, or by continuing to use the service after we have made these Terms available to you. If you do not agree, do not use the service.",
          ],
        },
        {
          heading: "2. Who may use it",
          blocks: [
            "You must be at least 18 years old, able to enter a contract under Indian law, and authorised to act for the business you register. The service is for business use, not personal or household use.",
          ],
        },
        {
          heading: "3. Accounts, approval and passwords",
          blocks: [
            "Information you give at sign-up and for verification must be true and kept up to date. We may ask for proof, and may approve or reject any application.",
            "The business owner is responsible for every login created under the business, for what those people do, and for removing access when someone leaves. Keep passwords and activation keys private and tell us at once if you suspect misuse.",
          ],
        },
        {
          heading: "4. Our access to your account",
          blocks: [
            "Our administrator can set or reset passwords, change plans and features, block or unblock people or a whole business, and, for support, view a business account. Making changes inside your account for support is done in a separate mode whose use is recorded. We use this access only to run, support, secure and bill the service, to comply with law, or when you ask.",
          ],
        },
        {
          heading: "5. Plans, fees and renewal",
          blocks: [
            "The plan, its features, the fee, taxes if any, and the renewal date are those agreed with you when your account is approved or renewed. Plans are yearly unless we agree otherwise in writing. Fees are payable in advance.",
            "Nothing renews or charges automatically: we do not store your card or bank details. We may change the fee or features for a later renewal period after telling you before that period starts.",
            "Fees are not refundable, as set out in the Refund and Cancellation Policy.",
          ],
        },
        {
          heading: "6. Late payment, blocking and locking",
          blocks: [
            {
              list: [
                "If a fee is unpaid, we may block the account until it is paid.",
                "The Windows app locks by itself two days after the renewal date unless the renewal is recorded or extra days are given.",
                "We may also block or suspend an account that breaks these Terms or the law, or puts the service or other people at risk.",
                "Blocking or locking does not itself delete your records. While blocked you may ask us for a copy of your data.",
              ],
            },
          ],
        },
        {
          heading: "7. Your data and your responsibilities",
          blocks: [
            "The business records, product details, photos and customer and supplier information you enter belong to you. You give us permission to host, copy, back up and process them only to provide the service.",
            "You alone are responsible for:",
            {
              list: [
                "the accuracy of your bills, prices, stock, HSN/SAC codes, tax rates, GSTIN details, e-way bills, returns and accounts;",
                "checking every invoice and report before you issue, file or rely on it;",
                "following tax, accounting, consumer, labour, packaging and other laws that apply to your business, including how long you must keep records;",
                "having a lawful basis to store and contact your customers, suppliers and staff, and giving them any notice the law requires;",
                "keeping your own copies of your data by downloading it regularly.",
              ],
            },
          ],
        },
        {
          heading: "8. Availability, offline use and backups",
          blocks: [
            "We try to keep the service working but do not promise that it will be uninterrupted or error-free, and we offer no service level guarantee. It depends on your device, internet connection and outside providers, and may be paused for maintenance or limits of those providers.",
            "Offline billing stores entries on your device until they can be sent. Clearing browser data, losing or damaging the device, or removing the app before it has synchronised can lose them.",
            "Automatic backups, where your plan includes them, run at intervals (not continuously), and may fail or be incomplete. They are a convenience, not a guarantee. The Windows app keeps your data and its backups on your own PC; protecting that PC and copying backups elsewhere is your responsibility.",
          ],
        },
        {
          heading: "9. Outside services",
          blocks: [
            "Sharing on WhatsApp opens a service run by Meta. The bill scanner prepares instructions that you take to an AI tool of your choice, run by its own provider. Barcode hardware, printers, payment apps and government portals are also outside our control. Their terms apply, and we are not responsible for what they do.",
            "Results from AI tools can be wrong. You must check every imported quantity, price and tax value before saving it.",
          ],
        },
        {
          heading: "10. Your online shop pages",
          blocks: [
            "If your plan includes a public storefront or catalogue, you are the seller and publisher. You are responsible for the products, photos, prices, descriptions, offers and enquiries, for having the right to use every image and brand name, and for the policies and disclosures your own sales require. We are not a party to sales between you and your customers.",
          ],
        },
        {
          heading: "11. Ownership",
          blocks: [
            `${PRODUCT_NAME}, its software, design and documentation belong to us or our licensors. You receive a limited, non-exclusive, non-transferable right to use it while your account is active. Open-source components remain under their own licences.`,
            "You may not copy, resell, rent, reverse engineer, or remove protections or notices from the service, except where the law allows it despite this contract.",
            "If you send us suggestions, we may use them freely without payment.",
          ],
        },
        {
          heading: "12. No warranties",
          blocks: [
            "To the fullest extent the law allows, the service is provided “as is” and “as available”. We make no promise or warranty, express or implied, including of merchantability, fitness for a particular purpose, accuracy, tax or legal compliance, profit, or that it will meet your requirements. No spoken or written statement creates a warranty unless it is expressly set out in a written agreement signed by us.",
          ],
        },
        {
          heading: "13. Limit of our liability",
          blocks: [
            "To the fullest extent the law allows, we are not liable for any indirect, special, incidental or consequential loss, or for loss of profit, revenue, business, goodwill, stock, or data, or for tax, interest, penalties or the cost of replacement services, however caused and even if we were told it was possible.",
            "Our total liability for all claims connected with the service in any twelve-month period is limited to the fees you actually paid us in the twelve months before the event giving rise to the claim.",
            "Nothing in these Terms excludes liability that cannot lawfully be excluded, including liability for fraud or wilful misconduct, or takes away any right you have under law that cannot be given up.",
          ],
        },
        {
          heading: "14. Indemnity",
          blocks: [
            "You will compensate us for losses, penalties, claims and reasonable legal costs arising from your data or content, your products and sales, your tax filings, your dealings with your customers, suppliers and staff, or your breach of this contract or of the law.",
          ],
        },
        {
          heading: "15. Ending the contract",
          blocks: [
            "You may stop using the service at any time by telling us. We may end the contract for breach, non-payment, unlawful use, or if we stop offering the service. If we stop offering the service for reasons other than your breach, we will give at least 30 days’ notice where reasonably possible, let you export your data, and refund the unused part of any fee paid in advance.",
            "After the contract ends you have 30 days to ask for an export of your data. After that we may delete it, subject to the Privacy Policy and legal record-keeping duties. Sections that by their nature should continue, including fees due, ownership, warranties, liability, indemnity and disputes, continue.",
          ],
        },
        {
          heading: "16. Events outside our control",
          blocks: [
            "We are not liable for delay or failure caused by events beyond reasonable control, including natural disasters, epidemics, war, government action, power or internet failure, cyber attacks despite reasonable safeguards, or failure of a hosting, database, storage or messaging provider.",
          ],
        },
        {
          heading: "17. Disputes and governing law",
          blocks: [
            `Contact us first at ${email}. Both sides will try in good faith to settle a dispute within 30 days.`,
            `A dispute that is not settled will be decided by arbitration under the Arbitration and Conciliation Act, 1996, by a single arbitrator chosen by both sides, or appointed as that Act provides if they cannot agree. The seat of arbitration is ${city}, ${state}, and the language is English.`,
            `Indian law applies. Subject to the arbitration clause, the courts at ${city} have exclusive jurisdiction. This does not remove any right to approach a consumer commission or authority that the law gives you.`,
          ],
        },
        {
          heading: "18. Changes and general points",
          blocks: [
            "We may update these Terms. We will show the new effective date and, for important changes, ask you to accept again or tell you before they apply. Continuing to use the service after that means you accept them.",
            "If part of this contract cannot be enforced, the rest still applies. Not enforcing a right does not give it up. You may not transfer this contract without our written consent; we may transfer it to a business that takes over the service, with notice to you. These documents are the whole agreement about the service, unless we sign a separate written agreement, which prevails where it conflicts.",
            `Contact and legal notices: ${contact}`,
          ],
        },
      ],
    },
    {
      slug: "privacy",
      title: "Privacy Policy",
      summary: "What personal data we handle, why, and your rights.",
      sections: [
        {
          heading: "1. Who this covers",
          blocks: [
            `This policy is from ${us}. It is made under the Information Technology Act, 2000 and its data protection rules, and is written to meet the Digital Personal Data Protection Act, 2023 and the Rules under it as their provisions take effect.`,
            "For account, sign-up, billing and enquiry data we decide why and how it is used. For the records a business keeps in the service about its own customers, suppliers and staff, that business decides, and we process them on its behalf under the Data Processing Terms. If you are a customer of a shop that uses our software, please contact that shop first.",
          ],
        },
        {
          heading: "2. What we collect",
          blocks: [
            {
              list: [
                "Sign-up and verification: name, business name and type, email, phone or WhatsApp number, GSTIN, PAN or registration number if you give it, and business address.",
                "Logins: usernames, passwords (stored only in scrambled one-way form), roles, last sign-in, failed attempts, and password reset requests.",
                "Business records you enter: products, stock, bills, purchases, expenses, payments, customer and supplier names, contact details, addresses, GSTINs, ledgers, staff accounts, and photos you upload.",
                "Your own payments to us: amount, date, method, reference number and notes. We do not collect card numbers, bank passwords or UPI PINs.",
                "Windows app: a code identifying the PC, app version, last check-in, licence status and acceptance of these documents. Bills and stock stay on your PC.",
                "Windows app online catalogue, only if you publish one: the catalogue title, your WhatsApp number and, for each product you choose, its name, model code, category, description (if you show it), the prices you choose to show and one small photo. Anyone with the link can see it. We keep this copy until you remove it, and hide it while your account is blocked, closed, overdue or no longer includes the feature.",
                "Enquiry forms: the contact details and message you send, and a scrambled form of your network address used to stop spam.",
                "Technical and activity data: actions recorded for security and audit, network address and browser details, and logs kept by our hosting providers.",
              ],
            },
          ],
        },
        {
          heading: "3. Why we use it",
          blocks: [
            {
              list: [
                "to create, verify and run your account and provide the features you ask for;",
                "to take payment, renew, block or unblock accounts;",
                "to give support, send service messages and answer enquiries;",
                "to back up data, prevent fraud and misuse, secure the service and investigate problems;",
                "to keep records and meet legal obligations, and to establish or defend legal claims.",
              ],
            },
            "We rely on your consent, which you may withdraw, and on other uses the law permits. Withdrawing consent needed to run the service means we may have to close the account. We do not sell personal data, show advertising, or use your business records to train AI models.",
          ],
        },
        {
          heading: "4. Who receives it",
          blocks: [
            "We share only what is needed, with:",
            {
              list: [
                "Cloudflare, which hosts the web service and stores files and backups;",
                "Neon, which hosts the database;",
                "Google, which supplies the fonts on our home page and therefore receives your network address when you open it;",
                "WhatsApp (Meta), only when you or we choose to send a message through it;",
                "an AI tool you choose, only when you yourself send it a bill or text;",
                "people and advisers helping us run the service, bound to keep it confidential;",
                "courts, police or government bodies when the law requires it;",
                "a person who takes over the service, with notice to you.",
              ],
            },
            "These providers may process data on servers outside India. We transfer data only where Indian law permits.",
          ],
        },
        {
          heading: "5. How long we keep it",
          blocks: [
            {
              list: [
                "Account and business records: while the account is active, then until deleted after closure.",
                "Items moved to the trash bin in the web app: normally removed after 15 days.",
                "Web backups: normally thinned out and removed within about six months; the most recent copies may remain until the account data is deleted.",
                "Archived or removed accounts and people: kept in an inactive state until you ask for deletion or we delete them.",
                "On a verified deletion request we delete or anonymise personal data within 90 days, including from backups as they expire, except what the law requires us to keep or what we need for a legal claim.",
                "Security logs, payment records and proof of your acceptance of our terms: for as long as law or a possible dispute requires.",
              ],
            },
          ],
        },
        {
          heading: "6. Security",
          blocks: [
            "We use measures such as encrypted web connections, one-way password storage, separation of each business’s data, role-based access and audit records. No system is completely secure and we cannot guarantee it. If a personal data breach happens we will inform affected people and the authorities as the law requires.",
          ],
        },
        {
          heading: "7. Your rights",
          blocks: [
            "Subject to law, you may ask to see a summary of your personal data and who it was shared with, correct or complete it, have it erased, withdraw consent, nominate someone to act for you if you die or cannot act, and have a complaint answered.",
            `Write to ${email}. We may need to confirm your identity. We acknowledge complaints within 48 hours and aim to resolve them within 30 days. If you remain unsatisfied you may approach the Data Protection Board of India or another competent authority once the law allows.`,
          ],
        },
        {
          heading: "8. Children",
          blocks: ["The service is for businesses and adults. We do not knowingly collect personal data of anyone under 18."],
        },
        {
          heading: "9. Cookies and device storage",
          blocks: ["See the Cookies and Device Storage notice. We use only what is needed to run the service."],
        },
        {
          heading: "10. Changes and contact",
          blocks: [
            "We will update the effective date when this policy changes and tell you about important changes.",
            `Grievance and privacy contact: ${contact}`,
          ],
        },
      ],
    },
    {
      slug: "refunds",
      title: "Refund and Cancellation Policy",
      summary: "Fees are not refundable, with the few exceptions listed here.",
      sections: [
        {
          heading: "1. Before you pay",
          blocks: [
            "Ask for a demonstration and confirm that the plan, features, limits and your devices suit your business before paying. The plan, fee and renewal date are confirmed with you before or when your account is approved.",
          ],
        },
        {
          heading: "2. No refunds",
          blocks: [
            "Fees paid for a plan, renewal, upgrade or add-on are non-refundable once the service has been activated, renewed or upgraded. This includes where you stop using it, close the account, change your mind, do not use some features, or are blocked or suspended for non-payment or breach.",
          ],
        },
        {
          heading: "3. Exceptions",
          blocks: [
            "We will refund:",
            {
              list: [
                "an amount paid twice or paid in excess by mistake;",
                "a payment for which we reject your application or never activate the service;",
                "the unused part of a fee paid in advance if we stop offering the service for reasons other than your breach;",
                "any amount the law requires us to refund.",
              ],
            },
          ],
        },
        {
          heading: "4. How to ask",
          blocks: [
            `Email ${email} with your business name, payment date, amount and reference. Ask within 30 days of the payment or event. We reply within 7 working days. An approved refund is sent to the original payment method where possible within 14 working days.`,
          ],
        },
        {
          heading: "5. Cancellation",
          blocks: [
            "You can cancel at any time; cancellation stops future renewals and does not refund the current period. Nothing is charged automatically. Download your data before cancelling.",
          ],
        },
      ],
    },
    {
      slug: "data-processing",
      title: "Data Processing Terms",
      summary: "How we handle the personal data your business stores about others.",
      sections: [
        {
          heading: "1. Roles",
          blocks: [
            "For personal data about your customers, suppliers, staff and enquirers that you keep in the service, you decide the purposes and are responsible under data protection law. We process it for you and on your instructions, which are this contract and your use of the features.",
          ],
        },
        {
          heading: "2. Your duties",
          blocks: [
            {
              list: [
                "collect it lawfully, give required notices and obtain consent where needed;",
                "enter only what you need, and do not store sensitive data such as passwords, card details, health information or Aadhaar numbers;",
                "send messages only to people who may lawfully receive them;",
                "answer requests from the people concerned.",
              ],
            },
          ],
        },
        {
          heading: "3. Our duties",
          blocks: [
            {
              list: [
                "use it only to provide, secure and support the service or as the law requires;",
                "keep it confidential and apply reasonable security safeguards;",
                "use the providers named in the Privacy Policy and remain responsible for choosing them with care;",
                "tell you without undue delay after confirming a breach affecting your data, with the information we have;",
                "give reasonable help with requests from the people concerned, through export and correction tools or on request;",
                "delete or return it after the contract ends as described in the Terms and Privacy Policy.",
              ],
            },
          ],
        },
        {
          heading: "4. Liability",
          blocks: ["The limits and indemnity in the Terms of Service apply to these Data Processing Terms."],
        },
      ],
    },
    {
      slug: "acceptable-use",
      title: "Acceptable Use Policy",
      summary: "What the service must not be used for.",
      sections: [
        {
          heading: "You must not",
          blocks: [
            {
              list: [
                "break any law, or create false invoices, fake input tax credit claims, hidden or duplicate accounts, or records meant to evade tax;",
                "sell or advertise illegal, counterfeit, stolen or restricted goods;",
                "upload content that infringes someone’s copyright, trade mark or privacy, or that is obscene, defamatory, hateful or threatening;",
                "send spam or unwanted bulk messages;",
                "upload malware, probe or attack the service, get around limits, licences, blocks or security, or access another business’s data;",
                "share logins or activation keys outside your business, or resell the service without written permission;",
                "overload the service with automated requests, or use it to build a competing product.",
              ],
            },
          ],
        },
        {
          heading: "Reporting and action",
          blocks: [
            `Report misuse or content that infringes your rights to ${email} with the address of the content and why it is a problem. We may remove content, limit features, block or end an account, and report unlawful activity to the authorities.`,
          ],
        },
      ],
    },
    {
      slug: "windows-licence",
      title: "Windows App Licence",
      summary: "Terms for installing Nexus ERP on a shop PC.",
      sections: [
        {
          heading: "1. Licence",
          blocks: [
            `${name} grants you a limited, non-exclusive, non-transferable licence to install and use the ${PRODUCT_NAME} Windows app on one PC per account, for your own business, while your plan is active. The app is licensed, not sold. The Terms of Service also apply.`,
          ],
        },
        {
          heading: "2. Activation, checks and locking",
          blocks: [
            "The app needs approval or an activation key. When online it contacts our server to receive your plan, renewal date, block status and passwords set by the administrator, and sends the PC code, app version and licence information. It locks two days after an unpaid renewal date, or when blocked. Moving to another PC needs our approval.",
          ],
        },
        {
          heading: "3. Your data and your PC",
          blocks: [
            "Your business data is stored on your PC. If you publish an online catalogue, the details you choose are copied to our website and shown to the public. You are responsible for the PC, its security, antivirus protection, power supply and for copying backups to a separate device. Uninstalling the app, disk failure, theft, malware or changing the system clock or files can cause loss or lock the app.",
          ],
        },
        {
          heading: "4. Restrictions and no warranty",
          blocks: [
            "Do not copy, redistribute, modify, reverse engineer or bypass activation, except where the law allows. The app is provided “as is”. The warranty disclaimer and limit of liability in the Terms of Service apply. The licence ends if the contract ends or you break it.",
            "Open-source components in the app are covered by their own licences.",
          ],
        },
      ],
    },
    {
      slug: "disclaimer",
      title: "Disclaimer",
      summary: "Tax, accounting, AI and sample information.",
      sections: [
        {
          heading: "Not professional advice",
          blocks: [
            "The service helps you record and calculate. It does not give tax, accounting or legal advice. GST rates, HSN/SAC codes, thresholds, invoice rules and return formats change and may be outdated or wrong for your goods. Confirm them with a chartered accountant or tax professional and the official government sources before issuing or filing anything.",
          ],
        },
        {
          heading: "Calculations and imports",
          blocks: [
            "Reports, profit figures, stock values and exports depend on what you enter and may contain errors. AI tools can misread bills. Review the results.",
          ],
        },
        {
          heading: "Website information",
          blocks: [
            "Screens, amounts, business names and figures shown in product previews on our website are illustrations, not results you should expect. Features depend on your plan and may change. Customer comments describe those customers’ own experience and are not a promise of yours.",
            "Third-party names and marks, such as WhatsApp, ChatGPT, Gemini, DeepSeek, Windows, Cloudflare and GST portals, belong to their owners. We are not affiliated with or endorsed by them or any government body.",
          ],
        },
      ],
    },
    {
      slug: "cookies",
      title: "Cookies and Device Storage",
      summary: "The few things saved in your browser or on your PC.",
      sections: [
        {
          heading: "What is saved",
          blocks: [
            {
              list: [
                "Sign-in cookies that keep you logged in, separately for businesses and administrators, and a short support-session cookie for administrators.",
                "Browser storage used so billing can continue offline: product and bill data waiting to be sent, and your account’s block status.",
                "Saved copies of pages and files so the app opens quickly and offline.",
                "In the Windows app: your local database, licence file, connection file and backups.",
              ],
            },
            "These are needed for the service to work. We do not use advertising or visitor-tracking cookies. If that changes we will ask for consent first.",
            "You can clear them in your browser. Doing so signs you out and can delete bills that have not yet been sent.",
          ],
        },
      ],
    },
    {
      slug: "grievance",
      title: "Contact and Complaints",
      summary: "How to reach us about a problem, privacy request or legal notice.",
      sections: [
        {
          heading: "Grievance officer",
          blocks: [
            `${contact}`,
            "Send your name, business name, contact details, what happened and what you want done. For infringement complaints include the page address and proof of your right.",
            "We acknowledge complaints within 48 hours and aim to resolve them within 30 days.",
            `Service: ${PRODUCT_NAME}, ${WEB_ADDRESS}. Effective date of these documents: ${LEGAL_EFFECTIVE_DATE}.`,
          ],
        },
      ],
    },
  ];
}
