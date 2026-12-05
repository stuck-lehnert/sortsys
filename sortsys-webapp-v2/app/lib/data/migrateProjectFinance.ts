import type { Client } from "@sortsys/v2-client";
import { InvalidProtectedData } from "@sortsys/zerotrust/sortsys";
import { readBusinessRows, type BusinessDatabase } from "./database";
import { copyProtectedAreas } from "./copyCollection";
import { prepareOwnerCollections } from "./prepareCollections";
import { publicId } from "./products";
import { protectedCollections } from "./protectedObjects";
import {
  financialCollection,
  financialObject,
  financialPayload,
  type FinancialEntryType,
} from "./projectFinancialData";

export async function prepareProjectFinance(
  client: Client,
  source: BusinessDatabase,
  subject: string,
  signal: AbortSignal,
) {
  const projects = await readBusinessRows(source, "projects");
  const rows = await readBusinessRows(source, "project_financial_entries");
  const projectIds = new Set(projects.map((project) => project.values.id));
  if (rows.some((row) => !projectIds.has(row.values.project_id)))
    throw new InvalidProtectedData();

  const types: FinancialEntryType[] = ["offer", "invoice"];
  const copies = projects.flatMap((project) => {
    const projectId = publicId(project.values.id);
    const projectRows = rows.filter(
      (row) => row.values.project_id === project.values.id,
    );

    return types.flatMap((type) => {
      const payloads = projectRows
        .filter(
          (row) => row.values.type === type &&
            (type === "invoice" || row.values.commercial_case_id === null),
        )
        .map((row) => ({
          id: financialObject(row),
          value: {
            format: "sortsys-project-financial-v1",
            row,
            exactAmount: null,
          },
        }));

      const prefixes = type === "invoice" ? [false, true] : [false];
      return prefixes.map((permanent) => {
        const area = financialCollection(projectId, type, permanent);
        return {
          area,
          permanent,
          rows: payloads.filter(({ id }) => id.startsWith(area.prefix)),
          validate: (input: unknown, object: string) =>
            financialPayload(input, object, area),
        };
      });
    });
  });

  if (!copies.length) return;

  const manual = copies.filter(({ permanent }) => !permanent);
  const issued = copies.filter(({ permanent }) => permanent);
  await prepareOwnerCollections(
    client,
    subject,
    manual.map(({ area }) => area),
    signal,
  );

  const open = await protectedCollections(client, signal);
  await copyProtectedAreas(client, manual, signal, open);

  // The invoice prefixes share a domain. Read the issued rows with its updated head.
  await copyProtectedAreas(client, issued, signal, open);
}
