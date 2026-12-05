import assert from "node:assert/strict";
import type { Client } from "@sortsys/v2-client";
import type { inspectPreparedContent } from "../../app/lib/backups/contentRestore";
import { commercialCollection } from "../../app/lib/data/commercialAreas";
import { commercialFacetPayload } from "../../app/lib/data/commercialData";
import {
  protectedCollection,
  protectedReadView,
  required,
} from "../../app/lib/data/protectedObjects";

export async function changeStoredCaseTitle(
  owner: Client,
  id: string,
  previous: string,
  next: string,
  legacy = false,
) {
  const area = commercialCollection(id, "master-data");
  const key = `${area.prefix}case`;
  const collection = await protectedCollection(
    owner,
    area,
    new AbortController().signal,
  );
  try {
    const [saved] = await collection.read(key);
    assert.ok(saved);
    const value = commercialFacetPayload(saved.value, id, "master-data");
    const row = value.rows.find((entry) => entry.table === "commercial_cases");
    assert.ok(row);
    assert.equal(row.values.title, previous);

    row.values.title = next;
    const packet = await collection.packet(key, value, saved.envelope);
    if (legacy) {
      const { commercialLinks, ...legacyPacket } = packet;
      assert.ok(commercialLinks);
      await collection.write([legacyPacket]);
    } else {
      await collection.write([packet]);
    }

    return packet.envelope;
  } finally {
    collection.close();
  }
}

export async function preparedReadView(
  client: Client,
  { operation, approval }: Parameters<typeof inspectPreparedContent>[1],
  signal: AbortSignal,
) {
  const networkOnly = { strategy: "network-only" } as const;
  const view = { operation, approval };
  const { domains, stamp } = await required(
    client.query("zerotrust.content.inspect", { ...view, start: true }, networkOnly),
  );

  return protectedReadView(client, signal, {
    view,
    domains,
    async pages(pages) {
      const result = await required(
        client.query("zerotrust.content.inspect", { ...view, pages }, networkOnly),
      );
      assert.equal(result.stamp, stamp);
      return result.pages;
    },
  });
}
