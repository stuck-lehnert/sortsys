import type { Client } from "@sortsys/v2-client";
import { InvalidProtectedData } from "@sortsys/zerotrust/sortsys";
import { groupBy } from "../groupBy";
import { readBusinessRows, type BusinessDatabase } from "./database";
import { copyProtectedAreas } from "./copyCollection";
import { prepareOwnerCollections } from "./prepareCollections";
import { publicId } from "./products";
import {
  deliveryCollection,
  deliveryPayload,
  deliveryPrices,
  type DeliveryPayload,
  type DeliveryPrices,
} from "./deliveryNoteData";
import { initializeDeliveryRegistry } from "./deliveryRegistry";
import { adoptDeliveryNumbers } from "../backups/deliveryNumbers";

/** Quantity readers never receive the original special-record price column.
 * The verified archive retains it until both independent copies are checked. */
export async function prepareDeliveryNotes(
  client: Client,
  source: BusinessDatabase,
  subject: string,
  signal: AbortSignal,
) {
  await initializeDeliveryRegistry(client, signal);
  const projects = await readBusinessRows(source, "projects"),
    notes = await readBusinessRows(source, "product_delivery_notes"),
    records = await readBusinessRows(source, "product_delivery_records"),
    specials = await readBusinessRows(
      source,
      "product_delivery_special_records",
    );
  const projectIds = new Set(projects.map((row) => row.values.id)),
    noteIds = new Set(notes.map((row) => row.values.id));
  if (
    notes.some((row) => !projectIds.has(row.values.project_id)) ||
    [...records, ...specials].some((row) => !noteIds.has(row.values.note_id))
  )
    throw new InvalidProtectedData();

  const notesByProject = groupBy(notes, ({ values }) => values.project_id);
  const recordsByNote = groupBy(records, ({ values }) => values.note_id);
  const specialsByNote = groupBy(specials, ({ values }) => values.note_id);

  // Verify both areas even for projects with no delivery notes.
  const areas = projects.flatMap((project) => {
    signal.throwIfAborted();

    const projectId = publicId(project.values.id);
    const quantity = deliveryCollection(projectId);
    const pricing = deliveryCollection(projectId, true);
    const selected = notesByProject.get(project.values.id) ?? [];
    const copies: { id: string; value: DeliveryPayload }[] = [];
    const prices: { id: string; value: DeliveryPrices }[] = [];

    for (const note of selected) {
      const id = publicId(note.values.id);
      const lines = specialsByNote.get(note.values.id) ?? [];

      copies.push({
        id: quantity.prefix + id,
        value: {
          format: "sortsys-delivery-note-v1",
          note,
          records: recordsByNote.get(note.values.id) ?? [],
          specialRecords: lines.map((row) => ({
            ...row,
            values: { ...row.values, price_per_unit: null },
          })),
        },
      });
      prices.push({
        id: pricing.prefix + id,
        value: {
          format: "sortsys-delivery-prices-v1",
          projectId,
          noteId: id,
          prices: lines.map((row) => ({
            id: publicId(row.values.id),
            pricePerUnit: row.values.price_per_unit as number | null,
          })),
        },
      });
    }

    return [
      {
        area: quantity,
        rows: copies,
        validate: (value: unknown, object: string) =>
          deliveryPayload(value, object, projectId),
      },
      {
        area: pricing,
        rows: prices,
        validate: (value: unknown, object: string) =>
          deliveryPrices(value, object, projectId),
      },
    ];
  });

  await prepareOwnerCollections(
    client,
    subject,
    areas.map(({ area }) => area),
    signal,
  );
  await adoptDeliveryNumbers(client, notes, signal);
  await copyProtectedAreas(client, areas, signal);
}
