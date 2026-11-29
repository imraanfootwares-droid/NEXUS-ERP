import { describe, expect, it } from "vitest";
import {
  cataloguePriceKinds,
  enquiryPrice,
  onlinePriceKinds,
  parsePriceParam,
  pickPrices,
  priceParam,
} from "../prices";

describe("catalogue prices", () => {
  it("reads the saved choice, including shops that saved one price before", () => {
    expect(cataloguePriceKinds(null)).toEqual(["retail"]);
    expect(cataloguePriceKinds({ catalogue_price_display: "wholesale" })).toEqual(["wholesale"]);
    expect(cataloguePriceKinds({ catalogue_price_display: "hide" })).toEqual([]);
    expect(cataloguePriceKinds({ catalogue_price_display: "hide", catalogue_prices: ["cost", "mrp"] })).toEqual([
      "mrp",
      "cost",
    ]);
    // No prices stays no prices.
    expect(cataloguePriceKinds({ catalogue_price_display: "retail", catalogue_prices: [] })).toEqual([]);
  });

  it("never puts cost online unless it was picked for the online catalogue", () => {
    expect(onlinePriceKinds({ catalogue_prices: ["retail", "cost"] })).toEqual(["retail"]);
    expect(onlinePriceKinds({ catalogue_prices: ["retail"], online_prices: ["cost"] })).toEqual(["cost"]);
    expect(onlinePriceKinds({ catalogue_prices: ["retail"], online_prices: [] })).toEqual([]);
  });

  it("reads and writes the choice in an address", () => {
    expect(parsePriceParam(null)).toBeNull();
    expect(parsePriceParam("none")).toEqual([]);
    expect(parsePriceParam("wholesale,mrp,nonsense,mrp")).toEqual(["mrp", "wholesale"]);
    expect(parsePriceParam(priceParam([]))).toEqual([]);
    expect(parsePriceParam(priceParam(["mrp", "cost"]))).toEqual(["mrp", "cost"]);
  });

  it("leaves out prices that are not set or not picked", () => {
    const prices = { mrp: 600, retail: 500, wholesale: null, cost: 0 };
    expect(pickPrices(prices, ["mrp", "wholesale", "cost"])).toEqual([{ kind: "mrp", amount: 600 }]);
    expect(pickPrices(prices, [])).toEqual([]);
    expect(pickPrices(undefined, ["retail"])).toEqual([]);
  });

  it("never quotes the cost in an enquiry", () => {
    expect(enquiryPrice([{ kind: "cost", amount: 100 }])).toBeNull();
    expect(enquiryPrice([{ kind: "mrp", amount: 600 }, { kind: "wholesale", amount: 400 }])?.kind).toBe("wholesale");
  });
});
