import { base64, InvalidProtectedData, sized } from "./encoding";

// Account vault v3 is encrypted with AES-256-GCM. Password and passkey
// envelopes wrap its data key with AES-256-KW in distinct derivation contexts.
export const ACCOUNT_VAULT_CIPHER = "AES-GCM";
export const WRAPPED_VAULT_KEY_BYTES = 40;
const DATA_KEY_BYTES = 32;
const WRAPPING_CIPHER = "AES-KW";
const DATA_KEY_USAGES: KeyUsage[] = ["encrypt", "decrypt"];

export function requireVaultDataKey(key: CryptoKey): CryptoKey {
  const algorithm = key.algorithm as AesKeyAlgorithm;
  if (
    key.type !== "secret" ||
    algorithm.name !== ACCOUNT_VAULT_CIPHER ||
    algorithm.length !== DATA_KEY_BYTES * 8 ||
    !key.extractable ||
    !key.usages.includes("encrypt") ||
    !key.usages.includes("decrypt")
  ) {
    throw new InvalidProtectedData();
  }

  return key;
}

export function createAccountDataKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey(
    { name: ACCOUNT_VAULT_CIPHER, length: DATA_KEY_BYTES * 8 },
    true,
    DATA_KEY_USAGES,
  );
}

export function importVaultDataKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  if (raw.length !== DATA_KEY_BYTES) throw new InvalidProtectedData();

  return crypto.subtle.importKey(
    "raw", raw, ACCOUNT_VAULT_CIPHER, true, DATA_KEY_USAGES,
  );
}

export function importVaultWrappingKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  if (raw.length !== DATA_KEY_BYTES) throw new InvalidProtectedData();

  return crypto.subtle.importKey("raw", raw, WRAPPING_CIPHER, false, [
    "wrapKey",
    "unwrapKey",
  ]);
}

export async function wrapVaultDataKey(
  dataKey: CryptoKey,
  wrapping: CryptoKey,
): Promise<string> {
  return base64(
    await crypto.subtle.wrapKey(
      "raw",
      requireVaultDataKey(dataKey),
      wrapping,
      WRAPPING_CIPHER,
    ),
  );
}

export function unwrapVaultDataKey(wrappedKey: string, wrapping: CryptoKey): Promise<CryptoKey> {
  return crypto.subtle.unwrapKey(
    "raw",
    sized(wrappedKey, WRAPPED_VAULT_KEY_BYTES),
    wrapping,
    WRAPPING_CIPHER,
    ACCOUNT_VAULT_CIPHER,
    true,
    DATA_KEY_USAGES,
  );
}
