"use client";

import React, { createContext, useContext } from "react";
import { unitWords, type UnitWords } from "@/lib/catalog/units";

const ShopUnitContext = createContext<UnitWords>(unitWords("Pair"));

/** The shop's usual unit (from its business type), for screens that are not about one product. */
export function ShopUnitProvider({ uom, children }: { uom: string; children: React.ReactNode }) {
  return <ShopUnitContext.Provider value={unitWords(uom)}>{children}</ShopUnitContext.Provider>;
}

export function useShopUnit(): UnitWords {
  return useContext(ShopUnitContext);
}
