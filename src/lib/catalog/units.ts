/**
 * Words for a unit of stock, so screens say "pairs" to a shoe shop, "pieces" to a garment
 * shop, "packs" to a grocer and "units" to a phone shop.
 */
export interface UnitWords {
  /** "pair", "piece", "kg" */
  one: string;
  /** "pairs", "pieces", "kg" */
  many: string;
  /** "Pair", "Piece", "Kg" */
  One: string;
  /** "Pairs", "Pieces", "Kg" */
  Many: string;
  /** Pieces in a carton: "Pairs per carton", "Units per carton". */
  perCarton: string;
}

const KNOWN: Record<string, [string, string]> = {
  pair: ["pair", "pairs"],
  pairs: ["pair", "pairs"],
  piece: ["piece", "pieces"],
  pieces: ["piece", "pieces"],
  pc: ["piece", "pieces"],
  pcs: ["piece", "pieces"],
  unit: ["unit", "units"],
  units: ["unit", "units"],
  nos: ["piece", "pieces"],
  no: ["piece", "pieces"],
  pack: ["pack", "packs"],
  packet: ["packet", "packets"],
  box: ["box", "boxes"],
  set: ["set", "sets"],
  dozen: ["dozen", "dozen"],
  kg: ["kg", "kg"],
  g: ["g", "g"],
  gm: ["g", "g"],
  litre: ["litre", "litres"],
  liter: ["litre", "litres"],
  l: ["litre", "litres"],
  ml: ["ml", "ml"],
  metre: ["metre", "metres"],
  meter: ["metre", "metres"],
  m: ["metre", "metres"],
  ft: ["foot", "feet"],
  roll: ["roll", "rolls"],
  bag: ["bag", "bags"],
  bottle: ["bottle", "bottles"],
};

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

export function unitWords(uom: string | null | undefined): UnitWords {
  const key = String(uom ?? "").trim().toLowerCase();
  const [one, many] = KNOWN[key] ?? (key ? [key, key.endsWith("s") ? key : `${key}s`] : ["piece", "pieces"]);
  return { one, many, One: cap(one), Many: cap(many), perCarton: `${cap(many)} per carton` };
}
