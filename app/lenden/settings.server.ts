import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import db from "../db.server";
import { LendenApi } from "./api.server";

/**
 * Per-shop Lenden settings. The API key and webhook secret are stored encrypted (AES-256-GCM) with
 * a key derived from SHOPIFY_API_SECRET, so a copy of the database alone doesn't reveal them.
 * If the app's client secret is rotated, the shop has to enter both again.
 */

export interface LendenSettings {
  shop: string;
  serverUrl: string;
  apiKey: string;
  webhookSecret: string;
  methodName: string;
  sendCustomer: boolean;
  linkSecret: string;
}

export const DEFAULT_METHOD_NAME = "bKash / Nagad / Bangla QR (Lenden)";

function encryptionKey() {
  const secret = process.env.SHOPIFY_API_SECRET || "";
  if (!secret) throw new Error("SHOPIFY_API_SECRET is not set.");
  return createHash("sha256").update(`lenden-settings:${secret}`).digest();
}

function encrypt(plain: string) {
  if (!plain) return "";
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

function decrypt(stored: string) {
  if (!stored) return "";
  const [version, iv, tag, data] = stored.split(".");
  if (version !== "v1" || !iv || !tag || data === undefined) return "";
  try {
    const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    // Encrypted with another client secret: treat it as not set.
    return "";
  }
}

export async function getSettings(shop: string): Promise<LendenSettings | null> {
  const row = await db.lendenSettings.findUnique({ where: { shop } });
  if (!row) return null;
  return {
    shop: row.shop,
    serverUrl: row.serverUrl,
    apiKey: decrypt(row.apiKey),
    webhookSecret: decrypt(row.webhookSecret),
    methodName: row.methodName,
    sendCustomer: row.sendCustomer,
    linkSecret: row.linkSecret,
  };
}

/** Settings plus an API client, or null when the server URL or API key is missing. */
export async function getConfigured(shop: string) {
  const settings = await getSettings(shop);
  if (!settings) return null;
  const api = new LendenApi(settings.serverUrl, settings.apiKey);
  return api.isConfigured() ? { settings, api } : null;
}

interface SettingsInput {
  serverUrl: string;
  /** Empty keeps the saved value, unless the server changed: a key never goes to another server than its own. */
  apiKey: string;
  /** Empty keeps the saved value. */
  webhookSecret: string;
  methodName: string;
  sendCustomer: boolean;
}

export async function saveSettings(shop: string, input: SettingsInput) {
  const existing = await db.lendenSettings.findUnique({ where: { shop } });
  const apiKey = input.apiKey ? encrypt(input.apiKey) : existing?.serverUrl === input.serverUrl ? existing.apiKey : "";
  const webhookSecret = input.webhookSecret ? encrypt(input.webhookSecret) : existing?.webhookSecret ?? "";
  const data = {
    serverUrl: input.serverUrl,
    apiKey,
    webhookSecret,
    methodName: input.methodName,
    sendCustomer: input.sendCustomer,
  };
  await db.lendenSettings.upsert({
    where: { shop },
    update: data,
    create: { shop, ...data, linkSecret: randomBytes(32).toString("base64url") },
  });
}

/** The secret that signs the shop's payment links, or null when the shop isn't set up. */
export async function linkSecretFor(shop: string) {
  const row = await db.lendenSettings.findUnique({ where: { shop }, select: { linkSecret: true } });
  return row?.linkSecret ?? null;
}
