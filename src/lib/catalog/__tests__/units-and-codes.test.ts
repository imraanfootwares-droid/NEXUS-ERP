import { describe, expect, it } from "vitest";
import { codePrefix } from "@/lib/catalog/auto-code";
import { unitWords } from "@/lib/catalog/units";

describe("unit words", () => {
  it("speaks each business's unit", () => {
    expect(unitWords("Pair")).toMatchObject({ one: "pair", many: "pairs", Many: "Pairs" });
    expect(unitWords("Piece").many).toBe("pieces");
    expect(unitWords("Unit").Many).toBe("Units");
    expect(unitWords("Pack").many).toBe("packs");
    expect(unitWords("Kg").many).toBe("kg");
    expect(unitWords("BOX").many).toBe("boxes");
    expect(unitWords("Roll").perCarton).toBe("Rolls per carton");
  });

  it("copes with units it does not know, or none", () => {
    expect(unitWords("Tray").many).toBe("trays");
    expect(unitWords("").many).toBe("pieces");
    expect(unitWords(null).One).toBe("Piece");
  });
});

describe("automatic item codes", () => {
  it("takes the initials of the product name", () => {
    expect(codePrefix("Green Sandal")).toBe("GS");
    expect(codePrefix("Basmati Rice 5kg")).toBe("BR5");
    expect(codePrefix("iPhone 15 Pro Max Case")).toBe("I1PM");
    expect(codePrefix("चाय")).toBe("ITEM");
  });
});
