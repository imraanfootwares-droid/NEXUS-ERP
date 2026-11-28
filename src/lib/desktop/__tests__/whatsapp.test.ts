import fs from "fs";
import { createRequire } from "module";
import os from "os";
import path from "path";
import { describe, expect, it } from "vitest";

const { sendBill } = createRequire(import.meta.url)("../../../../desktop/whatsapp.cjs");
const pdf = new TextEncoder().encode("%PDF-1.7 test bill");

function run(input: Record<string, unknown>, options: { hasApp?: boolean; copied?: boolean } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-wa-"));
  const opened: string[] = [];
  const shown: string[] = [];
  const result = sendBill(input, {
    folder,
    hasApp: options.hasApp ?? true,
    openExternal: async (url: string) => void opened.push(url),
    showFile: (file: string) => shown.push(file),
    copy: async () => options.copied ?? true,
  });
  return { folder, opened, shown, result };
}

describe("one-click bill sending in the Windows app", () => {
  const bill = { phone: "919876543210", message: "Hello & thank you\nTotal: ₹500", filename: "MAIN/26-27/0001.pdf", data: pdf };

  it("saves the PDF on this PC and opens the customer's chat in WhatsApp", async () => {
    const { folder, opened, shown, result } = run(bill);
    await expect(result).resolves.toEqual({ ok: true, copied: true });
    expect(fs.readdirSync(folder)).toEqual(["MAIN-26-27-0001.pdf"]);
    expect(opened).toEqual([`whatsapp://send?phone=919876543210&text=${encodeURIComponent(bill.message)}`]);
    expect(shown).toEqual([]);
  });

  it("uses WhatsApp in the browser when the app is not installed, and shows the file if it was not copied", async () => {
    const { opened, shown, result } = run(bill, { hasApp: false, copied: false });
    await expect(result).resolves.toEqual({ ok: true, copied: false });
    expect(opened[0]).toMatch(/^https:\/\/wa\.me\/919876543210\?text=/);
    expect(shown).toHaveLength(1);
  });

  it("refuses anything that is not a bill going to a phone number", async () => {
    for (const bad of [{ ...bill, phone: "12345" }, { ...bill, phone: "919876543210&x=1" }, { ...bill, data: new TextEncoder().encode("MZ program") }]) {
      const { folder, opened, result } = run(bad);
      await expect(result).rejects.toThrow(/Invalid/);
      expect(opened).toEqual([]);
      expect(fs.readdirSync(folder)).toEqual([]);
    }
  });

  it("never writes outside its folder", async () => {
    const { folder, result } = run({ ...bill, filename: "..\..\evil.exe" });
    await result;
    expect(fs.readdirSync(folder)).toEqual(["-evil-exe.pdf"]);
  });
});
