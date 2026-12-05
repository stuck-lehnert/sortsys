import assert from "node:assert/strict";
import { RpcClientError, type Client } from "@sortsys/v2-client";
import { base64, InvalidProtectedData, randomSecret } from "@sortsys/zerotrust/sortsys";
import {
  activatePreparedContent,
  approvePreparedContent,
  inspectPreparedContent,
} from "../app/lib/backups/contentRestore";
import { administratorContext } from "../app/lib/crypto/administration";
import { commercialCollection } from "../app/lib/data/commercialAreas";
import { reviewCommercialLinks } from "../app/lib/data/commercialCaseLinks";
import {
  prepareOfferRetirement,
  setOwnOfferRetirement,
  submitOfferRetirement,
} from "../app/lib/data/commercialRetirement";
import { protectedLivePacket, required } from "../app/lib/data/protectedObjects";
import {
  changeStoredCaseTitle,
  preparedReadView,
} from "./lib/commercialRestoreFixture";

const networkOnly = { strategy: "network-only" } as const;
export type RaceOrder = "activation-first" | "retirement-first";
type RaceFixture = { order: RaceOrder; ownerTransport: Client; peerTransport: Client };

function isConflict(error: unknown) {
  return error instanceof RpcClientError && error.code === "CONFLICT";
}

export async function exerciseCommercialRestore(
  owner: Client,
  peer: Client,
  operator: Client,
  tenant: string,
  race?: RaceFixture,
) {
  const signal = new AbortController().signal;
  const originalTitle = "Angebot vor der Sicherung";
  const revisedTitle = "Angebot nach der Sicherung";
  const offer = await required(
    owner.mutate("commercial.cases.create", {
      title: originalTitle,
      kind: "offer",
      scopeItemIds: [],
    }),
  );
  const readOffer = (client = peer) => required(
    client.query("commercial.cases.get", { id: offer.id }, networkOnly),
  );
  const registered = await readOffer();
  assert.equal(registered.canRetire, false);

  let headInput: { scope: string; id: string } | undefined;
  if (race?.order === "retirement-first") {
    const { gaebWorkflowXml } = await import("./test-live-gaeb-workflows");
    const document = await required(owner.mutate("commercial.documents.create", {
      caseId: offer.id,
      purpose: "inquiry",
      fileName: "Leistungsumfang.x83",
      xml: gaebWorkflowXml("83"),
      readOnly: false,
    }));

    headInput = { scope: `commercial:${offer.id}`, id: document.id };
    const head = await required(peer.query("zerotrust.documents.get", headInput, networkOnly));
    assert.equal(head.id, document.id);
  }

  if (race) {
    // A creation origin alone does not authorize retirement.
    await assert.rejects(
      () => prepareOfferRetirement(owner, offer.id, signal),
      InvalidProtectedData,
    );
    await setOwnOfferRetirement(owner, offer.id, true, signal);
    assert.equal((await readOffer(owner)).canRetire, true);
    console.log("Commercial restore: the owner's explicit grant enables retirement");
  }

  const area = commercialCollection(offer.id, "master-data");
  const selection = { ...area, prefix: `${area.prefix}case` };
  const saved = await changeStoredCaseTitle(
    owner, offer.id, originalTitle, originalTitle, true,
  );
  const snapshot = await required(
    operator.mutate("admin.storage.snapshots.create", {
      tenant,
      operation: base64(randomSecret()),
    }),
  );
  assert.ok(snapshot.bytes);
  console.log("Commercial restore: snapshot contains a legacy offer");

  const revised = await changeStoredCaseTitle(owner, offer.id, originalTitle, revisedTitle);
  const input = { snapshotOperation: snapshot.id, operation: crypto.randomUUID() };
  const prepared = await required(owner.mutate("zerotrust.content.prepare", input));
  assert.equal(prepared.number, "1");
  assert.deepEqual(
    await required(peer.mutate("zerotrust.content.prepare", input)),
    prepared,
  );
  const active = await protectedLivePacket(peer, selection, signal);
  assert.deepEqual(active.object.envelope, revised);
  console.log("Commercial restore: peer sees the ready copy without publishing it");

  const proposal = await approvePreparedContent(peer, prepared, signal);
  const { operation, approval } = proposal;
  const view = { operation, approval };
  const preview = await preparedReadView(peer, view, signal);
  const [legacy] = await preview.read(selection);
  assert.ok(legacy);
  assert.deepEqual(legacy.envelope, saved);

  const { authority } = await administratorContext(peer, signal);
  const proof = await reviewCommercialLinks(legacy, authority);
  assert.ok(proof);
  const [wrongView, denied] = await peer.mutate(
    "zerotrust.commercial.reviewRelationships",
    { proofs: [proof], prepared: { ...view, operation: crypto.randomUUID() } },
  );
  assert.equal(wrongView, null);
  assert.ok(denied instanceof RpcClientError);
  assert.equal(denied.code, "CONFLICT");

  const reviewInput = { proofs: [proof], prepared: view };
  const recorded = await required(
    peer.mutate("zerotrust.commercial.reviewRelationships", reviewInput),
  );
  assert.equal(recorded.success, true);
  assert.deepEqual(
    await required(owner.mutate("zerotrust.commercial.reviewRelationships", reviewInput)),
    recorded,
  );

  const reviewed = await preparedReadView(owner, view, signal);
  assert.deepEqual((await reviewed.read(selection))[0]?.envelope, saved);
  const stillActive = await protectedLivePacket(owner, selection, signal);
  assert.deepEqual(stillActive.object.envelope, revised);
  console.log("Commercial restore: relationship review and peer replay leave both packets unchanged");

  const report = await inspectPreparedContent(peer, proposal, signal);
  const activation = { ...proposal, review: report.review };
  const retirement = race
    ? await prepareOfferRetirement(owner, offer.id, signal)
    : undefined;
  if (retirement) {
    assert.equal(retirement.title, revisedTitle);
    assert.equal(retirement.command.contentEpoch, "0");
  }

  if (race?.order === "retirement-first") {
    assert.ok(retirement);
    assert.ok(headInput);
    assert.equal((await submitOfferRetirement(race.ownerTransport, retirement)).success, true);

    await assert.rejects(
      () => activatePreparedContent(peer, activation, signal),
      isConflict,
    );
    await assert.rejects(
      () => protectedLivePacket(peer, selection, signal),
      InvalidProtectedData,
    );

    const [head, headError] = await peer.query("zerotrust.documents.get", headInput, networkOnly);
    assert.equal(headError, null);
    assert.equal(head, null);
    await assert.rejects(
      () => required(peer.query("zerotrust.documents.history", {
        ...headInput!,
        before: "2",
      }, networkOnly)),
      (error: unknown) => error instanceof RpcClientError && error.code === "FORBIDDEN",
    );

    assert.equal((await submitOfferRetirement(race.peerTransport, retirement)).success, true);
    console.log("Commercial restore: a signed activation cannot resurrect the retired packet");
    return;
  }

  await activatePreparedContent(owner, activation, signal);
  await activatePreparedContent(peer, activation, signal);

  if (race && retirement) {
    await assert.rejects(
      () => submitOfferRetirement(race.peerTransport, retirement),
      isConflict,
    );
    console.log("Commercial restore: a signed retirement cannot remove the newly active view");
  }

  const restored = await protectedLivePacket(peer, selection, signal);
  assert.equal(restored.contentEpoch, prepared.number);
  assert.deepEqual(restored.object.envelope, saved);

  const detail = await readOffer();
  assert.equal(detail.case.title, originalTitle);
  assert.equal(detail.case.reference, registered.case.reference);
  console.log("Commercial restore: activated legacy offer visible on the peer");
}
