import type { Client } from "@sortsys/v2-client";
import { prepareToolUsage } from "./migrateToolUsage";
import {
  CREATION_FACETS,
  InvalidProtectedData,
} from "@sortsys/zerotrust/sortsys";
import { readBusinessRows, type BusinessDatabase } from "./database";
import { copyOwnedAreas } from "./copyCollection";
import { publicId } from "./products";
import {
  toolBookingArea,
  toolBookingState,
  TOOL_BOOKING_MODEL,
  toolCollection,
  toolPart,
  bookingToolSummary,
  TOOL_INDEX,
  TOOL_INDEX_MODEL,
  TOOL_MODEL,
  type ToolIndex,
} from "./toolData";
import type { BusinessRow } from "./rowCodec";
import type { Collection } from "./protectedObjects";

function toolCopy(
  area: Collection,
  value: unknown,
  decode: (value: unknown, object: string, area: Collection) => unknown,
) {
  return {
    area,
    rows: [{ id: area.prefix, value }],
    validate: (value: unknown, object: string) => decode(value, object, area),
  };
}

export async function prepareTools(
  client: Client,
  source: BusinessDatabase,
  subject: string,
  signal: AbortSignal,
): Promise<void> {
  const tools = await readBusinessRows(source, "tools"),
    trackings = await readBusinessRows(source, "tool_trackings"),
    inventories = await readBusinessRows(source, "tool_inventories"),
    transfers = await readBusinessRows(
      source,
      "tool_tracking_transfer_requests",
    );
  const inventoryByTool = new Map<string, BusinessRow[]>(),
    transfersByTracking = new Map<string, BusinessRow[]>(),
    active = new Map<string, string>();
  const toolsById = new Map(tools.map((row) => [row.values.id, row]));
  for (const row of inventories) {
    const key = row.values.tool_id as string,
      rows = inventoryByTool.get(key) ?? [];
    rows.push(row);
    inventoryByTool.set(key, rows);
  }
  for (const row of transfers) {
    const key = row.values.tool_tracking_id as string,
      rows = transfersByTracking.get(key) ?? [];
    rows.push(row);
    transfersByTracking.set(key, rows);
  }
  for (const row of trackings)
    if (row.values.ended_at === null) {
      const key = row.values.tool_id as string;
      if (active.has(key)) throw new InvalidProtectedData();
      active.set(key, publicId(row.values.id));
    }

  const index: ToolIndex = {
    format: "sortsys-tool-index-v1",
    entries: tools.map((row) => ({
      id: publicId(row.values.id),
      customId: Number(row.values.custom_id),
    })),
  };

  const copies = [toolCopy(TOOL_INDEX, index, TOOL_INDEX_MODEL.decode)];
  for (const row of tools) {
    signal.throwIfAborted();
    const id = publicId(row.values.id);
    const rows = [row, ...(inventoryByTool.get(row.values.id as string) ?? [])];

    for (const facet of CREATION_FACETS.tool) {
      const area = toolCollection("tool", id, facet);
      const value = toolPart("tool", id, facet, rows);
      const record = toolCopy(area, value, TOOL_MODEL.decode);

      if (facet !== "master-data") {
        copies.push(record);
        continue;
      }

      const booking = toolCopy(
        toolBookingArea(id),
        toolBookingState(id, active.get(row.values.id as string) ?? null),
        TOOL_BOOKING_MODEL.decode,
      );

      // Both objects belong to the same head. Validate each with its usual
      // address and copy the pair using one guarded write.
      copies.push({
        area: { ...area, prefix: `${area.domain}:` },
        rows: [...record.rows, ...booking.rows],
        validate(value, object) {
          if (object === booking.area.prefix) {
            return booking.validate(value, object);
          }

          return record.validate(value, object);
        },
      });
    }
  }

  for (const row of trackings) {
    signal.throwIfAborted();
    const id = publicId(row.values.id);
    const tool = toolsById.get(row.values.tool_id);
    const summary = tool ? bookingToolSummary(tool) : undefined;
    const rows = [row, ...(transfersByTracking.get(row.values.id as string) ?? [])];

    for (const facet of CREATION_FACETS["tool-tracking"]) {
      const area = toolCollection("tool-tracking", id, facet);
      const value = toolPart("tool-tracking", id, facet, rows, null, summary);
      copies.push(toolCopy(area, value, TOOL_MODEL.decode));
    }
  }

  await copyOwnedAreas(client, subject, copies, signal);
  await prepareToolUsage(client, source, subject, signal);
}
