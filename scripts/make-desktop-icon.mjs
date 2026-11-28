// Builds the Windows app icon (desktop/icon.ico + desktop/icon.png) from public/icon.svg.
// Run again only when the logo changes: node scripts/make-desktop-icon.mjs
import fs from "fs";
import path from "path";
import sharp from "sharp";

const root = path.resolve(import.meta.dirname, "..");
const svg = fs.readFileSync(path.join(root, "public", "icon.svg"));
const sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];

const render = (size) => sharp(svg, { density: (72 * size) / 64 }).resize(size, size).png().toBuffer();

const images = await Promise.all(sizes.map(render));

// ICO container: 6-byte header, one 16-byte entry per image, then the PNG data.
const header = Buffer.alloc(6);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
const entries = Buffer.alloc(16 * images.length);
let offset = header.length + entries.length;
images.forEach((png, i) => {
  const at = i * 16;
  const size = sizes[i];
  entries.writeUInt8(size === 256 ? 0 : size, at);
  entries.writeUInt8(size === 256 ? 0 : size, at + 1);
  entries.writeUInt16LE(1, at + 4);
  entries.writeUInt16LE(32, at + 6);
  entries.writeUInt32LE(png.length, at + 8);
  entries.writeUInt32LE(offset, at + 12);
  offset += png.length;
});

fs.writeFileSync(path.join(root, "desktop", "icon.ico"), Buffer.concat([header, entries, ...images]));
fs.writeFileSync(path.join(root, "desktop", "icon.png"), await render(512));
console.log(`Wrote desktop/icon.ico (${sizes.join(", ")} px) and desktop/icon.png`);
