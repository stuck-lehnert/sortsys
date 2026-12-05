import type { Client } from "@sortsys/v2-client";
import { readBusinessRows, type BusinessDatabase, type DuckDriver } from "./database";
import { publicId } from "./products";
import { copyOwnedAreas } from "./copyCollection";
import { required } from "./protectedObjects";
import {
  PERSONNEL_FACETS,
  PERSONNEL_MODEL,
  personnelCollection,
  personnelPart,
} from "./personnelData";

export async function preparePersonnel(
  client: Client,
  source: BusinessDatabase,
  subject: string,
  signal: AbortSignal,
  driver?: () => Promise<DuckDriver>,
) {
  const rows = await readBusinessRows(source, "users");
  const copies = rows.flatMap((row) => {
    const userId = publicId(row.values.id);

    return PERSONNEL_FACETS.map((facet) => {
      const area = personnelCollection(userId, facet);
      return {
        area,
        rows: [{ id: area.prefix, value: personnelPart(row, facet) }],
        validate: (value: unknown, id: string) => PERSONNEL_MODEL.decode(value, id, area),
      };
    });
  });

  await copyOwnedAreas(client, subject, copies, signal);

  const account = await required(
    client.query("auth.sessionInfo", undefined, { strategy: "network-only" }),
  );
  const { verifyPersonnelRecord } = await import("./personnel");
  await verifyPersonnelRecord(client, signal, account.user.id, driver);
}
