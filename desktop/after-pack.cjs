// electron-builder hook: stamps the Nexus ERP icon and name into "Nexus ERP.exe".
// Uses the resource functions built into Windows, so nothing extra is downloaded.
const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const pad4 = (n) => (n + 3) & ~3;

/** One node of a Windows VS_VERSIONINFO tree. */
function versionBlock(key, { value = Buffer.alloc(0), text = false, children = [] } = {}) {
  const keyBytes = Buffer.from(`${key}\0`, "utf16le");
  const valueStart = pad4(6 + keyBytes.length);
  let length = valueStart + value.length;
  const placed = children.map((child) => {
    const at = pad4(length);
    length = at + child.length;
    return [at, child];
  });
  const out = Buffer.alloc(length);
  out.writeUInt16LE(length, 0);
  out.writeUInt16LE(text ? value.length / 2 : value.length, 2);
  out.writeUInt16LE(text || (children.length > 0 && value.length === 0) ? 1 : 0, 4);
  keyBytes.copy(out, 6);
  value.copy(out, valueStart);
  for (const [at, child] of placed) child.copy(out, at);
  return out;
}

function buildVersionInfo({ version, productName }) {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map((n) => parseInt(n, 10) || 0);
  const fixed = Buffer.alloc(52);
  const dwords = [
    0xfeef04bd, 0x00010000,
    (major << 16) | minor, patch << 16,
    (major << 16) | minor, patch << 16,
    0x3f, 0, 0x00040004, 1, 0, 0, 0,
  ];
  dwords.forEach((d, i) => fixed.writeUInt32LE(d >>> 0, i * 4));

  const strings = {
    CompanyName: productName,
    FileDescription: productName,
    FileVersion: version,
    InternalName: productName,
    OriginalFilename: `${productName}.exe`,
    ProductName: productName,
    ProductVersion: version,
  };
  const table = versionBlock("040904B0", {
    children: Object.entries(strings).map(([k, v]) =>
      versionBlock(k, { value: Buffer.from(`${v}\0`, "utf16le"), text: true })
    ),
  });
  const translation = Buffer.alloc(4);
  translation.writeUInt16LE(0x0409, 0);
  translation.writeUInt16LE(0x04b0, 2);

  return versionBlock("VS_VERSION_INFO", {
    value: fixed,
    children: [
      versionBlock("StringFileInfo", { children: [table] }),
      versionBlock("VarFileInfo", { children: [versionBlock("Translation", { value: translation })] }),
    ],
  });
}

function stampExecutable(exePath, { iconPath, version, productName }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "nexus-icon-"));
  const versionFile = path.join(tmp, "version.bin");
  fs.writeFileSync(versionFile, buildVersionInfo({ version, productName }));
  try {
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass",
        "-File", path.join(__dirname, "set-exe-resources.ps1"),
        "-Exe", exePath, "-Icon", iconPath, "-VersionFile", versionFile,
      ],
      { stdio: "inherit" }
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== "win32") return;
  const { productFilename, version } = context.packager.appInfo;
  stampExecutable(path.join(context.appOutDir, `${productFilename}.exe`), {
    iconPath: path.join(__dirname, "icon.ico"),
    version,
    productName: productFilename,
  });
};

exports.stampExecutable = stampExecutable;
exports.buildVersionInfo = buildVersionInfo;
