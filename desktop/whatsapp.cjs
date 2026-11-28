// One-click "send this bill": saves the PDF on this PC, puts it on the clipboard and
// opens the customer's chat. WhatsApp itself does not let another program attach a
// file or press Send, so those two keys (Ctrl+V, Enter) stay with the shop.
const fs = require("fs");
const path = require("path");
const { execFile } = require("child_process");

const MAX_BYTES = 25 * 1024 * 1024;
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** Rejects anything that is not a bill PDF going to a phone number. */
function checkRequest(input) {
  const phone = String((input && input.phone) || "");
  const message = String((input && input.message) || "").slice(0, 4000);
  const data = Buffer.from((input && input.data) || []);
  if (!/^\d{11,15}$/.test(phone)) throw new Error("Invalid WhatsApp number.");
  if (data.length > MAX_BYTES || data.subarray(0, 4).toString() !== "%PDF") throw new Error("Invalid bill file.");
  const name = String(input.filename || "bill").replace(/\.pdf$/i, "").replace(/[^a-zA-Z0-9_-]+/g, "-").slice(0, 80) || "bill";
  return { phone, message, data, filename: `${name}.pdf` };
}

function saveBill(folder, filename, data) {
  fs.mkdirSync(folder, { recursive: true });
  for (const old of fs.readdirSync(folder)) {
    const full = path.join(folder, old);
    try {
      if (Date.now() - fs.statSync(full).mtimeMs > KEEP_MS) fs.rmSync(full, { force: true });
    } catch {
      // in use: removed another day
    }
  }
  const file = path.join(folder, filename);
  fs.writeFileSync(file, data);
  return file;
}

/** Copies the file itself, so Ctrl+V in a chat attaches it. */
function copyFileToClipboard(file) {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-STA", "-Command", "Set-Clipboard -LiteralPath $env:NEXUS_BILL_FILE"],
      { env: { ...process.env, NEXUS_BILL_FILE: file }, windowsHide: true, timeout: 15000 },
      (error) => resolve(!error)
    );
  });
}

/** WhatsApp for Windows when installed, otherwise WhatsApp in the browser. */
function chatUrl(phone, message, hasApp) {
  const text = encodeURIComponent(message);
  return hasApp ? `whatsapp://send?phone=${phone}&text=${text}` : `https://wa.me/${phone}?text=${text}`;
}

async function sendBill(input, { folder, hasApp, openExternal, showFile, copy = copyFileToClipboard }) {
  const request = checkRequest(input);
  const file = saveBill(folder, request.filename, request.data);
  const copied = await copy(file);
  await openExternal(chatUrl(request.phone, request.message, hasApp));
  if (!copied) showFile(file);
  return { ok: true, copied };
}

module.exports = { sendBill, checkRequest, chatUrl, copyFileToClipboard };
