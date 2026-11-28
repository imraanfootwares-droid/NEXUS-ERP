/**
 * Who runs Nexus ERP. Every field must stay filled.
 *
 * Until all of them are filled, the public legal pages say they are being
 * finalised and nobody is asked to accept them, so no half-written contract
 * is ever published.
 */
export const OPERATOR = {
  /** Your full legal name, exactly as on your PAN card. */
  fullName: "Mohammadhassan L",
  /** Full postal address where legal notices can reach you. */
  address: "34/1 Ethiraj Garden Street, Pattalam, Chennai, Tamil Nadu, India",
  /** Email for legal, privacy and complaint messages. */
  email: "officialmohammadhassan056@gmail.com",
  /** Phone or WhatsApp number, with country code. */
  phone: "+91 63798 45626",
  /** City whose courts handle disputes, for example "Chennai". */
  city: "Chennai",
  /** State of that city, for example "Tamil Nadu". */
  state: "Tamil Nadu",
};

export const PRODUCT_NAME = "Nexus ERP";
export const WEB_ADDRESS = "https://app.erp-nexus.workers.dev";

/**
 * Change this whenever the Terms, Privacy Policy or Refund Policy change in a way
 * that matters. Business owners are then asked to accept the new version.
 */
export const LEGAL_VERSION = "2026-11-28";
export const LEGAL_EFFECTIVE_DATE = "28 November 2026";

export type Operator = typeof OPERATOR;

export function isLegalReady(operator: Operator = OPERATOR): boolean {
  return Object.values(operator).every((value) => value.trim().length > 1);
}
