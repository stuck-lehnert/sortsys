import type { SigningPublicKey } from "../signing";
import {
  authorityCertificate,
  authorityFrame,
  verifyAuthority,
  verifyIdentityCertificateHistory,
} from "./certificates";
import type { AuthorityCertificate, IdentityCertificate } from "./certificates";
import {
  InvalidProtectedData,
  record,
  revision,
  signedPacketFrame,
} from "../encoding";
import { importSigningKey, verifyWithSigningKeys } from "../identity";
import { publicProofDigest, verifyPublicProof } from "../publicProofs";
import type { ObjectCodec } from "./objects";
import type { EncryptedObject } from "./objects";
import { recoveryTransitionFrame } from "../recovery";
import type { RecoveryTransition } from "../recovery";

type Link = {
  sourceAuthority: AuthorityCertificate;
  transition: RecoveryTransition;
  proof: string;
  nextProof: string;
};

export function createTrustHistoryVerifier<F extends string>(
  objects: ObjectCodec<F>,
) {
  /** Chains are rooted in the client vault, never in an unverified DB response. */
  async function verifyTrustHistory(
    input: unknown,
    pinned: { tenant: string; generation: string; recoverySigningKey: string },
  ): Promise<{
    current: AuthorityCertificate;
    authority: (generation: string) => SigningPublicKey;
    authorityCertificate: (generation: string) => AuthorityCertificate;
    signingKeys: (subject: string, generation: string) => readonly SigningPublicKey[];
    signer: (envelope: EncryptedObject<F>) => Promise<SigningPublicKey>;
    proofSigner: (
      subject: string,
      generation: string,
      proof: string,
      message: Uint8Array<ArrayBuffer>,
    ) => Promise<SigningPublicKey>;
    verifyIdentityProof: (
      subject: string,
      generation: string,
      proof: string,
      message: Uint8Array<ArrayBuffer>,
    ) => Promise<void>;
    identityCertificate: (
      subject: string,
      generation?: string,
    ) => IdentityCertificate;
  }> {
    const data = record(input, ["authorities", "identities"]);
    if (
      !Array.isArray(data.authorities) ||
      !data.authorities.length ||
      data.authorities.length > 10000 ||
      !Array.isArray(data.identities) ||
      data.identities.length > 10000
    )
      throw new InvalidProtectedData();
    revision(pinned.generation);
    const authorities = new Map<
      string,
      { certificate: AuthorityCertificate; key: SigningPublicKey }
    >();
    let previous: AuthorityCertificate | undefined;
    for (const entry of data.authorities) {
      const row = record(entry, ["certificate", "transition"]);
      const raw = authorityCertificate(row.certificate);
      const certificate = await verifyAuthority(raw, {
        tenant: pinned.tenant,
        generation: raw.generation,
        recoverySigningKey: raw.recoverySigningKey,
      });
      if (
        BigInt(certificate.generation) !==
        (previous ? BigInt(previous.generation) + 1n : 1n)
      )
        throw new InvalidProtectedData();
      if (previous) {
        const link = record(row.transition, [
          "sourceAuthority",
          "transition",
          "proof",
          "nextProof",
        ]) as Link;
        const t = link.transition;
        if (
          (await publicProofDigest(
            signedPacketFrame(authorityFrame(previous), previous.signature),
          )) !== t.previousAuthorityCertificateHash ||
          (await publicProofDigest(
            signedPacketFrame(
              authorityFrame(link.sourceAuthority),
              link.sourceAuthority.signature,
            ),
          )) !== t.previousAuthorityCertificateHash ||
          t.tenant !== pinned.tenant ||
          t.generation !== previous.generation ||
          certificate.context !== previous.context ||
          t.nextRecoveryEncryptionKey !== certificate.recoveryEncryptionKey ||
          t.nextRecoverySigningKey !== certificate.recoverySigningKey ||
          t.nextAuthoritySigningKey !== certificate.authoritySigningKey
        )
          throw new InvalidProtectedData();

        // Cache only the two public signature checks, never the history or
        // its binding to this response and the current vault's pin.
        const message = recoveryTransitionFrame(t);
        await verifyPublicProof(
          await importSigningKey(previous.recoverySigningKey),
          link.proof,
          message,
        );
        await verifyPublicProof(
          await importSigningKey(certificate.recoverySigningKey),
          link.nextProof,
          message,
        );
      } else if (row.transition !== null) throw new InvalidProtectedData();
      authorities.set(certificate.generation, {
        certificate,
        key: await importSigningKey(certificate.authoritySigningKey),
      });
      previous = certificate;
    }
    if (
      !previous ||
      authorities.get(pinned.generation)?.certificate.recoverySigningKey !==
        pinned.recoverySigningKey
    )
      throw new InvalidProtectedData();
    function authority(generation: string) {
      const root = authorities.get(generation);
      if (!root) throw new InvalidProtectedData();
      return root.key;
    }

    const { certificates, heads } = await verifyIdentityCertificateHistory(
      data.identities,
      pinned.tenant,
      authority,
    );
    const identities = new Map<
      string,
      { generation: string; key: SigningPublicKey }[]
    >();
    for (const cert of certificates) {
      const signers = identities.get(cert.user) ?? [];
      signers.push({
        generation: cert.generation,
        key: await importSigningKey(cert.signingKey),
      });
      identities.set(cert.user, signers);
    }
    function signingKeys(subject: string, generation?: string) {
      if (generation !== undefined) revision(generation);

      return (identities.get(subject) ?? [])
        .filter(
          (entry) => generation === undefined || entry.generation === generation,
        )
        .map((entry) => entry.key);
    }
    async function proofSigner(
      subject: string,
      generation: string,
      proof: string,
      message: Uint8Array<ArrayBuffer>,
    ) {
      return verifyWithSigningKeys(
        signingKeys(subject, generation),
        proof,
        message,
      );
    }
    return {
      current: previous,
      signingKeys,
      proofSigner,
      identityCertificate: (subject, generation = previous!.generation) => {
        const matches = heads.filter(
          (certificate) =>
            certificate.user === subject &&
            certificate.generation === generation,
        );
        if (matches.length !== 1) throw new InvalidProtectedData();
        return { ...matches[0]! };
      },
      authority,
      authorityCertificate: (generation) => {
        const root = authorities.get(generation);
        if (!root) throw new InvalidProtectedData();
        return { ...root.certificate };
      },
      verifyIdentityProof: async (subject, generation, proof, message) => {
        await proofSigner(subject, generation, proof, message);
      },
      signer: async (envelope) => {
        const object = objects.encryptedObject(envelope);
        if (object.tenant !== pinned.tenant) throw new InvalidProtectedData();

        return objects.verifyObjectSignature(object, {
          candidates: signingKeys(object.author),
        });
      },
    };
  }

  return verifyTrustHistory;
}
