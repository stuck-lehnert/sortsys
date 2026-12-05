import { InvalidProtectedData, randomSecret } from "./encoding";

const MAX_LAYER_BYTES = 2 * 1024 * 1024;
const MAX_CONTEXT_BYTES = 8192;
const LAYER_VERSION = 1; // AES-256-KW (RFC 3394) + AES-256-GCM.
const WRAPPED_KEY_END = 1 + 40;
const HEADER_BYTES = WRAPPED_KEY_END + 12;
const TAG_BYTES = 16;

/** Maximum encoded length before the outer base64 encoding. */
export function layeredCiphertextMaxBytes(plaintextBytes: number, layers: number): number {
  return plaintextBytes + layers * (HEADER_BYTES + TAG_BYTES);
}

function layerContext(version: number, context: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const result = new Uint8Array(1 + context.length);
  result[0] = version;
  result.set(context, 1);
  return result;
}

/** Binary envelope used for nested, independently keyed opaque document parts.
 * Each layer uses the same AES-KW + AES-GCM construction as encryptedObject.
 * Base64 is applied only after all layers, avoiding exponential size growth. */
export async function sealLayer(
  plaintext: Uint8Array<ArrayBuffer>,
  key: CryptoKey,
  additionalData: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  if (plaintext.length > MAX_LAYER_BYTES || additionalData.length > MAX_CONTEXT_BYTES) {
    throw new InvalidProtectedData();
  }

  const raw = randomSecret();
  try {
    const dataKey = await crypto.subtle.importKey("raw", raw, "AES-GCM", true, ["encrypt", "decrypt"]);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const aad = layerContext(LAYER_VERSION, additionalData);
    const [wrapped, encrypted] = await Promise.all([
      crypto.subtle.wrapKey("raw", dataKey, key, "AES-KW"),
      crypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: TAG_BYTES * 8 },
        dataKey,
        plaintext,
      ),
    ]);

    const result = new Uint8Array(HEADER_BYTES + encrypted.byteLength);
    result[0] = LAYER_VERSION;
    result.set(new Uint8Array(wrapped), 1);
    result.set(nonce, WRAPPED_KEY_END);
    result.set(new Uint8Array(encrypted), HEADER_BYTES);
    return result;
  } catch { throw new InvalidProtectedData(); }
  finally { raw.fill(0); }
}

export async function openLayer(
  ciphertext: Uint8Array<ArrayBuffer>,
  key: CryptoKey,
  additionalData: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
  const version = ciphertext[0];
  if (
    version !== LAYER_VERSION ||
    ciphertext.length < layeredCiphertextMaxBytes(0, 1) ||
    ciphertext.length > layeredCiphertextMaxBytes(MAX_LAYER_BYTES, 1) ||
    additionalData.length > MAX_CONTEXT_BYTES
  ) {
    throw new InvalidProtectedData();
  }

  try {
    const wrapped = ciphertext.subarray(1, WRAPPED_KEY_END);
    const nonce = ciphertext.subarray(WRAPPED_KEY_END, HEADER_BYTES);
    const aad = layerContext(version, additionalData);
    const dataKey = await crypto.subtle.unwrapKey("raw", wrapped, key, "AES-KW", "AES-GCM", false, ["decrypt"]);
    const plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: nonce, additionalData: aad, tagLength: TAG_BYTES * 8 },
      dataKey,
      ciphertext.subarray(HEADER_BYTES),
    );
    return new Uint8Array(plaintext);
  } catch { throw new InvalidProtectedData(); }
}
