export interface PageGuide {
  title: string;
  whatItIs: string;
  steps: string[];
  tip: string;
}

/**
 * Plain-English, zero-jargon help guides shown when a user clicks "How it works"
 * at the top of any dashboard page. Written so any shop owner or counter staff
 * can understand and use every screen on their own. Button names here must match
 * the screens, so update them together.
 */
export const PAGE_GUIDES: Array<{ match: (pathname: string) => boolean; guide: PageGuide }> = [
  {
    match: (p) => p === "/dashboard",
    guide: {
      title: "Home",
      whatItIs: "Your shop's daily summary in one place — today's sales, pending dues, and items running low.",
      steps: [
        "Check Today's Sales, Month Revenue, Receivables (money customers owe you) and Inventory On Hand at the top.",
        "Tap New Bill at the top right whenever a customer is ready to pay.",
        "Look at Stock Status & Reorder Alerts so you know what to reorder before it finishes.",
        "If you have more than one shop, use the branch list at the top to view one shop or All branches.",
      ],
      tip: "Tap any menu item on the left (or the top-left menu button on mobile) to jump straight to that screen.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/billing/new"),
    guide: {
      title: "Make a New Bill",
      whatItIs: "Create a Normal Bill or GST Bill in seconds, take Cash/UPI/Card payment, and print or download PDF.",
      steps: [
        "At the top right of the bill, choose Normal Bill (simple bill) or GST Bill (with tax details).",
        "Tap products on the left (or scan a barcode) to add them. Use + and − to change quantity.",
        "Type the buyer's name and phone, or press Change to pick a saved customer. Leave it as Walk-In for cash buyers.",
        "Tap Cash, UPI or Card to take the full amount, or type the amounts. Any unpaid amount stays as the customer's due.",
        "Press Preview to check the bill, then Finalize & Print. To finish it later, press Hold.",
      ],
      tip: "Web app: if the internet drops, keep this screen open and bill as usual — bills are saved on this device and upload when internet returns. The Windows app works without internet.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/billing"),
    guide: {
      title: "All Bills",
      whatItIs: "Find your shop's bills — reprint them, collect dues, fix mistakes, take returns, or view change history.",
      steps: [
        "Type a bill number, customer name or phone and press Search all bills to find an old bill.",
        "Press Preview or Print to see a bill again, or Send to share it on WhatsApp.",
        "Customer paying a due? Press Receive on that bill.",
        "Made a mistake? Press Edit, correct it and press Save Bill Changes — stock and dues update automatically.",
        "Press History to see every change, and Revert to bring back an earlier version.",
        "Customer returned a GST bill item? Press Return / Exchange to put the stock back and issue a credit note.",
      ],
      tip: "Buttons appear only if your plan and permission allow them. Edit and History for finished bills need Tier 3 or higher.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/stock/import"),
    guide: {
      title: "Upload Products from Excel",
      whatItIs: "Add hundreds of products and opening stock at once using an Excel file.",
      steps: [
        "Choose the shop for the opening stock, then press Download .xlsx Template.",
        "Fill in your product names, codes, prices, sizes, and stock quantities in Excel.",
        "Upload the filled Excel or CSV file here, check the preview rows and fix any errors it lists.",
        "Press Commit All Rows to add all products to your shop in one go.",
      ],
      tip: "Only adding 1 or 2 new products? Use Stock & Products → Add Product — it's even faster.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/stock"),
    guide: {
      title: "Stock & Products",
      whatItIs: "See all items in your shop, check remaining stock per size/colour, add products, and print barcodes.",
      steps: [
        "Press Add Product, enter the name and model code, and pick a Category (like Men's, Women's, Children's, or Baby Footwear) — the sizes and details for that category appear automatically.",
        "Pick the sizes & colours you have, enter how many pairs or cartons you have, and press Save Product.",
        "Press Open sizes & add/deduct stock on a product to see each size/colour and correct its stock.",
        "Use Low Stock to see items running low, or Barcodes to print sticker labels for shoe boxes.",
      ],
      tip: "Want to change a category's sizes or add a new category? Click Manage next to Category, or open Profile & Settings → Product Options.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/operations"),
    guide: {
      title: "Send Stock Between Shops",
      whatItIs: "Move your own goods from your Factory or Godown to your Retail Shop (or between branches).",
      steps: [
        "Pick the From Branch (sending goods) and To Branch (receiving goods).",
        "Choose the product, sizes and quantities, then press Add Selected.",
        "Optional: add the transport name, LR number and vehicle number, then press Send Stock & Print Slip.",
        "When the goods arrive, the receiving shop presses Receive in Transfer History and confirms the quantities to add them to its stock.",
      ],
      tip: "Print the delivery slip and give it to your transport driver to carry with the goods.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/customers/ledger"),
    guide: {
      title: "Account Statement (Ledger)",
      whatItIs: "Full history of bills, purchases, payments, and the exact remaining balance for this person.",
      steps: [
        "Check Total Debit, Total Credit and Closing Balance at the top.",
        "For a customer: press Add / Deduct ₹ and choose Customer Paid Me when they pay against their due.",
        "For a supplier: press New Purchase Bill (Adds Stock) when new stock arrives (use 'Scan Physical Bill with your AI tool' to copy a prompt for ChatGPT/Gemini/AI Studio/DeepSeek, attach the optimized bill photo, and review before saving), or Pay / Adjust ₹ when you pay them.",
        "Press Download to save the statement and share it for matching accounts.",
      ],
      tip: "Need to fix an old bill? Use Edit Bill or the history (clock) icon on its row, if your plan and permission allow it.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/suppliers"),
    guide: {
      title: "Suppliers",
      whatItIs: "Keep track of every company and factory you buy goods from, enter purchase bills, and record payments.",
      steps: [
        "Press Add Supplier to save a vendor's name, phone, GSTIN, and the items they supply.",
        "Press Open on any supplier to view their full Statement (Ledger), add a purchase bill, or record a payment.",
        "Entering a purchase bill updates both your stock and your supplier balance automatically.",
      ],
      tip: "Suppliers are right inside Daily Work so you can record incoming purchases anytime.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/customers"),
    guide: {
      title: "Customers",
      whatItIs: "Keep track of everyone who buys from you (retail & wholesale customers) and their pending dues (udhaar).",
      steps: [
        "Press Add Customer / Dealer to save a buyer's name, phone and GSTIN. Wholesale dealers can also have a discount and credit limit.",
        "Check Receivable Due at the top to see the total money pending from customers.",
        "Press Open next to a customer to see their full Statement (Ledger), record payments, or download it.",
      ],
      tip: "Looking for Suppliers? Open Daily Work → Suppliers in the left menu.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/enquiries"),
    guide: {
      title: "Customer Enquiries",
      whatItIs: "See all orders and product enquiries sent by buyers from your online website or PDF catalogue.",
      steps: [
        "Read each new enquiry to see the buyer's name, contact, the items they want and their message.",
        "Tap the phone number to call, or WA to reply on WhatsApp and confirm availability and price.",
        "Update the status (New → Contacted → Closed) so your whole team knows it is handled.",
      ],
      tip: "Set your WhatsApp number on this page so buyer enquiries can reach your phone as well.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/storefront"),
    guide: {
      title: "Website",
      whatItIs: "Turn on your own online product website where buyers can browse and send orders.",
      steps: [
        "Press Website Settings, enter your shop's WhatsApp number, choose how prices show, and press Save Settings.",
        "Turn on Show on Website for each product you want listed, and upload clear photos.",
        "Press Copy Website Link and share it on WhatsApp, or Open Live Website to check how buyers see it.",
        "Windows app (Online Catalogue): switch on Show Online for your products, enter the WhatsApp number, pick the prices to show (or No prices), press Publish Online, then Copy Link. Publish again after any change.",
      ],
      tip: "Don't want prices to be public? In Website Settings, set Show Prices on Website to Hide Prices (Enquiry Only).",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/catalogue"),
    guide: {
      title: "PDF Catalogue",
      whatItIs: "Make a photo price list of your products as a PDF, to share on WhatsApp or print.",
      steps: [
        "Check the title and your WhatsApp number, tick the prices to show (MRP, Retail, Wholesale, Cost, or No prices for photos and descriptions only), then press Save.",
        "Add a photo to each product in the list.",
        "Press Download PDF. In the web app you can also press Copy Catalogue Link and send it to buyers.",
      ],
      tip: "Everyone who gets the catalogue sees the prices you tick. Tick Cost only for a list you mean to share it in.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/valuation"),
    guide: {
      title: "Stock Value & Profit",
      whatItIs: "See how much money is currently invested in your shop stock and how much profit your sales earned.",
      steps: [
        "Check Total Stock Cost to see how much money is currently sitting on your shelves.",
        "Compare Retail Sale Value and Wholesale Sale Value to see how much your current stock can sell for.",
        "Switch between Today, This Week, This Month, This Year and All Time to track your real sales profit.",
      ],
      tip: "This page is for owners and branch admins; counter staff don't have it in their menu. Add a cost price to every product so profit is correct.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/organisation"),
    guide: {
      title: "Shops & Team",
      whatItIs: "Manage all your shops/branches, staff logins, visual org map, and staff permissions from one place.",
      steps: [
        "Visual Map: See all your shops and which staff work in each shop, or click any card to inspect.",
        "Shops tab: See how many shops you have and how many more you can add, with branch type, state, and GSTIN.",
        "Staff tab: Create Branch Admin or Counter Staff logins, assign them to shops, reset passwords, or deactivate accounts.",
        "Staff Access tab: Allow or block exactly what Branch Admins and Counter Staff can do.",
      ],
      tip: "Press Add Branch / Shop or Add Staff at the top — your Visual Map updates immediately.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/reports"),
    guide: {
      title: "GST & Reports",
      whatItIs: "Download GST sheets for your accountant (CA), track shop expenses, and close daily cash.",
      steps: [
        "On GST & Accounting Exports, pick the From date, To date and Format.",
        "Press Sales Register (GSTR-1), Purchase Register or HSN Summary Report to download it.",
        "Record daily shop expenses (rent, tea, electricity, transport) in the Expenses tab and press Save Expense.",
        "At closing time, open Day-End Cash Reconciliation, type the cash you counted and press Lock Day-End Close.",
      ],
      tip: "The Sales Register lists Normal Bills as well as GST bills, so ask your CA to check it before filing.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/bill-designer"),
    guide: {
      title: "Bill Designs",
      whatItIs: "Pick how your printed bills look — choose from 5 clean Normal Bill styles and 5 GST Bill styles.",
      steps: [
        "Switch between the GST Bills and Normal Bills tabs at the top.",
        "Pick one of the 5 layouts and choose your printer paper size (A4, A5, or thermal roll).",
        "Turn switches on or off to show the logo, bank details, UPI ID and more, and watch the live preview.",
        "Press Save as Default GST Bill (or Normal Bill) — new bills and PDFs will use that style.",
      ],
      tip: "Your shop name, address, GST number, and bank account come automatically from Profile & Settings.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/trash"),
    guide: {
      title: "Trash",
      whatItIs: "Recover bills, supplier purchase bills, or expenses you deleted by mistake.",
      steps: [
        "Whenever you delete a bill, purchase bill, or expense, it moves here.",
        "Use the filter tabs (All, Sales Bills, Purchase Bills, Expenses) to find what you deleted.",
        "Press Restore to bring it back — stock and customer/supplier balances update automatically.",
        "The web app clears items after 15 days. The Windows app keeps them until you empty Trash.",
      ],
      tip: "To remove something for good, press Delete Forever on that item, or Empty Trash.",
    },
  },
  {
    match: (p) => p.startsWith("/dashboard/settings"),
    guide: {
      title: "Profile & Settings",
      whatItIs: "One-time setup for your shop details, GST rules, product categories & visual builder, offline counters, and backups.",
      steps: [
        "My Profile, Bank & GST: Enter your shop address, GST number and bank account, then set your GST rules. Save each section.",
        "Shop Look: Upload your shop logo and choose your brand colour.",
        "Product Options: Switch between Normal Builder and Visual Builder (connected block canvas) to pick a Business Preset or create Categories with their own Sizes, Colours, and Attached Fields.",
        "Offline Counters: See your offline billing devices. Backups: Download a full copy of your shop data.",
      ],
      tip: "Looking for Shops, Staff, or Staff Permissions? They are together under Business → Shops & Team.",
    },
  },
];

export function getPageGuide(pathname: string): PageGuide {
  const found = PAGE_GUIDES.find((entry) => entry.match(pathname));
  return (
    found?.guide ?? {
      title: "How This Page Works",
      whatItIs: "Manage your shop's billing, stock, customers, and reports from one simple place.",
      steps: [
        "Use the left menu to switch between Billing, Stock, Customers, and Settings.",
        "Press New Bill at the top right anytime to make a quick bill.",
      ],
      tip: "Press How it works at the top of any screen whenever you need a quick step-by-step guide.",
    }
  );
}
