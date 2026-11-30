import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/** A picture placed in one cell of a sheet. Row and column count from 0, row 0 being the header. */
export interface SheetPicture {
  row: number;
  col: number;
  /** A JPEG or PNG as a data URL, as the PDF exports already load them. */
  dataUrl: string;
}

const EMU_PER_PIXEL = 9525;
const DRAWING_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing";
const IMAGE_TYPE = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/image";

function decode(dataUrl: string): { bytes: Uint8Array; ext: "jpg" | "png" } | null {
  const match = /^data:image\/(jpeg|png);base64,(.+)$/.exec(dataUrl);
  if (!match) return null;
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { bytes, ext: match[1] === "png" ? "png" : "jpg" };
}

/**
 * Puts pictures into a sheet of a workbook made by SheetJS, which cannot do it itself.
 * Each picture fills its cell, inside a small margin, so give those rows a height and the
 * column a width first (`!rows`, `!cols`). Pictures that cannot be read are left out.
 */
export function addPicturesToSheet(
  workbook: Uint8Array,
  sheetNumber: number,
  pictures: SheetPicture[],
  size: { width: number; height: number }
): Uint8Array {
  const usable = pictures.flatMap((p) => {
    const image = decode(p.dataUrl);
    return image ? [{ ...p, ...image }] : [];
  });
  if (usable.length === 0) return workbook;

  const files: Record<string, Uint8Array> = unzipSync(workbook);
  const sheetPath = `xl/worksheets/sheet${sheetNumber}.xml`;
  const sheetRelsPath = `xl/worksheets/_rels/sheet${sheetNumber}.xml.rels`;
  if (!files[sheetPath]) return workbook;

  let drawingNumber = 1;
  while (files[`xl/drawings/drawing${drawingNumber}.xml`]) drawingNumber++;
  const drawingPath = `xl/drawings/drawing${drawingNumber}.xml`;
  let mediaNumber = 1;
  while (Object.keys(files).some((f) => f.startsWith(`xl/media/nexus${mediaNumber}.`))) mediaNumber++;

  const margin = 4;
  const anchors: string[] = [];
  const imageRels: string[] = [];
  usable.forEach((p, i) => {
    const name = `nexus${mediaNumber + i}.${p.ext}`;
    files[`xl/media/${name}`] = p.bytes;
    imageRels.push(`<Relationship Id="rId${i + 1}" Type="${IMAGE_TYPE}" Target="../media/${name}"/>`);
    const cx = (size.width - margin * 2) * EMU_PER_PIXEL;
    const cy = (size.height - margin * 2) * EMU_PER_PIXEL;
    anchors.push(
      `<xdr:oneCellAnchor><xdr:from><xdr:col>${p.col}</xdr:col><xdr:colOff>${margin * EMU_PER_PIXEL}</xdr:colOff>` +
        `<xdr:row>${p.row}</xdr:row><xdr:rowOff>${margin * EMU_PER_PIXEL}</xdr:rowOff></xdr:from>` +
        `<xdr:ext cx="${cx}" cy="${cy}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${i + 2}" name="Photo ${i + 1}"/>` +
        `<xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>` +
        `<xdr:blipFill><a:blip r:embed="rId${i + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>` +
        `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm>` +
        `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`
    );
  });

  files[drawingPath] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" ` +
      `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ` +
      `xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors.join("")}</xdr:wsDr>`
  );
  files[`xl/drawings/_rels/drawing${drawingNumber}.xml.rels`] = strToU8(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${imageRels.join("")}</Relationships>`
  );

  // The sheet points to the drawing.
  const drawingRelId = "rIdNexusPhotos";
  const relLine = `<Relationship Id="${drawingRelId}" Type="${DRAWING_TYPE}" Target="../drawings/drawing${drawingNumber}.xml"/>`;
  const sheetRels = files[sheetRelsPath] ? strFromU8(files[sheetRelsPath]) : "";
  files[sheetRelsPath] = strToU8(
    sheetRels
      ? sheetRels.replace("</Relationships>", `${relLine}</Relationships>`)
      : `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${relLine}</Relationships>`
  );
  let sheet = strFromU8(files[sheetPath]);
  if (!/xmlns:r=/.test(sheet.slice(0, 600))) {
    sheet = sheet.replace(
      "<worksheet ",
      '<worksheet xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
    );
  }
  files[sheetPath] = strToU8(sheet.replace("</worksheet>", `<drawing r:id="${drawingRelId}"/></worksheet>`));

  // Excel must be told what the new files are.
  let types = strFromU8(files["[Content_Types].xml"]);
  for (const [ext, mime] of [
    ["jpg", "image/jpeg"],
    ["png", "image/png"],
  ]) {
    if (!types.includes(`Extension="${ext}"`)) {
      types = types.replace("</Types>", `<Default Extension="${ext}" ContentType="${mime}"/></Types>`);
    }
  }
  types = types.replace(
    "</Types>",
    `<Override PartName="/${drawingPath}" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/></Types>`
  );
  files["[Content_Types].xml"] = strToU8(types);

  return zipSync(files, { level: 6 });
}
