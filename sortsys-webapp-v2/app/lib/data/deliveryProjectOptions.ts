import type { Client } from "@sortsys/v2-client";
import { createPrefixMatcher } from "../search/prefixQuery";
import { deliveryCollection } from "./deliveryNoteData";
import {
  deliveryProjectLabelRequest,
  deliveryProjectOption,
} from "./deliveryProjectLabel";
import { projectRequest, projectSearchFields, wireProject } from "./projectData";
import { projectAccessDomain } from "./projectScope";
import { readableCollections } from "./readableAreas";
import type { DataRuntime, DataView } from "./runtime/runtime";

export async function readDeliveryProjectOptions(
  client: Client,
  signal: AbortSignal,
  runtime: DataRuntime,
  search: string,
  move: boolean,
  id?: string,
) {
  const inventory = await readableCollections(client, signal);
  const sources = new Map<string, "master" | "label">();
  const areas = inventory.areas((domain) => {
    const entry = projectAccessDomain(domain);
    if (!entry || (id !== undefined && entry.id !== id)) return null;
    if (entry.key === "master-data") return projectRequest(entry.id).area;
    if (entry.key === "delivery-project-label:master-data") {
      return deliveryProjectLabelRequest(entry.id).area;
    }
    return null;
  });
  for (const area of areas) {
    const { id, key } = projectAccessDomain(area.domain)!;
    if (key === "master-data") sources.set(id, "master");
    else if (!sources.has(id)) sources.set(id, "label");
  }

  const action = move && id !== undefined ? "update" : "create";
  function allowsTarget(area: ReturnType<typeof deliveryCollection>) {
    if (!inventory.readable(area)) return false;
    const collection = inventory(area);
    try {
      return collection.can(action);
    } finally {
      collection.close();
    }
  }

  const targets = [...sources].filter(([id]) =>
    allowsTarget(deliveryCollection(id)) &&
    (!move || allowsTarget(deliveryCollection(id, true))),
  );
  const masters = targets.filter(([, source]) => source === "master")
    .map(([id]) => ({ id, request: projectRequest(id) }));
  const labels = targets.filter(([, source]) => source === "label")
    .map(([id]) => ({ id, request: deliveryProjectLabelRequest(id) }));
  const requests = [...masters, ...labels].map(({ request }) => request);
  const matches = createPrefixMatcher(search);

  function collectOptions(view: DataView) {
    const options: ReturnType<typeof deliveryProjectOption>[] = [];
    for (const { id, request } of masters) {
      const value = view.documents(request)[0]?.value;
      if (!value?.project) continue;
      const project = wireProject(value);
      const option = deliveryProjectOption(id, project.title);
      if (matches([option.number, ...projectSearchFields(project)])) options.push(option);
    }

    for (const { id, request } of labels) {
      const label = view.documents(request)[0]?.value;
      if (!label) continue;
      const option = deliveryProjectOption(id, label.title);
      if (matches([option.number, option.title])) options.push(option);
    }

    signal.throwIfAborted();
    return options.sort((a, b) =>
      a.title.localeCompare(b.title, undefined, { sensitivity: "base" }) ||
      a.id.localeCompare(b.id),
    );
  }

  return runtime.read(requests, collectOptions, undefined, {
    batchDirectory: true,
  });
}
