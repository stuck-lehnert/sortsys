import type { Client, MutateInput } from "@sortsys/v2-client";
import { arrayBatches, mapConcurrent } from "@sortsys/zerotrust";
import {
  digest,
  InvalidProtectedData,
  sign,
  verify,
} from "@sortsys/zerotrust/sortsys";
import { administratorContext } from "../crypto/administration";
import { memberCreationFrame } from "../crypto/members";
import { readBusinessRows, type BusinessDatabase } from "../data/database";
import { publicId } from "../data/products";
import { required } from "../data/protectedObjects";
import { timestampMicros } from "../data/timestamps";

const RESERVATION_PAGE_SIZE = 8;
type Creation = MutateInput<"zerotrust.members.create">;

/** Keep source identifiers and lifecycle state, with no old credentials or
 * grants. Each person still needs a new invitation before they can sign in. */
export async function reserveBackupMembers(
  client: Client,
  database: BusinessDatabase,
  sourceOwner: string,
  context: string,
  signal: AbortSignal,
) {
  const admin = await administratorContext(client, signal);
  const users = await readBusinessRows(database, "users");
  if (!users.some((user) => publicId(user.values.id) === sourceOwner))
    throw new InvalidProtectedData();

  const members = users.flatMap(({ values }) => {
    const id = publicId(values.id);
    return id === sourceOwner ? [] : [{ id, values }];
  });

  function lookup(id: string) {
    admin.live();
    return client.query(
      "zerotrust.members.creation",
      { id },
      { strategy: "network-only" },
    );
  }

  // Each page uses one initial-state CAS. Confirm the entire page before
  // opening another one; a positive response alone does not prove adoption.
  for (const pageMembers of arrayBatches(members, RESERVATION_PAGE_SIZE)) {
    const page = pageMembers.map(draft);
    const existing = await mapConcurrent(page, RESERVATION_PAGE_SIZE, ({ id }) =>
      lookup(id),
    );

    const missing: typeof page = [];
    for (const [index, member] of page.entries()) {
      const [previous, error] = existing[index]!;
      admin.live();
      if (
        error &&
        (!("data" in error) ||
          (error.data as { httpCode?: unknown } | null)?.httpCode !== 404)
      ) {
        throw error;
      }

      if (previous) {
        const saved = previous.creation;
        await confirm(saved, {
          ...member,
          author: saved.author,
          generation: saved.generation,
        });
      } else {
        missing.push(member);
      }
    }
    if (!missing.length) continue;

    const requests = await mapConcurrent(
      missing,
      RESERVATION_PAGE_SIZE,
      async (member) => ({
        ...member,
        proof: await sign(admin.authority, memberCreationFrame(member)),
      }),
    );

    admin.live();
    let failure: unknown;
    try {
      [, failure] = await client.mutate("zerotrust.members.reserveInitial", {
        members: requests,
      });
    } catch (error) {
      failure = error;
    }

    await mapConcurrent(requests, RESERVATION_PAGE_SIZE, async (request) => {
      const { creation } = await required(lookup(request.id)).catch((error) => {
        throw failure ?? error;
      });
      admin.live();
      if (creation.proof !== request.proof) throw new InvalidProtectedData();
      await confirm(creation, request);
    });
  }

  function draft(
    { id, values: value }: (typeof members)[number],
  ): Omit<Creation, "proof"> {
    if (
      typeof value.username !== "string" ||
      !["de", "en"].includes(String(value.ui_locale))
    )
      throw new InvalidProtectedData();
    const source = {
      context,
      locale: value.ui_locale as "de" | "en",
      createdMicros: timestampMicros(String(value.created_at)).toString(),
      modifiedMicros: timestampMicros(String(value.modified_at)).toString(),
      deactivatedMicros:
        value.deactivated_at === null
          ? null
          : timestampMicros(String(value.deactivated_at)).toString(),
      archivedMicros:
        value.archived_at === null
          ? null
          : timestampMicros(String(value.archived_at)).toString(),
    };

    return {
      tenant: admin.account.tenant,
      generation: admin.history.current.generation,
      author: `user:${admin.session.user.id}`,
      id,
      username: value.username,
      source,
    };
  }

  async function confirm(saved: Creation, expected: Omit<Creation, "proof">) {
    admin.live();
    const frame = memberCreationFrame(saved);
    if ((await digest(frame)) !== (await digest(memberCreationFrame(expected)))) {
      throw new InvalidProtectedData();
    }

    await verify(admin.history.authority(saved.generation), saved.proof, frame);
    admin.live();
  }
}
