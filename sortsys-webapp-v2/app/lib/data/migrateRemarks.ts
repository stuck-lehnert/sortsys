import type { Client } from "@sortsys/v2-client";
import { readBusinessRows, type BusinessDatabase } from "./database";
import { copyOwnedAreas, copyProtectedAreas } from "./copyCollection";
import {
  remarkCollection,
  remarkObject,
  remarkPayload,
  remarkResourceFromRow,
  type RemarkPayload,
} from "./remarkData";
import type { Collection } from "./protectedObjects";
import type { BusinessRow } from "./rowCodec";

function remarkCopies(rows: readonly BusinessRow[]) {
  const groups = new Map<
    string,
    { area: Collection; rows: { id: string; value: RemarkPayload }[] }
  >();

  for (const row of rows) {
    const area = remarkCollection(remarkResourceFromRow(row));
    const id = remarkObject(row.values.id);
    const value = remarkPayload({ format: "sortsys-remark-v1", row }, id, area);
    let group = groups.get(area.domain);

    if (!group) {
      group = { area, rows: [] };
      groups.set(area.domain, group);
    }
    group.rows.push({ id, value });
  }

  return Array.from(groups.values(), ({ area, rows }) => ({
    area,
    rows,
    validate: (value: unknown, object: string) =>
      remarkPayload(value, object, area),
  }));
}

export async function copyRemarks(
  client: Client,
  rows: readonly BusinessRow[],
  signal: AbortSignal,
) {
  return copyProtectedAreas(client, remarkCopies(rows), signal);
}

export async function prepareRemarks(
  client: Client,
  source: BusinessDatabase,
  owner: string,
  signal: AbortSignal,
) {
  const rows = await readBusinessRows(source, "resource_notes");
  signal.throwIfAborted();

  await copyOwnedAreas(client, owner, remarkCopies(rows), signal);
}
