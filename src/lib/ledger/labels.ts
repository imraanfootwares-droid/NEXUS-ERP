/**
 * Words for a party statement. The amounts are stored the same way for both: the left
 * column is what the party's balance grows by (bills to a customer, purchases from a
 * supplier) and the right column what reduces it. In bookkeeping a customer who owes
 * you is "Dr" and a supplier you owe is "Cr", so a supplier's columns and balance are
 * named the other way round.
 */
export type PartyType = "customer" | "supplier";

export function ledgerLabels(type: PartyType) {
  const supplier = type === "supplier";
  return {
    /** Heading of the left column (bills / purchases). */
    debit: supplier ? "Purchases (Cr)" : "Debit",
    /** Heading of the right column (payments). */
    credit: supplier ? "Payments (Dr)" : "Credit",
    totalDebit: supplier ? "Total Purchases (Cr)" : "Total Debit",
    totalCredit: supplier ? "Total Paid (Dr)" : "Total Credit",
    /** Dr or Cr after a balance: positive means the customer owes you, or you owe the supplier. */
    side: (balance: number) => (balance >= 0 ? (supplier ? "Cr" : "Dr") : supplier ? "Dr" : "Cr"),
    /** The left column's total on its own. */
    debitSide: supplier ? "Cr" : "Dr",
    creditSide: supplier ? "Dr" : "Cr",
  };
}
