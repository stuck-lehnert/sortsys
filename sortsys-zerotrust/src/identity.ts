import { hpke, HPKE_PUBLIC_KEY_BYTES } from "./hpke";
import { signingPair, type SigningKeyPair } from "./signing";
import {
  base64,
  digest,
  frame,
  InvalidProtectedData,
  randomSecret,
  SIGNING_PUBLIC_KEY_BYTES,
  sized,
} from "./encoding";

export { hpke, HPKE_ENCAPSULATION_BYTES, HPKE_PUBLIC_KEY_BYTES } from "./hpke";

export { importSigningKey, sign, signingPair, verify, verifyWithSigningKeys } from "./signing";
export type { SigningKeyPair, SigningPrivateKey, SigningPublicKey } from "./signing";

export type PublicIdentity = {
  encryptionKey: string;
  signingKey: string;
};

export type PrivateIdentity = {
  encryptionKey: CryptoKeyPair;
  signingKey: SigningKeyPair;
};

export async function createIdentity(): Promise<PrivateIdentity> {
  const [encryptionKey, signingKey] = await Promise.all([
    hpke.kem.generateKeyPair(),
    signingPair(),
  ]);
  return { encryptionKey, signingKey };
}

export async function publicIdentity(
  identity: PrivateIdentity,
): Promise<PublicIdentity> {
  return {
    encryptionKey: base64(
      await hpke.kem.serializePublicKey(identity.encryptionKey.publicKey),
    ),
    signingKey: identity.signingKey.publicKey.encoded,
  };
}

export async function fingerprint(identity: PublicIdentity): Promise<string> {
  sized(identity.encryptionKey, HPKE_PUBLIC_KEY_BYTES);
  sized(identity.signingKey, SIGNING_PUBLIC_KEY_BYTES);
  return digest(
    frame("sortsys/identity/v1", [identity.encryptionKey, identity.signingKey]),
  );
}

export async function deriveSecret(
  secret: Uint8Array<ArrayBuffer>,
  purpose: string,
  context: readonly string[],
  length = 32,
): Promise<Uint8Array<ArrayBuffer>> {
  const material = await crypto.subtle.importKey("raw", secret, "HKDF", false, [
    "deriveBits",
  ]);
  return new Uint8Array(
    await crypto.subtle.deriveBits(
      {
        name: "HKDF",
        hash: "SHA-256",
        salt: frame("sortsys/hkdf/v1", []),
        info: frame(purpose, context),
      },
      material,
      length * 8,
    ),
  );
}

export async function areaKey(raw = randomSecret()): Promise<CryptoKey> {
  if (raw.length !== 32) throw new InvalidProtectedData();
  return crypto.subtle.importKey("raw", raw, "AES-KW", true, [
    "wrapKey",
    "unwrapKey",
  ]);
}
