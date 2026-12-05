import assert from "node:assert/strict";
import { RpcClientError, type Client } from "@sortsys/v2-client";
import { base64, sign } from "@sortsys/zerotrust/sortsys";
import { administratorContext } from "../app/lib/crypto/administration";
import { readInitializationSource } from "../app/lib/crypto/initializationSource";
import { memberCreationFrame } from "../app/lib/crypto/members";

export async function checkReservationRollback(
  owner: Client,
  peer: Client,
  signal: AbortSignal,
) {
  const state = await readInitializationSource(owner, signal);
  assert.ok(state?.source);
  const context = state.context;
  const admin = await administratorContext(owner, signal);

  async function initialMember(id: string, username: string) {
    const draft = {
      tenant: admin.account.tenant,
      generation: admin.history.current.generation,
      author: `user:${admin.session.user.id}`,
      id,
      username,
      source: {
        context,
        locale: "de",
        createdMicros: "0",
        modifiedMicros: "0",
        deactivatedMicros: null,
        archivedMicros: null,
      },
    };
    const proof = await sign(admin.authority, memberCreationFrame(draft));
    return { ...draft, proof };
  }

  const first = await initialMember("7vvv", "transaction.first");
  const second = await initialMember("7vvu", "transaction.second");
  const conflict = await initialMember(second.id, admin.session.user.username);
  const invalidSignature = { ...second, proof: base64(new Uint8Array(64)) };

  for (const [last, expected] of [
    [conflict, "CONFLICT"],
    [invalidSignature, "BAD_REQUEST"],
  ] as const) {
    const [, failure] = await owner.mutate("zerotrust.members.reserveInitial", {
      members: [first, last],
    });
    assert.ok(failure instanceof RpcClientError);
    assert.equal(failure.code, expected);

    const [created, missing] = await peer.query(
      "zerotrust.members.creation",
      { id: first.id },
      { strategy: "network-only" },
    );
    assert.equal(created, null, "A failed reservation page must not publish its first member");
    assert.ok(missing instanceof RpcClientError);
    assert.equal(missing.code, "NOT_FOUND");
  }

  return [first, second];
}

export async function checkReservationsClosed(
  client: Client,
  members: Awaited<ReturnType<typeof checkReservationRollback>>,
) {
  const [, failure] = await client.mutate("zerotrust.members.reserveInitial", { members });
  assert.ok(failure instanceof RpcClientError);
  assert.equal(failure.code, "FORBIDDEN");
}
