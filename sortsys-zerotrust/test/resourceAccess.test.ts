import { expect, test } from "bun:test";
import {
  base64,
  bytes,
  certifyIdentity,
  createIdentity,
  createOrigin,
  createResourceCommandKey,
  creationAssignmentBinding,
  creationResourceBinding,
  activeBookingReadScope,
  compilePolicy,
  creationRules,
  encryptObject,
  digest,
  importSigningKey,
  openResourceCommandSigner,
  publicIdentity,
  resourceCommandBinding,
  signResourceAccess,
  signResourceCommand,
  sign,
  sized,
  verify,
  verifyCreationOrigin,
  verifyResourceAccess,
  verifyResourceCommand,
  TOOL_RETURN_PURPOSE,
  createDelegatedDomain,
  openBox,
  areaKey,
  decryptObject,
  type Policy,
} from "../src/sortsys";
import { SIGNATURE_BYTES, SIGNING_PUBLIC_KEY_BYTES } from "../src/encoding";
import { creationFixture } from "./support/creationFixture";

async function fixture() {
  const base = await creationFixture("tool-tracking");
  const recipient = await createIdentity();
  const assignee = await certifyIdentity(
    {
      tenant: "test",
      generation: "1",
      user: "user:3",
      ...(await publicIdentity(recipient)),
    },
    base.authorityKey.privateKey,
  );
  const origin = await createOrigin(
    { ...base.origin, assignee },
    base.creator.signingKey.privateKey,
  );
  const made = await createDelegatedDomain({
    origin,
    creatorKey: base.creator.signingKey.privateKey,
    policyVersion: "1",
    recovery: {
      encryptionKey: base.setup.authority.recoveryEncryptionKey,
      signingKey: base.setup.authority.recoverySigningKey,
    },
  });
  const context = {
    tenant: "test",
    scope: origin.scope,
    facet: "master-data" as const,
    object: `${origin.scope}:master-data:record`,
    revision: "1",
    generation: "1",
    policyVersion: "1",
    author: "user:2",
  };
  const object = await encryptObject(
    context,
    bytes("Private assigned booking"),
    made.key,
    base.creator.signingKey.privateKey,
  );
  const expected = {
    tenant: "test",
    resource: origin.scope,
    object: context.object,
    generation: "1",
    binding: await creationAssignmentBinding(origin),
  };
  const state = await signResourceAccess(
    {
      ...expected,
      revision: "1",
      active: true,
      packetSignature: object.signature,
      author: origin.capability.creator,
    },
    base.creator.signingKey.privateKey,
  );
  return {
    ...base,
    origin,
    recipient,
    assignee,
    made,
    object,
    context,
    expected,
    state,
  };
}

test("a resource state binds one exact ciphertext and its certified author", async () => {
  const f = await fixture();
  const verified = await verifyResourceAccess(
    f.state,
    f.expected,
    () => f.authorityKey.publicKey,
  );
  expect(verified).toEqual(f.state);
  expect(verified).not.toBe(f.state);
  for (const changed of [
    { ...f.state, active: false },
    { ...f.state, packetSignature: base64(new Uint8Array(SIGNATURE_BYTES)) },
    { ...f.state, revision: "2" },
    { ...f.state, author: f.assignee },
    { ...f.state, binding: base64(new Uint8Array(32)) },
  ])
    await expect(
      verifyResourceAccess(changed, f.expected, () => f.authorityKey.publicKey),
    ).rejects.toThrow();
  for (const expected of [
    { ...f.expected, tenant: "another" },
    { ...f.expected, resource: "tool-tracking:def" },
    { ...f.expected, object: "tool-tracking:abc:scope:record" },
    { ...f.expected, generation: "2" },
  ])
    await expect(
      verifyResourceAccess(f.state, expected, () => f.authorityKey.publicKey),
    ).rejects.toThrow();
});

test("a command verification key is commit-bound and its signing seed stays separate", async () => {
  const f = await fixture();
  const key = await createResourceCommandKey();
  const alternate = await createResourceCommandKey();
  const command = bytes("Confirm release of this specific resource");
  const signature = await sign(await openResourceCommandSigner(key), command);
  await verify(await importSigningKey(key.verificationKey), signature, command);
  await expect(openResourceCommandSigner({
    ...key, signingSeed: alternate.signingSeed,
  })).rejects.toThrow();

  const commandBinding = await digest(sized(key.verificationKey, SIGNING_PUBLIC_KEY_BYTES));
  const bound = await signResourceAccess({ ...f.state, commandBinding }, f.creator.signingKey.privateKey);
  const { commandBinding: _, ...omitted } = bound;
  expect(JSON.stringify(bound)).not.toContain(key.signingSeed);
  await verifyResourceAccess(bound, f.expected, () => f.authorityKey.publicKey);
  for (const changed of [
    omitted,
    { ...bound, commandBinding: await digest(sized(alternate.verificationKey, SIGNING_PUBLIC_KEY_BYTES)) },
  ]) {
    await expect(verifyResourceAccess(changed, f.expected, () => f.authorityKey.publicKey)).rejects.toThrow();
  }
});

test("a signed command is specific to its tenant, purpose, revision and booking key", async () => {
  const key = await createResourceCommandKey();
  const other = await createResourceCommandKey();
  const signer = await openResourceCommandSigner(key);
  const command = await signResourceCommand({
    tenant: "test",
    purpose: TOOL_RETURN_PURPOSE,
    revision: "7",
    issuedAt: "1795046400000",
    verificationKey: key.verificationKey,
  }, signer);
  const context = {
    tenant: command.tenant,
    purpose: command.purpose,
    binding: await resourceCommandBinding(key.verificationKey),
  };
  expect(await verifyResourceCommand(command, context)).toEqual(command);
  for (const changed of [
    { ...command, revision: "8" },
    { ...command, issuedAt: "1795046400001" },
    { ...command, issuedAt: "01795046400000" },
    { ...command, issuedAt: "8640000000000001" },
    { ...command, verificationKey: other.verificationKey },
    { ...command, accepted: true },
  ]) {
    await expect(verifyResourceCommand(changed, context)).rejects.toThrow();
  }
  for (const wrong of [
    { ...context, tenant: "other-tenant" },
    { ...context, purpose: "tool-transfer" },
    { ...context, binding: await resourceCommandBinding(other.verificationKey) },
  ]) {
    await expect(verifyResourceCommand(command, wrong)).rejects.toThrow();
  }
  await expect(
    signResourceCommand(command, await openResourceCommandSigner(other)),
  ).rejects.toThrow();
});

test("a proved return stops only the temporary booking grants and remains verifiable after closing the record", async () => {
  const f = await fixture();
  const key = await createResourceCommandKey();
  const access = await signResourceAccess({
    ...f.state,
    commandBinding: await resourceCommandBinding(key.verificationKey),
  }, f.creator.signingKey.privateKey);
  const unsigned = {
    tenant: f.origin.tenant,
    purpose: TOOL_RETURN_PURPOSE,
    revision: access.revision,
    issuedAt: "1795046400000",
    verificationKey: key.verificationKey,
  };
  const signer = await openResourceCommandSigner(key);
  const returned = await signResourceCommand(unsigned, signer);
  const authority = () => f.authorityKey.publicKey;
  const active = await verifyCreationOrigin({ ...f.origin, access }, authority);
  const intent = activeBookingReadScope(active.scope);
  const policy: Policy = {
    tenant: active.tenant,
    version: "1",
    rules: [{
      subject: "user:4",
      scope: intent,
      facet: "master-data",
      effect: "allow",
      actions: ["read"],
    }],
  };
  const finished = await verifyCreationOrigin({ ...active, returned }, authority);
  expect(creationRules(active, policy).map(({ subject }) => subject).sort())
    .toEqual(["user:1", "user:2", "user:3", "user:4"]);
  expect(creationRules(finished, policy).map(({ subject }) => subject).sort())
    .toEqual(["user:1", "user:2"]);
  const closed = await signResourceAccess({
    ...access,
    revision: "2",
    active: false,
  }, f.creator.signingKey.privateKey);
  expect((await verifyCreationOrigin({ ...finished, access: closed }, authority)).returned)
    .toEqual(returned);
  const wrongRevision = await signResourceCommand({ ...unsigned, revision: "2" }, signer);
  for (const origin of [
    { ...f.origin, returned },
    { ...f.origin, access: f.state, returned },
    { ...active, returned: wrongRevision },
    { ...finished, returned: { ...returned, issuedAt: "1" } },
  ]) {
    await expect(verifyCreationOrigin(origin, authority)).rejects.toThrow();
  }
});

test("an assignee receives read access only through an authenticated active state", async () => {
  const f = await fixture();
  expect(
    creationRules(f.origin).some((rule) => rule.subject === "user:3"),
  ).toBe(false);
  const active = await verifyCreationOrigin(
    { ...f.origin, access: f.state },
    () => f.authorityKey.publicKey,
  );
  expect(
    creationRules(active).filter((rule) => rule.subject === "user:3"),
  ).toEqual([
    {
      subject: "user:3",
      scope: f.origin.scope,
      facet: "master-data",
      effect: "allow",
      actions: ["read"],
    },
  ]);
  const closed = await signResourceAccess(
    { ...f.state, active: false, revision: "2" },
    f.creator.signingKey.privateKey,
  );
  const ended = await verifyCreationOrigin(
    { ...f.origin, access: closed },
    () => f.authorityKey.publicKey,
  );
  expect(creationRules(ended).some((rule) => rule.subject === "user:3")).toBe(
    false,
  );
  const { access, ...removed } = ended;
  expect(creationRules(removed).some((rule) => rule.subject === "user:3")).toBe(
    false,
  );
  await expect(
    verifyCreationOrigin(
      { ...f.origin, access: { ...closed, active: true } },
      () => f.authorityKey.publicKey,
    ),
  ).rejects.toThrow();
});

test("a later certified reader needs both a root intent and the authenticated active booking state", async () => {
  const f = await creationFixture("tool-tracking");
  const intent = activeBookingReadScope(f.origin.scope);
  const permissions = {
    tenant: "test",
    version: "1",
    rules: [
      {
        subject: "user:3",
        scope: intent,
        facet: "master-data" as const,
        actions: ["read" as const],
        effect: "allow" as const,
      },
    ],
  };
  const allowed = (origin: typeof f.origin, source: Policy = permissions) =>
    compilePolicy(
      {
        ...source,
        rules: [...source.rules, ...creationRules(origin, source)],
      },
      ["user:3"],
    );
  expect(allowed(f.origin).allows(f.origin.scope, "master-data", "read")).toBe(
    false,
  );
  expect(
    compilePolicy(permissions, ["user:3"]).allows(
      f.origin.scope,
      "master-data",
      "read",
    ),
  ).toBe(false);
  await expect(creationAssignmentBinding(f.origin)).rejects.toThrow();
  const access = await signResourceAccess(
    {
      tenant: "test",
      resource: f.origin.scope,
      object: `${f.origin.scope}:master-data:record`,
      generation: "1",
      revision: "7",
      binding: await creationResourceBinding(f.origin),
      active: true,
      packetSignature: base64(new Uint8Array(SIGNATURE_BYTES)),
      author: f.origin.capability.creator,
    },
    f.creator.signingKey.privateKey,
  );
  const verified = await verifyCreationOrigin(
    { ...f.origin, access },
    () => f.authorityKey.publicKey,
  );
  expect(() =>
    creationRules(verified, { ...permissions, tenant: "other" }),
  ).toThrow();
  expect(allowed(verified).allows(f.origin.scope, "master-data", "read")).toBe(
    true,
  );
  for (const action of ["create", "update", "delete", "grant"] as const) {
    expect(
      allowed(verified).allows(f.origin.scope, "master-data", action),
    ).toBe(false);
  }
  expect(allowed(verified).allows(f.origin.scope, "procurement", "read")).toBe(
    false,
  );
  const ended = await verifyCreationOrigin(
    {
      ...f.origin,
      access: await signResourceAccess(
        { ...access, active: false, revision: "8" },
        f.creator.signingKey.privateKey,
      ),
    },
    () => f.authorityKey.publicKey,
  );
  expect(allowed(ended).allows(f.origin.scope, "master-data", "read")).toBe(
    false,
  );
  for (const scope of [intent, f.origin.scope]) {
    const denied = {
      ...permissions,
      rules: [
        ...permissions.rules,
        { ...permissions.rules[0]!, scope, effect: "deny" as const },
      ],
    };
    expect(
      allowed(verified, denied).allows(f.origin.scope, "master-data", "read"),
    ).toBe(false);
  }
  await expect(
    verifyCreationOrigin(
      { ...f.origin, access: { ...access, active: false } },
      () => f.authorityKey.publicKey,
    ),
  ).rejects.toThrow();
});

test("an assignee can open the independently wrapped booking key", async () => {
  const f = await fixture();
  const box = f.made.definition.envelopes.find(
    (box) => box.recipient === "user:3",
  )!;
  const raw = await openBox(
    box,
    {
      tenant: "test",
      purpose: "area-key",
      object: f.origin.id,
      generation: "1",
      recipient: "user:3",
      author: box.author,
    },
    f.recipient.encryptionKey.privateKey,
    f.creator.signingKey.publicKey,
  );
  try {
    expect(
      new TextDecoder().decode(
        await decryptObject(
          f.object,
          f.context,
          await areaKey(raw),
          f.creator.signingKey.publicKey,
        ),
      ),
    ).toBe("Private assigned booking");
  } finally {
    raw.fill(0);
  }
});

test("assignment proofs cannot grant prices or unrelated resource access", async () => {
  const f = await fixture();
  for (const changed of [
    {
      ...f.origin,
      facet: "procurement" as const,
      id: `${f.origin.scope}:procurement`,
    },
    { ...f.origin, assignee: { ...f.assignee, tenant: "another" } },
    { ...f.origin, assignee: { ...f.assignee, generation: "2" } },
    { ...f.origin, assignee: f.origin.capability.creator },
  ])
    await expect(
      createOrigin(changed, f.creator.signingKey.privateKey),
    ).rejects.toThrow();
  const other = await creationFixture("project");
  await expect(
    createOrigin(
      { ...other.origin, assignee: f.assignee },
      other.creator.signingKey.privateKey,
    ),
  ).rejects.toThrow();
});
