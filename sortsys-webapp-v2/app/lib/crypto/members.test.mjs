import { afterEach, expect, test } from "bun:test";
import { createClient } from "@sortsys/v2-client";
import superjson from "superjson";
import {
  base64,
  createAccountVault,
  createIdentity,
  createTenantSetup,
  importSigningKey,
  sign,
  SIGNATURE_BYTES,
  verify,
} from "@sortsys/zerotrust/sortsys";
import {
  administratorContext,
  administratorPolicyContext,
} from "./administration";
import {
  createMemberAccount,
  decodeMemberStatus,
  memberCreationFrame,
  memberStateAfter,
  memberLifecycle,
  memberChangeFrame,
} from "./members";
import { acceptVault, lockCryptoSession } from "./session";
import { reserveBackupMembers } from "../backups/members";
import { newPersonnelProfile } from "../data/personnelData";
import { timestampMicros } from "../data/timestamps";

afterEach(() => lockCryptoSession());
const PHRASE =
  "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon art";
async function fixture() {
  const identity = await createIdentity(),
    { setup } = await createTenantSetup("test", "user:1", identity, PHRASE, {
      scopes: [],
    });
  const exportKey = base64(crypto.getRandomValues(new Uint8Array(64))),
    vault = await createAccountVault(exportKey, "test", "user:1", identity, {
      recoveryGeneration: "1",
      recoverySigningKey: setup.authority.recoverySigningKey,
    });
  await acceptVault(exportKey, vault, "owner", false);
  let saved = null,
    change = null,
    permissions = setup.policy;
  const calls = [],
    client = {
      loggedIn: () => true,
      async query(path) {
        calls.push(path);
        if (path === "auth.sessionInfo")
          return [
            {
              user: { id: "1", username: "owner", locale: "en" },
              roles: [":admin"],
            },
            null,
          ];
        if (path === "zerotrust.trust.history")
          return [
            {
              authorities: [{ certificate: setup.authority, transition: null }],
              identities: [setup.owner],
            },
            null,
          ];
        if (path === "zerotrust.status") return [{ profile: setup }, null];
        if (path === "zerotrust.members.creation")
          return saved ? [saved, null] : [null, new Error("No reservation")];
        if (path === "zerotrust.policy.get") return [permissions, null];
        if (path === "zerotrust.members.status")
          return [
            {
              id: "4",
              username: "anna.muster",
              version: base64(new Uint8Array(32)),
              atMicros: timestampMicros(
                "2026-11-12T02:00:00.123456Z",
              ).toString(),
              deactivatedMicros: null,
              archivedMicros: null,
              deletedMicros: null,
            },
            null,
          ];
        if (path === "zerotrust.members.changeReceipt") return [change, null];
        throw new Error("Unexpected query " + path);
      },
      async mutate(path, input) {
        calls.push(path);
        saved = {
          creation: input,
          createdAt: new Date("2026-11-12T01:00:00Z"),
        };
        return [{ success: true }, null];
      },
    };
  return {
    client,
    calls,
    identity,
    setup,
    get: () => saved,
    set: (value) => {
      saved = value;
    },
    setChange: (value) => {
      change = value;
    },
    setPolicy: (value) => {
      permissions = value;
    },
  };
}

test("backup members confirm each bounded reservation page before writing another", async () => {
  const { client } = await fixture();
  const day = "2026-11-12T01:00:00.000000Z";
  const ids = Array.from({ length: 11 }, (_, index) => (index + 1).toString(32));
  const rows = ids.map((id) =>
    newPersonnelProfile(id, `person_${id}`, day, null, "en").values,
  );
  const database = { query: async () => ({ rows }) };
  const saved = new Map();
  const missing = { data: { httpCode: 404 } };
  const originalQuery = client.query;
  let active = 0;
  let peak = 0;
  const awaitingReadback = new Set();
  const writes = [];
  let loseReply = true;
  let omitReadback = null;

  client.query = async (path, input, options) => {
    if (path !== "zerotrust.members.creation") return originalQuery(path);

    expect(options.strategy).toBe("network-only");
    expect(input.id).not.toBe("1");
    active++;
    peak = Math.max(peak, active);
    await Promise.resolve();
    active--;
    awaitingReadback.delete(input.id);
    const creation = input.id === omitReadback ? undefined : saved.get(input.id);
    return creation ? [{ creation, createdAt: new Date(day) }, null] : [null, missing];
  };
  client.mutate = async (path, { members }) => {
    expect(path).toBe("zerotrust.members.reserveInitial");
    expect(active).toBe(0);
    expect(awaitingReadback.size).toBe(0);
    writes.push(members.map(({ id }) => id));
    for (const request of members) {
      awaitingReadback.add(request.id);
      saved.set(request.id, request);
    }
    if (loseReply) {
      loseReply = false;
      throw new Error("Lost acknowledgement after commit");
    }
    return [{ success: true }, null];
  };
  const signal = new AbortController().signal;
  const reserve = () => reserveBackupMembers(client, database, "1", "backup:test", signal);

  await reserve();
  expect(peak).toBe(8);
  expect(awaitingReadback.size).toBe(0);
  const expectedWrites = [ids.slice(1, 9), ids.slice(9)];
  expect(writes).toEqual(expectedWrites);
  expect(saved.get("2").source).toEqual({
    context: "backup:test",
    locale: "en",
    createdMicros: timestampMicros(day).toString(),
    modifiedMicros: timestampMicros(day).toString(),
    deactivatedMicros: null,
    archivedMicros: null,
  });

  await reserve();
  expect(writes).toEqual(expectedWrites);

  const member = saved.get("2");
  saved.set("2", { ...member, proof: base64(new Uint8Array(64)) });
  saved.delete("3");
  await expect(reserve()).rejects.toThrow();
  expect(writes).toEqual(expectedWrites);

  saved.clear();
  omitReadback = "2";
  await expect(reserve()).rejects.toThrow();
  expect(writes).toEqual([...expectedWrites, expectedWrites[0]]);
  expect(awaitingReadback.size).toBe(0);
});

test("technical account creation confirms exact signed reservations after positive and lost replies", async () => {
  const { client, get } = await fixture(),
    signal = new AbortController().signal;
  expect(
    (await createMemberAccount(client, "4", "anna.muster", signal)).id,
  ).toBe("4");
  expect(
    (await createMemberAccount(client, "4", "anna.muster", signal)).locale,
  ).toBe("de");
  expect(Object.keys(get().creation).sort()).toEqual([
    "author",
    "generation",
    "id",
    "proof",
    "tenant",
    "username",
  ]);
  const mutate = client.mutate;
  client.mutate = async (...args) => {
    await mutate(...args);
    return [null, new Error("Lost reply")];
  };
  expect(
    (await createMemberAccount(client, "5", "max.muster", signal)).username,
  ).toBe("max.muster");
});
test("false account creation acknowledgements and substituted reservations are rejected", async () => {
  const data = await fixture(),
    signal = new AbortController().signal;
  data.client.mutate = async () => [{ success: true }, null];
  await expect(
    createMemberAccount(data.client, "4", "anna.muster", signal),
  ).rejects.toThrow();
  data.client.mutate = async (_, input) => {
    data.set({
      creation: { ...input, username: "other.person" },
      createdAt: new Date(),
    });
    return [{ success: true }, null];
  };
  await expect(
    createMemberAccount(data.client, "4", "anna.muster", signal),
  ).rejects.toThrow();
});
test("administration rejects a substituted actor even with a technical administrator role", async () => {
  const { client, calls } = await fixture(),
    query = client.query;
  client.query = (path) =>
    path === "auth.sessionInfo"
      ? Promise.resolve([
          { user: { id: "2", username: "owner" }, roles: [":admin"] },
          null,
        ])
      : query(path);
  await expect(
    administratorContext(client, new AbortController().signal),
  ).rejects.toThrow();
  expect(calls).not.toContain("zerotrust.status");
});

for (const [read, proofQuery] of [
  [administratorContext, "zerotrust.trust.history"],
  [administratorPolicyContext, "zerotrust.access.snapshot"],
]) {
  test(`administration requests ${proofQuery} and the profile in one authenticated batch`, async () => {
    const { client: fixtureClient, setup } = await fixture();
    const requests = [];
    const client = createClient("https://api.example.test", "admin-batching", {
      cacheable: () => false,
      async fetch(input, options) {
        const paths = new URL(input).pathname.slice(1).split(",");
        requests.push([...paths].sort());
        expect(new Headers(options.headers).get("authorization")).toBe(
          "Bearer admin-session",
        );
        const results = await Promise.all(
          paths.map(async (path) => {
            if (path !== "zerotrust.access.snapshot") {
              const [result] = await fixtureClient.query(path);
              return { result: { data: superjson.serialize(result) } };
            }
            const [history] = await fixtureClient.query("zerotrust.trust.history");
            return {
              result: {
                data: superjson.serialize({
                  subject: setup.owner.user,
                  username: "owner",
                  history,
                  policy: setup.policy,
                  domains: [],
                  origins: [],
                  snapshot: "access-snapshot",
                  after: null,
                  unchanged: false,
                }),
              },
            };
          }),
        );
        return Response.json(results);
      },
    });
    client.setToken("admin-session");
    const context = await read(client, new AbortController().signal);
    expect(context.history.current.signature).toBe(setup.authority.signature);

    const challenge = new TextEncoder().encode("administration test");
    const signature = await sign(context.authority, challenge);
    const authorityKey = await importSigningKey(setup.authority.authoritySigningKey);
    await expect(
      verify(authorityKey, signature, challenge),
    ).resolves.toBeUndefined();

    expect(requests).toEqual([
      ["auth.sessionInfo"],
      [proofQuery, "zerotrust.status"].sort(),
    ]);
  });
}

test("administration rejects a different signed profile with the same recovery key", async () => {
  const { client, identity, setup } = await fixture();
  const { setup: anotherProfile } = await createTenantSetup(
    "test",
    "user:1",
    identity,
    PHRASE,
    { scopes: [] },
  );
  expect(anotherProfile.authority.recoverySigningKey).toBe(
    setup.authority.recoverySigningKey,
  );
  expect(anotherProfile.authority.signature).not.toBe(setup.authority.signature);
  const query = client.query;
  client.query = async (path) =>
    path === "zerotrust.status"
      ? [{ profile: anotherProfile }, null]
      : query(path);
  await expect(
    administratorContext(client, new AbortController().signal),
  ).rejects.toThrow();
});
test("account reservation frames reject ambiguous usernames and noncanonical identifiers", () => {
  const value = {
    tenant: "test",
    generation: "1",
    author: "user:1",
    id: "4",
    username: "anna.muster",
  };
  expect(memberCreationFrame(value)).toBeInstanceOf(Uint8Array);
  for (const username of [
    "",
    "Anna",
    ".anna",
    "anna.",
    "anna..muster",
    "a/b",
    "a".repeat(64),
  ])
    expect(() => memberCreationFrame({ ...value, username })).toThrow();
  for (const id of ["0", "04", "-1"])
    expect(() => memberCreationFrame({ ...value, id })).toThrow();
});

test("lifecycle transitions preserve deactivation when unarchiving and reject active archives", () => {
  const current = {
    id: "4",
    version: "test",
    at: "2026-11-12T02:00:00.123456Z",
    deactivatedAt: null,
    archivedAt: null,
    deletedAt: null,
  };
  expect(memberStateAfter(current, "deactivate")).toEqual({
    deactivated_at: current.at,
    archived_at: null,
  });
  expect(() => memberStateAfter(current, "archive")).toThrow();
  const inactive = { ...current, deactivatedAt: "2026-11-12T01:00:00.654321Z" };
  expect(memberStateAfter(inactive, "archive")).toEqual({
    deactivated_at: inactive.deactivatedAt,
    archived_at: inactive.at,
  });
  expect(
    memberStateAfter({ ...inactive, archivedAt: inactive.at }, "unarchive"),
  ).toEqual({ deactivated_at: inactive.deactivatedAt, archived_at: null });
  expect(
    memberStateAfter({ ...inactive, archivedAt: inactive.at }, "activate"),
  ).toEqual({ deactivated_at: null, archived_at: null });
});

test("a stored change receipt cannot replace confirmation of the signed suspension", async () => {
  const data = await fixture(),
    controller = new AbortController();
  const control = await memberLifecycle(
    data.client,
    "4",
    "deactivate",
    controller.signal,
  );
  const publication = await control.publication({
    domain: "personnel:4:master-data",
    envelope: {
      object: "personnel:4:master-data:record",
      policyVersion: "1",
      signature: base64(new Uint8Array(SIGNATURE_BYTES)),
    },
  });
  data.setChange(publication.change);
  expect(await publication.verify()).toBe(false);
  data.setPolicy(publication.change.permissions);
  expect(await publication.verify()).toBe(true);
});

test("a terminal deletion needs the signed suspension and cannot be activated or renamed afterwards", async () => {
  const data = await fixture();
  const control = await memberLifecycle(
    data.client,
    "4",
    "delete",
    new AbortController().signal,
  );
  const packet = {
    domain: "personnel:4:master-data",
    envelope: {
      object: "personnel:4:master-data:record",
      policyVersion: "1",
      signature: base64(new Uint8Array(SIGNATURE_BYTES)),
    },
  };
  await expect(control.publication(packet)).rejects.toThrow();
  const publication = await control.publication(packet, {
    inventorySnapshot: base64(new Uint8Array(32)),
  });
  expect(publication.change.action).toBe("delete");
  expect(publication.change.permissions.suspended).toContain("user:4");
  data.setChange(publication.change);
  expect(await publication.verify()).toBe(false);
  data.setPolicy(publication.change.permissions);
  expect(await publication.verify()).toBe(true);
  const deleted = { ...control.status, deletedAt: control.status.at };
  for (const action of [
    "activate",
    "deactivate",
    "archive",
    "unarchive",
    "rename",
    "delete",
  ]) {
    expect(() => memberStateAfter(deleted, action)).toThrow();
  }
});

test("renaming binds a canonical login alias without changing the signed permission policy", async () => {
  const data = await fixture();
  const control = await memberLifecycle(
    data.client,
    "4",
    "rename",
    new AbortController().signal,
    "anna.updated",
  );
  expect(control.status.username).toBe("anna.muster");
  expect(control.unchanged).toBe(false);
  const publication = await control.publication({
    domain: "personnel:4:master-data",
    envelope: {
      object: "personnel:4:master-data:record",
      policyVersion: "1",
      signature: base64(new Uint8Array(SIGNATURE_BYTES)),
    },
  });
  expect(publication.change.username).toBe("anna.updated");
  expect(publication.change.permissions).toBeUndefined();
  expect(await publication.verify()).toBe(false);
  data.setChange(publication.change);
  expect(await publication.verify()).toBe(true);
  data.setChange({ ...publication.change, username: "anna.other" });
  expect(await publication.verify()).toBe(false);
  expect(() =>
    memberChangeFrame({ ...publication.change, username: ".invalid" }),
  ).toThrow();
  expect(() =>
    memberChangeFrame({ ...publication.change, username: undefined }),
  ).toThrow();
  expect(() =>
    memberChangeFrame({ ...publication.change, action: "archive" }),
  ).toThrow();
});

test("recovery aliases and ordinary names with hyphens remain editable", () => {
  const status = decodeMemberStatus({
    id: "4",
    username: "recovery-4",
    version: base64(new Uint8Array(32)),
    atMicros: "123456789",
    deactivatedMicros: null,
    archivedMicros: null,
    deletedMicros: null,
  });
  expect(status.username).toBe("recovery-4");
  expect(() =>
    memberCreationFrame({
      tenant: "test",
      generation: "1",
      author: "user:1",
      id: "4",
      username: "anna-muster",
    }),
  ).not.toThrow();
});
