import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { createClient, RpcClientError, type Client, type MutateInput } from "@sortsys/v2-client";
import { InvalidProtectedData } from "@sortsys/zerotrust/sortsys";
import { patchAccessRules } from "../app/lib/crypto/accessProfiles";
import { administratorContext } from "../app/lib/crypto/administration";
import { initializeTenant } from "../app/lib/crypto/initializeTenant";
import {
  approveMemberInvitation,
  createMemberInvitation,
  signInMemberInvitation,
} from "../app/lib/crypto/invitations";
import { changeAreaActionAccesses } from "../app/lib/crypto/permissions";
import { publishVerifiedPolicy, readVerifiedPolicy } from "../app/lib/crypto/policy";
import {
  acceptVaultWithKey,
  lockCryptoSession,
  signIn,
  unlockedAccount,
} from "../app/lib/crypto/session";
import { commitOwner, prepareOwner, tenantSetupRequest } from "../app/lib/crypto/tenantSetup";
import { createBusinessClient } from "../app/lib/data/businessClient";
import { ciphertextReference } from "../app/lib/data/ciphertextReference";
import {
  COMMERCIAL_FACETS,
  commercialCollection,
  commercialMasterArea,
} from "../app/lib/data/commercialAreas";
import {
  reviewLegacyCommercialSelection,
  reviewReadableCommercialRelationships,
} from "../app/lib/data/commercialReview";
import {
  prepareOfferRetirement,
  submitOfferRetirement,
} from "../app/lib/data/commercialRetirement";
import { createProtectedOrganization } from "../app/lib/data/organization";
import { OFFER_LEDGER_COLLECTION } from "../app/lib/data/organizationData";
import { protectedLivePacket, required } from "../app/lib/data/protectedObjects";
import { duckDriver } from "../app/lib/data/testing/duckDriver.mjs";

function synchronizeReservations(counter: string) {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => {
    release = resolve;
  });

  const heads: string[] = [];
  const conflicts: boolean[] = [];
  let cancelled = false;

  return {
    wrap(client: Client): Client {
      let waiting = true;

      return {
        ...client,
        mutate: (async (path, input, options) => {
          if (waiting && path === "zerotrust.objects.batch") {
            const batch = input as MutateInput<"zerotrust.objects.batch">;
            if (batch.objects.some(({ envelope }) => envelope.object === counter)) {
              waiting = false;
              const head = batch.heads?.find(
                ({ domain }) => domain === OFFER_LEDGER_COLLECTION.domain,
              );
              assert.ok(head, "a reservation must include the ledger head");

              heads.push(head.sequence);
              if (heads.length === 2) release();
              await ready;
              assert.ok(!cancelled && heads.length === 2, "both writers must reach the CAS");
              assert.equal(heads[0], heads[1], "both reservations must use the same ledger revision");

              const result = await client.mutate("zerotrust.objects.batch", batch, options);
              const error = result[1];
              conflicts.push(error instanceof RpcClientError && error.code === "CONFLICT");
              return result;
            }
          }

          return client.mutate(path, input, options);
        }) as Client["mutate"],
      };
    },
    verify() {
      assert.equal(conflicts.length, 2);
      assert.equal(conflicts.filter(Boolean).length, 1, "one stale reservation must retry");
    },
    cancel() {
      cancelled = true;
      release();
    },
  };
}

async function exerciseNativeOfferNumbering(owner: Client, peer: Client) {
  const shutdown = new AbortController();
  const settings = createProtectedOrganization(owner, shutdown.signal, duckDriver);
  const startNumber = "9007199254741000";
  const counter = `${OFFER_LEDGER_COLLECTION.prefix}counter:global`;
  let rejectWrite = true;
  let publishLegacy = false;
  let failedCase: string | undefined;

  const rejectingOwner: Client = {
    ...owner,
    mutate: ((path, input, options) => {
      if (rejectWrite && path === "zerotrust.objects.batch") {
        const batch = input as MutateInput<"zerotrust.objects.batch">;

        if (batch.objects.some((packet) => packet.envelope.object === counter)) {
          const commercial = batch.objects.find(({ envelope }) =>
            envelope.scope.startsWith("commercial:") && envelope.facet === "master-data",
          );
          assert.ok(commercial, "the case must share the counter transaction");
          failedCase = commercial.envelope.scope.slice("commercial:".length);
          rejectWrite = false;

          const heads = batch.heads?.map((head) => head.domain === OFFER_LEDGER_COLLECTION.domain
            ? { ...head, sequence: String(BigInt(head.sequence) + 1n) }
            : head,
          );
          assert.ok(heads?.some((head) => head.domain === OFFER_LEDGER_COLLECTION.domain));
          return owner.mutate("zerotrust.objects.batch", { ...batch, heads }, options)
            .then(([result, error]) => {
              assert.equal(result, null);
              assert.ok(error instanceof RpcClientError);
              assert.equal(error.code, "CONFLICT");
              // Stop the client from retrying this particular test operation.
              return [null, new Error("Rejected offer batch")];
            });
        }
      }

      if (publishLegacy && path === "zerotrust.objects.batch") {
        const batch = input as MutateInput<"zerotrust.objects.batch">;
        if (batch.objects.some((packet) => packet.envelope.object === counter)) {
          publishLegacy = false;
          const legacy = batch.objects.map((packet) => {
            if (
              !packet.envelope.scope.startsWith("commercial:") ||
              packet.envelope.facet !== "master-data"
            ) return packet;

            const { commercialLinks, ...legacyPacket } = packet;
            assert.ok(commercialLinks, "the current writer must supply a proof");
            return legacyPacket;
          });

          return owner.mutate(
            "zerotrust.objects.batch", { ...batch, objects: legacy }, options,
          );
        }
      }

      return owner.mutate(path, input, options);
    }) as Client["mutate"],
  };
  const first = createBusinessClient(rejectingOwner, { productDriver: duckDriver });
  const second = createBusinessClient(peer, { productDriver: duckDriver });

  try {
    console.log("Offer numbering: configure sequential counter");
    const edit = await settings.edit("offerNumbering");
    await edit.save({ scheme: "sequential", startNumber });

    console.log("Offer numbering: reject stale write, then read on the second instance");
    const [failed, error] = await first.mutate("commercial.cases.create", {
      kind: "offer",
      title: "Offer number rollback",
      scopeItemIds: [],
    });
    assert.equal(failed, null);
    assert.match(error?.message ?? "", /Rejected offer batch/);
    assert.ok(failedCase);
    assert.equal((await second.query("commercial.cases.get", { id: failedCase }))[0], null);

    console.log("Offer numbering: publish a main offer with the legacy packet format");
    publishLegacy = true;
    const main = await required(first.mutate("commercial.cases.create", {
      kind: "offer",
      title: "Main offer numbering",
      scopeItemIds: [],
    }));
    assert.equal(publishLegacy, false);

    console.log("Offer relationships: review a legacy packet on the second instance and replay on the first");
    const scope = `commercial:${main.id}`;
    const domain = `${scope}:master-data`;
    const object = `${domain}:case`;
    const area = { domain, scope, facet: "master-data", prefix: object } as const;
    const readPacket = (client: Client) => required(client.query(
      "zerotrust.objects.get", { id: object }, { strategy: "network-only" },
    ));
    const beforeReview = await readPacket(owner);

    let rejectedStaleReview = false;
    const reviewPath = "zerotrust.commercial.reviewRelationships";
    const reviewingPeer: Client = {
      ...peer,
      mutate: (async (path, input, options) => {
        if (path === reviewPath) {
          const { proofs } = input as MutateInput<typeof reviewPath>;
          const [proof] = proofs;
          assert.ok(proof);

          const differentDigit = proof.reference[0] === "0" ? "1" : "0";
          const [result, error] = await peer.mutate(reviewPath, {
            proofs: [{ ...proof, reference: differentDigit + proof.reference.slice(1) }],
          });

          assert.equal(result, null);
          assert.ok(error instanceof RpcClientError);
          assert.equal(error.code, "CONFLICT");
          rejectedStaleReview = true;
        }

        return peer.mutate(path, input, options);
      }) as Client["mutate"],
    };
    await reviewLegacyCommercialSelection(reviewingPeer, area, [object], shutdown.signal);
    assert.equal(rejectedStaleReview, true);

    const progress: number[] = [];
    const reviewed = await reviewReadableCommercialRelationships(
      owner, shutdown.signal, (count) => progress.push(count),
    );
    assert.equal(reviewed, 1, "the inventory contains the one committed offer");
    assert.deepEqual(progress, [1]);
    assert.deepEqual(
      await readPacket(peer), beforeReview, "review leaves the encrypted revision unchanged",
    );

    console.log("Offer numbering: publish main and alternative offers concurrently");
    const race = synchronizeReservations(counter);
    const racingOwner = createBusinessClient(race.wrap(owner), { productDriver: duckDriver });
    const racingPeer = createBusinessClient(race.wrap(peer), { productDriver: duckDriver });
    const created = await Promise.all([
      required(racingOwner.mutate("commercial.cases.create", {
        kind: "offer",
        title: "Concurrent main offer numbering",
        scopeItemIds: [],
      })),
      required(racingPeer.mutate("commercial.cases.create", {
        kind: "alternative",
        parentCaseId: main.id,
        title: "Concurrent alternative numbering",
        scopeItemIds: [],
      })),
    ]).finally(() => {
      race.cancel();
      racingOwner.dispose();
      racingPeer.dispose();
    });
    race.verify();

    const original = await required(second.query("commercial.cases.get", { id: main.id }));
    const concurrent = await Promise.all(created.map(({ id }) =>
      required(second.query("commercial.cases.get", { id })),
    ));
    assert.equal(original.case.reference, startNumber);
    assert.deepEqual(concurrent.map(({ case: value }) => value.reference).sort(), [
      "9007199254741001",
      "9007199254741002",
    ]);
    console.log("Offer numbering verified over two API instances, including a rejected atomic batch.");
  } finally {
    shutdown.abort();
    first.dispose();
    second.dispose();
  }
}

async function exerciseRetirementAuthorization(
  owner: Client,
  member: Client,
  testSubmission: boolean,
) {
  const shutdown = new AbortController();
  const signal = shutdown.signal;
  const business = createBusinessClient(owner, { productDriver: duckDriver });
  const startNumber = "9007199254741000";
  const fresh = { strategy: "network-only" } as const;

  async function setStartNumber() {
    const settings = createProtectedOrganization(owner, signal, duckDriver);
    try {
      const edit = await settings.edit("offerNumbering");
      await edit.save({ scheme: "sequential", startNumber });
    } finally {
      settings.close();
    }
  }

  try {
    const title = "Offer retirement authorization";
    const listInput = { search: title, limit: 50n, offset: 0n };
    if (testSubmission) await setStartNumber();

    const offer = await required(business.mutate("commercial.cases.create", {
      title,
      kind: "offer",
      scopeItemIds: [],
    }));
    if (testSubmission) {
      const detail = await required(
        business.query("commercial.cases.get", { id: offer.id }, fresh),
      );
      assert.equal(detail.case.reference, startNumber);

      const rows = await required(business.query("commercial.cases.list", listInput, fresh));
      assert.ok(rows.some(({ id }) => id === offer.id));
    }

    const username = "offer.reviewer";
    const person = await required(business.mutate("users.create", {
      username,
      firstName: "Offer",
      lastName: "Reviewer",
    }));
    const ownerAccount = unlockedAccount();
    assert.ok(ownerAccount);

    const { link } = await createMemberInvitation(
      owner,
      { id: person.id, username },
      {
        catalogue: "none",
        customers: "none",
        contacts: "none",
        vendors: "none",
        prices: "none",
        assistant: false,
      },
      signal,
    );
    await signInMemberInvitation(
      member,
      link,
      "Disposable-offer-reviewer-2026!",
      signal,
    );
    const memberAccount = unlockedAccount();
    assert.ok(memberAccount);

    const unlock = (account: typeof ownerAccount) =>
      acceptVaultWithKey(account.dataKey, account.vault, account.username, false);
    await unlock(ownerAccount);
    await approveMemberInvitation(owner, link.invitation.id, signal, duckDriver);

    const subject = `user:${person.id}`;
    const master = commercialMasterArea(offer.id);
    const revokeArea = commercialCollection(offer.id, "billing");
    await changeAreaActionAccesses(
      owner,
      subject,
      COMMERCIAL_FACETS.map((facet) => ({
        area: commercialCollection(offer.id, facet),
        patch: { read: facet === "master-data", delete: facet !== "billing" },
      })),
      signal,
    );

    await unlock(memberAccount);
    const session = await required(member.query("auth.sessionInfo", undefined));
    assert.equal(session.user.id, person.id);
    assert.equal(session.roles.includes(":admin"), false);

    const original = await protectedLivePacket(member, master, signal);
    const reference = await ciphertextReference(original.object.envelope);
    const prepare = () => prepareOfferRetirement(member, offer.id, signal);
    await assert.rejects(prepare, InvalidProtectedData);

    const setBillingDelete = async (value: boolean) => {
      await unlock(ownerAccount);
      await changeAreaActionAccesses(
        owner,
        subject,
        [{ area: revokeArea, patch: { delete: value } }],
        signal,
      );
      await unlock(memberAccount);
    };

    await setBillingDelete(true);
    const prepared = await prepare();
    assert.equal(prepared.title, title);
    assert.deepEqual(
      [prepared.command.author, prepared.command.caseId, prepared.command.contentEpoch],
      [subject, offer.id, "0"],
    );
    assert.equal(prepared.command.expectedReference, reference);
    assert.ok(BigInt(prepared.command.policyVersion) > BigInt(original.policy.version));

    await setBillingDelete(false);
    const after = await protectedLivePacket(member, master, signal);
    assert.ok(BigInt(after.policy.version) > BigInt(prepared.command.policyVersion));
    assert.equal(await ciphertextReference(after.object.envelope), reference);
    await assert.rejects(prepare, InvalidProtectedData);

    if (!testSubmission) {
      console.log("Offer retirement: permissions checked across two APIs; no deletion sent");
      return;
    }

    const forbidden = (error: unknown) =>
      error instanceof RpcClientError && error.code === "FORBIDDEN";
    // Switching vaults in this fixture invalidates the browser's preparation.
    // Also send the original signed command to test the server's own decision.
    const submitSignedCommand = (proposal: typeof prepared) => required(
      member.mutate("zerotrust.commercial.removeOffer", proposal.command),
    );
    await assert.rejects(
      () => submitOfferRetirement(member, prepared),
      InvalidProtectedData,
    );
    await assert.rejects(() => submitSignedCommand(prepared), forbidden);

    const unchanged = await protectedLivePacket(member, master, signal);
    assert.equal(await ciphertextReference(unchanged.object.envelope), reference);
    console.log("Offer retirement: revocation before submission leaves the offer unchanged");

    await setBillingDelete(true);
    await assert.rejects(
      () => submitSignedCommand(prepared),
      (error: unknown) => error instanceof RpcClientError && error.code === "CONFLICT",
    );

    const current = await prepare();
    assert.equal((await submitOfferRetirement(member, current)).success, true);
    assert.equal((await submitOfferRetirement(member, current)).success, true);

    // The retired area is not openable for key provisioning. Revoke only the
    // delete grant in the signed policy; do not open or rotate its keys.
    await unlock(ownerAccount);
    const context = await administratorContext(owner, signal);
    const { permissions } = await readVerifiedPolicy(owner, context);
    await publishVerifiedPolicy(owner, context, {
      ...permissions,
      version: (BigInt(permissions.version) + 1n).toString(),
      rules: patchAccessRules(permissions.rules, subject, [
        { area: revokeArea, patch: { delete: false } },
      ]),
    });

    await unlock(memberAccount);
    await assert.rejects(() => submitSignedCommand(current), forbidden);
    await assert.rejects(() => protectedLivePacket(member, master, signal), InvalidProtectedData);
    console.log("Offer retirement: only the current authorization permits submission and replay");

    await unlock(ownerAccount);
    const deletedResult = await business.query("commercial.cases.get", { id: offer.id }, fresh);
    assert.equal(deletedResult[0], null);

    const remaining = await required(business.query("commercial.cases.list", listInput, fresh));
    assert.ok(remaining.every(({ id }) => id !== offer.id));

    await setStartNumber();
    const next = await required(business.mutate("commercial.cases.create", {
      title: "Next offer after retirement",
      kind: "offer",
      scopeItemIds: [],
    }));
    const nextDetail = await required(
      business.query("commercial.cases.get", { id: next.id }, fresh),
    );
    assert.equal(nextDetail.case.reference, String(BigInt(startNumber) + 1n));
    console.log("Offer retirement: removed from the offer list, original number remains reserved");
  } finally {
    shutdown.abort();
    business.dispose();
  }
}

assert.equal(process.env.SORTSYS_DISPOSABLE_AUTH_TEST, "1");
const [mode, , outputPath] = process.argv.slice(2);
const testSubmission = mode === "owner-offer-retirement-authorization";
assert.ok(
  mode === "owner-offer-numbering" || mode === "owner-offer-retirement-preparation" || testSubmission,
);
assert.ok(outputPath);

const endpoints: unknown = JSON.parse(process.env.SORTSYS_AUTH_TEST_ENDPOINTS ?? "null");
assert.ok(Array.isArray(endpoints) && endpoints.length === 2);
assert.notEqual(endpoints[0], endpoints[1]);
for (const endpoint of endpoints) {
  const url = new URL(endpoint);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.protocol, "http:");
  assert.equal(url.href, `${url.origin}/`);
}

const operator = createClient(endpoints[0], "offer-numbering-operator");
const owner = createClient(endpoints[0], "offer-numbering-owner");
const peer = createClient(endpoints[1], "offer-numbering-peer");
try {
  console.log("Offer numbering: create disposable tenant and sign in on both instances");
  const login = await required(operator.mutate("admin.login", {
    tenant: null,
    password: "Disposable-operator-password-2026!",
  }));
  operator.setToken(login.token);

  const tenant = "offer-numbering-test";
  const setup = await tenantSetupRequest(tenant);
  await required(operator.mutate("admin.tenants.create", setup.request));

  const username = "builder";
  const password = "Only-owner-knows-this-password-2026!";
  const draft = await prepareOwner(owner, setup.link, username, password);
  await commitOwner(owner, draft);
  await initializeTenant(owner, new AbortController().signal, duckDriver);
  if (mode === "owner-offer-retirement-preparation" || testSubmission) {
    await exerciseRetirementAuthorization(owner, peer, testSubmission);
  } else {
    await signIn(peer, { tenant, username, password });
    await exerciseNativeOfferNumbering(owner, peer);
  }
  await writeFile(outputPath, JSON.stringify({ success: true }));
} finally {
  await lockCryptoSession();
  operator.setToken(null);
  owner.setToken(null);
  peer.setToken(null);
}
