import type { Client } from "@sortsys/v2-client";
import { arrayBatches } from "@sortsys/zerotrust";
import {
  deliveryProjectLabelRequest,
  deliveryProjectLabelValue,
} from "../data/deliveryProjectLabel";
import { provisionOwnedCollections } from "../data/prepareCollections";
import { projectDomainId, projectRequest } from "../data/projectData";
import { acquireDataRuntime } from "../data/runtime/session";
import type { administratorPolicyContext } from "./administration";

type Context = Awaited<ReturnType<typeof administratorPolicyContext>>;

/** Prepare the narrow directory before granting access to a legacy tenant.
 * New projects publish both records together; existing labels are not rewritten. */
export async function ensureDeliveryProjectLabels(
  client: Client,
  context: Context,
  signal: AbortSignal,
): Promise<boolean> {
  const registered = new Set(context.domains.map(({ id }) => id));
  const projects = context.domains.flatMap(({ id }) => {
    const project = projectDomainId(id);
    if (!project) return [];

    return [{
      source: projectRequest(project),
      label: deliveryProjectLabelRequest(project),
    }];
  });
  if (!projects.length) return false;

  const lease = acquireDataRuntime(client, signal);
  const { runtime } = lease;
  try {
    const missing: typeof projects = [];
    for (const batch of arrayBatches(projects, 8)) {
      context.live();
      const labels = batch.filter(({ label }) => registered.has(label.area.domain));
      const existing = labels.length
        ? await runtime.read(labels.map(({ label }) => label), (view) =>
            new Set(labels.filter(({ label }) => view.documents(label).length).map(({ label }) => label)),
          )
        : new Set();
      const candidates = batch.filter(({ label }) => !existing.has(label));
      if (!candidates.length) continue;

      // An allocated master domain does not imply a published, live project.
      const live = await runtime.read(candidates.map(({ source }) => source), (view) =>
        candidates.filter(({ source }) => view.documents(source)[0]?.value.project),
      );
      missing.push(...live);
    }
    context.live();
    if (!missing.length) return false;

    const unallocated = missing
      .map(({ label }) => label.area)
      .filter(({ domain }) => !registered.has(domain));
    if (unallocated.length) {
      await provisionOwnedCollections(
        client,
        `user:${context.session.user.id}`,
        unallocated,
        signal,
        { includeCreationGrants: true },
      );
    }

    for (const batch of arrayBatches(missing, 8)) {
      context.live();
      await runtime.transaction(
        batch.flatMap(({ source, label }) => [source, label]),
        (tx) => {
          for (const { source, label } of batch) {
            const project = tx.documents(source)[0]?.value.project;
            if (!project || tx.documents(label).length) continue;

            // Advance the master revision without changing its data. A title
            // edit prepared before the label existed must not publish afterwards.
            tx.require(source, "update");
            tx.require(label, "create");
            tx.edit(source, source.area.prefix, () => undefined);
            tx.create(label, label.area.prefix, deliveryProjectLabelValue(project.values.title));
          }
        },
        { signal },
      );
    }
    context.live();
    return true;
  } finally {
    lease.close();
  }
}
