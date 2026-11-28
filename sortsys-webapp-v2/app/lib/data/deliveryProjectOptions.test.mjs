import { expect, test } from "bun:test";
import { lockCryptoSession } from "../crypto/session";
import { deliveryCollection } from "./deliveryNoteData";
import { createProtectedDeliveryNotes } from "./deliveryNotes";
import {
  deliveryProjectLabelCollection,
  deliveryProjectLabelValue,
} from "./deliveryProjectLabel";
import { setReadableAreasConnection } from "./readableAreas";
import { announceDataChanges } from "./runtime/changes";
import { acquireDataRuntime } from "./runtime/session";
import { duckDriver } from "./testing/duckDriver.mjs";
import { protectedTenant } from "./testing/protectedTenant.mjs";

test("warm delivery project options do not wait on unrelated data work", async () => {
  const project = "2";
  const label = deliveryProjectLabelCollection(project);
  const quantity = deliveryCollection(project);
  const { client, calls, seed } = await protectedTenant(
    [label, quantity],
    (area) => (area === quantity ? ["read", "create"] : ["read"]),
  );
  const signal = new AbortController().signal;
  const lease = acquireDataRuntime(client, signal, duckDriver);
  const delivery = createProtectedDeliveryNotes(client, signal);
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  let holder;
  let lookup;
  let timer;

  try {
    await seed(label, label.prefix, deliveryProjectLabelValue("Lagerhalle"));
    setReadableAreasConnection(client, true);
    const options = [{ id: project, number: "00000002", title: "Lagerhalle" }];
    expect(await delivery.projectOptions("", false)).toEqual(options);
    expect(await delivery.projectOptions("", true)).toEqual([]);

    holder = lease.runtime.read([], async () => {
      entered.resolve();
      await release.promise;
    });
    await entered.promise;

    const rpcCount = calls.length;
    lookup = delivery.projectOptions("Lager", false);
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error("Project lookup waited for unrelated data"));
      }, 2_000);
    });
    expect(await Promise.race([lookup, deadline])).toEqual(options);
    expect(calls.slice(rpcCount)).toEqual([]);

    release.resolve();
    await holder;

    await seed(label, label.prefix, deliveryProjectLabelValue("Versandhalle"));
    announceDataChanges(client, new Set([label.domain]));
    expect(await delivery.projectOptions("Lager", false)).toEqual([]);
    expect(await delivery.projectOptions("00000002 Ver", false)).toEqual([
      { ...options[0], title: "Versandhalle" },
    ]);
  } finally {
    clearTimeout(timer);
    release.resolve();
    await holder;
    await lookup?.catch(() => undefined);
    setReadableAreasConnection(client, false);
    delivery.close();
    lease.close();
    lockCryptoSession();
  }
}, 60_000);
