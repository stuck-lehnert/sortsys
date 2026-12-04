import { ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { readCachedPromise } from "./core/boundedPromiseCache";
import {
  base64,
  InvalidProtectedData,
  randomSecret,
  SIGNATURE_BYTES,
  SIGNING_PUBLIC_KEY_BYTES,
  SIGNING_SEED_BYTES,
  sized,
} from "./encoding";

export class SigningPublicKey {
  private constructor(
    readonly encoded: string,
    private readonly bytes: Uint8Array,
  ) {}

  static import(encoded: string): SigningPublicKey {
    return new SigningPublicKey(encoded, sized(encoded, SIGNING_PUBLIC_KEY_BYTES));
  }

  verify(signature: string, message: Uint8Array): void {
    if (!ml_dsa87.verify(sized(signature, SIGNATURE_BYTES), message, this.bytes)) {
      throw new InvalidProtectedData();
    }
  }
}

export class SigningPrivateKey {
  readonly #seed: Uint8Array<ArrayBuffer>;
  readonly #expanded: Uint8Array;

  private constructor(seed: Uint8Array<ArrayBuffer>, expanded: Uint8Array) {
    this.#seed = seed;
    this.#expanded = expanded;
  }

  static generate(seed?: Uint8Array<ArrayBuffer>): SigningKeyPair {
    if (seed && seed.length !== SIGNING_SEED_BYTES) throw new InvalidProtectedData();

    const ownedSeed = seed?.slice() ?? randomSecret();
    let expanded: Uint8Array | undefined;
    try {
      const { publicKey, secretKey } = ml_dsa87.keygen(ownedSeed);
      expanded = secretKey;
      return {
        publicKey: SigningPublicKey.import(base64(publicKey)),
        privateKey: new SigningPrivateKey(ownedSeed, expanded),
      };
    } catch (error) {
      ownedSeed.fill(0);
      expanded?.fill(0);
      throw error;
    }
  }

  exportSeed(): Uint8Array<ArrayBuffer> {
    return this.#seed.slice();
  }

  sign(message: Uint8Array): string {
    return base64(ml_dsa87.sign(message, this.#expanded));
  }
}

export type SigningKeyPair = {
  publicKey: SigningPublicKey;
  privateKey: SigningPrivateKey;
};

export async function signingPair(seed?: Uint8Array<ArrayBuffer>): Promise<SigningKeyPair> {
  return SigningPrivateKey.generate(seed);
}

const signingKeys = new Map<string, Promise<SigningPublicKey>>();
export async function importSigningKey(key: string): Promise<SigningPublicKey> {
  return readCachedPromise(signingKeys, key, 512, async () => SigningPublicKey.import(key));
}

export async function sign(key: SigningPrivateKey, message: Uint8Array): Promise<string> {
  return key.sign(message);
}

export async function verify(
  key: SigningPublicKey,
  signature: string,
  message: Uint8Array,
): Promise<void> {
  key.verify(signature, message);
}

/** Try the certified keys in history order. A retired key can still prove a
 * historical record, but the caller chooses the eligible identity and epoch. */
export async function verifyWithSigningKeys(
  keys: readonly SigningPublicKey[],
  signature: string,
  message: Uint8Array,
): Promise<SigningPublicKey> {
  for (const key of keys) {
    try {
      await verify(key, signature, message);
      return key;
    } catch (error) {
      if (!(error instanceof InvalidProtectedData)) throw error;
    }
  }

  throw new InvalidProtectedData();
}
