import { expect, test } from "bun:test";
import { InvalidProtectedData } from "@sortsys/zerotrust/sortsys";
import { lockCryptoSession } from "../crypto/session";
import { createBusinessDatabase } from "./database";
import { deliveryObject } from "./deliveryIdentity";
import { deliveryCollection } from "./deliveryNoteData";
import { prepareDeliveryNotes } from "./migrateDeliveryNotes";
import { projectCompleteRows } from "./projection";
import { row } from "./testing/businessRow.mjs";
import { duckDriver } from "./testing/duckDriver.mjs";
import { protectedTenant } from "./testing/protectedTenant.mjs";

test("delivery import shares the access context, keeps prices separate and verifies empty projects on replay", async () => {
  const projects = ["2", "7", "8"];
  const areas = projects.flatMap((id) => [
    deliveryCollection(id),
    deliveryCollection(id, true),
  ]);
  const { client, calls, plain, seed, state } = await protectedTenant(
    areas,
    undefined,
    { backup: true },
  );
  state.roles = [":admin"];

  const source = await createBusinessDatabase(await duckDriver());
  const signal = new AbortController().signal;
  const numbers = [];
  const allocations = new Map();
  const migrationClient = {
    ...client,
    async query(path, input, options) {
      const [value, error] = await client.query(path, input, options);
      if (path === "zerotrust.status" && value) {
        return [{ ...value, generation: "1", policyVersion: "2" }, error];
      }

      if (path === "zerotrust.deliveryNotes.references" && value) {
        const registered = value.map(({ object, allocation }) => ({
          object,
          allocation: allocations.get(object) ?? allocation,
        }));
        return [registered, error];
      }

      return [value, error];
    },
    async mutate(path, input, options) {
      if (path === "zerotrust.deliveryNotes.initialize") return [true, null];

      if (path === "zerotrust.deliveryNotes.adopt") {
        numbers.push(input.allocations);
        for (const allocation of input.allocations) {
          allocations.set(deliveryObject(allocation), allocation);
        }
        return [true, null];
      }

      return client.mutate(path, input, options);
    },
  };

  try {
    await projectCompleteRows(source, [
      ...projects.map((id) => row("projects", { id })),
      row("products", { id: "1" }),
      ...[["3", "2"], ["4", "7"], ["5", "7"], ["6", "7"]].map(
        ([id, project_id]) =>
          row("product_delivery_notes", { id, project_id, auto_id: id }),
      ),
      row("product_delivery_records", {
        id: "1",
        note_id: "3",
        product_id: "1",
        quantity: 2.375,
      }),
      row("product_delivery_special_records", {
        id: "2",
        note_id: "3",
        price_per_unit: 23.4567,
      }),
    ]);

    const migrate = () =>
      prepareDeliveryNotes(migrationClient, source, "user:1", signal);
    await migrate();

    const [quantity, prices, largerQuantity, largerPrices, emptyQuantity] = areas;
    const document = await plain(quantity, quantity.prefix + "3");
    const price = await plain(prices, prices.prefix + "3");
    expect(document.records.map(({ values }) => values.quantity)).toEqual([2.375]);
    expect(document.specialRecords[0].values.price_per_unit).toBeNull();
    expect(price.prices).toEqual([{ id: "2", pricePerUnit: 23.4567 }]);
    const largerDocument = await plain(largerQuantity, largerQuantity.prefix + "6");
    const largerPrice = await plain(largerPrices, largerPrices.prefix + "6");
    expect(largerDocument.records).toEqual([]);
    expect(largerPrice.prices).toEqual([]);

    const before = calls.length;
    await migrate();

    const replay = calls.slice(before).map(({ path }) => path);
    const snapshots = replay.filter((path) => path === "zerotrust.access.snapshot");
    expect(snapshots).toHaveLength(1);
    expect(replay).not.toContain("zerotrust.objects.batch");
    expect(numbers).toHaveLength(2);
    expect(numbers[0]).toContainEqual({ id: "3", projectId: "2", number: "3" });
    expect(numbers[1]).toEqual(numbers[0]);

    await seed(emptyQuantity, emptyQuantity.prefix + "9", {
      ...document,
      note: row("product_delivery_notes", {
        id: "9",
        project_id: "8",
        auto_id: "9",
      }),
      records: [],
      specialRecords: [],
    });
    await expect(migrate()).rejects.toBeInstanceOf(InvalidProtectedData);
  } finally {
    await source.close();
    lockCryptoSession();
  }
}, 120_000);
