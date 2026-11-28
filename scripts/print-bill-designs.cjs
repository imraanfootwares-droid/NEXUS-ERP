/**
 * Prints the HTML bills from render-bill-designs.tsx to PDF with the same engine and
 * default settings as the Windows app (no "background graphics"), and reports pages
 * and anything wider than the paper.
 *
 *   desktop/node_modules/.bin/electron scripts/print-bill-designs.cjs <folder>
 */
const { app, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");

const folder = path.resolve(process.argv[process.argv.length - 1]);
const MM = 1 / 25.4;
// Printable CSS width of each paper in pixels (96 per inch) after the page margins.
const PAPER = {
  a4: { size: "A4", width: (210 - 16) * MM * 96 },
  a5: { size: "A5", width: (148 - 12) * MM * 96 },
  thermal_80mm: { size: { width: 80 * MM, height: 297 * MM }, width: 80 * MM * 96 },
  thermal_58mm: { size: { width: 58 * MM, height: 297 * MM }, width: 58 * MM * 96 },
};

app.whenReady().then(main).catch((error) => {
  console.error(error);
  app.exit(1);
});

async function main() {
  const win = new BrowserWindow({ show: false, width: 900, height: 1200, webPreferences: { offscreen: true } });
  const files = fs.readdirSync(folder).filter((f) => f.endsWith(".html")).sort();
  const report = [];
  for (const file of files) {
    const key = file.startsWith("thermal_80mm") ? "thermal_80mm" : file.startsWith("thermal_58mm") ? "thermal_58mm" : file.startsWith("a5") ? "a5" : "a4";
    const paper = PAPER[key];
    await win.loadFile(path.join(folder, file));
    // Lay out at the paper's width in print mode, then look for anything cut off.
    win.webContents.debugger.isAttached() || win.webContents.debugger.attach("1.3");
    const send = (method, params) => win.webContents.debugger.sendCommand(method, params);
    await send("Emulation.setDeviceMetricsOverride", { width: Math.floor(paper.width), height: 1100, deviceScaleFactor: 1, mobile: false });
    await send("Emulation.setEmulatedMedia", { media: "print" });
    const overflow = await win.webContents.executeJavaScript(`(() => {
      const doc = document.querySelector('.print-doc');
      const limit = doc.getBoundingClientRect().right + 0.5;
      const wide = [...doc.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > limit);
      return { docWidth: Math.round(doc.getBoundingClientRect().width), page: innerWidth, past: Math.round(Math.max(0, doc.getBoundingClientRect().right - innerWidth)), wide: wide.length, sample: wide.slice(0, 2).map((e) => e.textContent.trim().slice(0, 40)) };
    })()`);
    await send("Emulation.setEmulatedMedia", { media: "" });
    await send("Emulation.clearDeviceMetricsOverride", {});
    const pdf = await win.webContents.printToPDF({ preferCSSPageSize: true, printBackground: false, pageSize: paper.size });
    fs.writeFileSync(path.join(folder, file.replace(/\.html$/, ".pdf")), pdf);
    const pages = (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || []).length;
    report.push({ file: file.replace(/\.html$/, ""), pages, ...overflow });
  }
  fs.writeFileSync(path.join(folder, "report.json"), JSON.stringify(report, null, 1));
  for (const r of report) console.log(`${r.file.padEnd(36)} pages=${r.pages} doc=${r.docWidth}/${r.page}${r.past || r.wide ? ` CUT past=${r.past} wide=${r.wide} ${JSON.stringify(r.sample)}` : ""}`);
  app.quit();
}
