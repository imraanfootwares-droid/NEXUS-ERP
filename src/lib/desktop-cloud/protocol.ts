import { z } from "zod";

/** Messages exchanged between the Windows app (on the PC) and the Nexus ERP web app. */

const machine = {
  machineId: z.string().trim().min(16).max(128),
  machineCode: z.string().trim().min(4).max(64),
  appVersion: z.string().trim().max(32).optional(),
};

export const registerSchema = z.object({
  ...machine,
  businessName: z.string().trim().min(2).max(120),
  verticalKey: z.enum(["footwear", "apparel", "electronics", "fmcg", "hardware"]),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
  phone: z.string().trim().min(8).max(30),
  gstin: z.string().trim().max(30).optional(),
  address: z.string().trim().max(300).optional(),
  acceptedTerms: z.string().max(20).optional(),
});

export const linkSchema = z.object({
  ...machine,
  identifier: z.string().trim().min(1).max(160),
  password: z.string().min(1).max(128),
});

export const syncSchema = z.object({
  ...machine,
  deviceToken: z.string().min(32).max(128),
  /** The shop owner's agreement to the terms, given on the PC. */
  acceptance: z.object({ version: z.string().max(20), acceptedAt: z.string().max(40) }).optional(),
  kycUpdate: z
    .object({
      phone: z.string().trim().min(8).max(30),
      gstin: z.string().trim().max(30).optional(),
      address: z.string().trim().min(3).max(300),
    })
    .optional(),
});

export type RegisterRequest = z.infer<typeof registerSchema>;
export type LinkRequest = z.infer<typeof linkSchema>;
export type SyncRequest = z.infer<typeof syncSchema>;

export interface CloudAccount {
  businessName: string;
  verticalKey: RegisterRequest["verticalKey"];
  ownerName: string;
  email: string;
  username: string | null;
  mustChangePassword: boolean;
  phone: string | null;
  gstin: string | null;
  address: string | null;
  passwordSetByAdminAt: string | null;
}

export interface RegisterResponse {
  deviceToken: string;
}

export interface LinkResponse {
  deviceToken: string;
  account: CloudAccount;
}

/** A password the Super Admin assigned on the web, to be applied on the PC. */
export interface CloudCredential {
  email: string | null;
  username: string | null;
  passwordHash: string;
  mustChangePassword: boolean;
  setAt: string;
}

export interface SyncResponse {
  kycStatus: "pending" | "approved" | "rejected";
  rejectionReason: string | null;
  /** Signed license for this PC. Null while approval is pending. */
  license: string | null;
  contact: string | null;
  credentials: CloudCredential[];
  serverTimeMs: number;
  /** Set when approval is done but the web app cannot sign licenses yet. */
  notice: string | null;
}

export interface CloudError {
  error: string;
}
