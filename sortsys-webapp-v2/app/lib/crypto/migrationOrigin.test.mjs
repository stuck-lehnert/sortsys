import { expect, spyOn, test } from "bun:test";
import {
  areaKey,
  base64,
  bytes,
  createIdentity,
  createRecoveryPhrase,
  createTenantSetup,
  encryptObject,
  InvalidProtectedData,
  sign,
  signInitializationSource,
  verifyAuthority,
  verifyMigrationOrigin,
} from "@sortsys/zerotrust/sortsys";
import { migrationOriginAttester } from "./migrationOrigin";
import * as session from "./session";

test("archive attestation opens the authority against the same pinned history as the source", async () => {
  const tenant = "contractor";
  const subject = "user:17";
  const context = `backup:${base64(new Uint8Array(32).fill(19))}`;
  const signal = new AbortController().signal;
  const identity = await createIdentity();
  const { setup, authorityKey } = await createTenantSetup(
    tenant,
    subject,
    identity,
    createRecoveryPhrase(),
    { context },
  );
  const current = await verifyAuthority(setup.authority, {
    tenant,
    generation: setup.authority.generation,
    recoverySigningKey: setup.authority.recoverySigningKey,
  });
  const source = await signInitializationSource(
    {
      tenant,
      context,
      generation: current.generation,
      author: subject,
      manifest: `${context}:manifest`,
      objectSignature: await sign(
        identity.signingKey.privateKey,
        bytes("archive attestation fixture manifest"),
      ),
    },
    authorityKey.privateKey,
  );
  const account = { tenant, identity, vault: { subject } };
  const unlocked = spyOn(session, "unlockedAccount").mockReturnValue(account);
  const history = spyOn(session, "trustedHistory").mockResolvedValue({
    current,
    authority: () => authorityKey.publicKey,
  });
  const requests = [];
  let state = { context, source };
  const client = {
    loggedIn: () => true,
    async query(path, _input, options) {
      expect(options.strategy).toBe("network-only");
      requests.push(path);
      if (path === "zerotrust.status") return [{ profile: setup }, null];
      if (path === "zerotrust.setup.backup.status") return [state, null];
      throw new Error(`Unexpected query: ${path}`);
    },
  };

  try {
    const attest = await migrationOriginAttester(client, signal);
    expect(history).toHaveBeenCalledTimes(1);
    expect(requests).toEqual(["zerotrust.status", "zerotrust.setup.backup.status"]);

    const envelope = await encryptObject(
      {
        tenant,
        scope: "personnel:2",
        facet: "master-data",
        object: "personnel:2:master-data:record",
        revision: "1",
        generation: "1",
        policyVersion: "1",
        author: subject,
      },
      bytes("test record"),
      await areaKey(),
      identity.signingKey.privateKey,
    );
    const packet = { envelope };
    const { migrationOrigin } = await attest(packet);
    await expect(
      verifyMigrationOrigin(envelope, migrationOrigin, () => authorityKey.publicKey),
    ).resolves.toEqual(migrationOrigin);

    state = { context, source: { ...source, author: "user:18" } };
    await expect(migrationOriginAttester(client, signal)).rejects.toBeInstanceOf(
      InvalidProtectedData,
    );

    unlocked.mockReturnValue({ ...account });
    await expect(attest(packet)).rejects.toBeInstanceOf(InvalidProtectedData);
  } finally {
    history.mockRestore();
    unlocked.mockRestore();
  }
});
