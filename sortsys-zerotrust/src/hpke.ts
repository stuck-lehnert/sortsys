import { Aes256Gcm, CipherSuite, HkdfSha384 } from "@hpke/core";
import { MlKem1024 } from "@hpke/ml-kem";
import { InvalidProtectedData } from "./encoding";

const kem = new MlKem1024();
export const HPKE_PUBLIC_KEY_BYTES = kem.publicKeySize;
export const HPKE_SEED_BYTES = kem.privateKeySize;
export const HPKE_ENCAPSULATION_BYTES = kem.encSize;
export const hpke = new CipherSuite({ kem, kdf: new HkdfSha384(), aead: new Aes256Gcm() });

export async function importRecoveryEncryptionSeed(
  seed: Uint8Array<ArrayBuffer>,
): Promise<CryptoKeyPair> {
  if (seed.length !== HPKE_SEED_BYTES) throw new InvalidProtectedData();

  // This pinned API expands the FIPS 203 d || z seed directly. It does not
  // implement the draft's derivation from arbitrary HPKE input material.
  const { publicKey } = await kem.deriveKeyPair(seed);
  const privateKey = await kem.deserializePrivateKey(seed.slice());
  return { publicKey, privateKey };
}
