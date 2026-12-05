import type { Client } from "@sortsys/v2-client";
import { InvalidProtectedData } from "@sortsys/zerotrust/sortsys";
import { groupBy } from "../groupBy";
import { copyOwnedAreas } from "./copyCollection";
import { readBusinessRows, type BusinessDatabase } from "./database";
import { publicId } from "./products";
import {
  TOOL_USAGE_FACETS,
  TOOL_USAGE_MODEL,
  toolUsageCollection,
  toolUsagePart,
} from "./projectToolUsage";

export async function prepareToolUsage(
  client: Client,
  source: BusinessDatabase,
  subject: string,
  signal: AbortSignal,
) {
  const projects = await readBusinessRows(source, "projects");
  const trackings = await readBusinessRows(source, "tool_trackings");
  const ids = new Set(projects.map((project) => project.values.id));
  const byProject = groupBy(
    trackings.filter(({ values }) => values.project_id !== null),
    ({ values }) => {
      const project = values.project_id;
      if (!ids.has(project)) throw new InvalidProtectedData();

      return project;
    },
  );

  const entries = projects.flatMap(({ values: { id } }) =>
    TOOL_USAGE_FACETS.map((facet) => {
      const area = toolUsageCollection(publicId(id), facet);
      const rows = (byProject.get(id) ?? []).map((row) => ({
        id: area.prefix + publicId(row.values.id),
        value: toolUsagePart(row, facet),
      }));
      const validate = (input: unknown, object: string) =>
        TOOL_USAGE_MODEL.decode(input, object, area);

      return { area, rows, validate };
    }),
  );

  await copyOwnedAreas(client, subject, entries, signal);
}
