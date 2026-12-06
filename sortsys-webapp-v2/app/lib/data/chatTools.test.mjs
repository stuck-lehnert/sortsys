import { expect, test } from "bun:test";
import { InvalidProtectedData } from "@sortsys/zerotrust/sortsys";
import { chatToolPaths, openChatTools } from "./chatTools";
import { toolCollection } from "./toolData";

const master = toolCollection("tool", "1", "master-data");
const inventory = toolCollection("tool", "1", "measurement");
const booking = toolCollection("tool-tracking", "2", "master-data");

function readableAreas(areas) {
  const domains = areas.map(({ domain }) => ({ id: domain }));
  const permitted = new Set(domains.map(({ id }) => id));

  return { domains, canRead: ({ domain }) => permitted.has(domain) };
}

function access(signal, snapshot, areas) {
  return {
    ...readableAreas(areas),
    snapshot,
    live: () => signal.throwIfAborted(),
  };
}

test("inventory coverage needs both permissions on the same tool", () => {
  const unrelated = toolCollection("tool", "2", "measurement");
  expect(chatToolPaths(readableAreas([master, unrelated, booking]))).toEqual([
    "tools.list",
    "tools.get",
    "tools.inventories.list",
    "tools.trackings.list",
  ]);
  expect(chatToolPaths(readableAreas([master, inventory, booking]))).toContain(
    "tools.inventories.overview",
  );
  expect(chatToolPaths(readableAreas([booking]))).toEqual(["tools.trackings.list"]);
});

test("tool results are discarded if permissions change while an answer is prepared", async () => {
  let revoked = false;
  const snapshots = [];
  const client = {
    async query(path, input) {
      expect(path).toBe("tools.list");
      expect(input).toEqual({ search: "Rührwerk" });

      revoked = true;
      return [[{ id: "1", label: "Rührwerk" }], null];
    },
  };
  const tools = openChatTools(client, async (signal) => {
    const snapshot = revoked ? "revoked" : "readable";
    snapshots.push(snapshot);
    return access(signal, snapshot, revoked ? [] : [master]);
  });
  const signal = new AbortController().signal;

  await expect(
    tools.search("tools.list", { query: "Rührwerk" }, 1, signal),
  ).rejects.toThrow(InvalidProtectedData);
  expect(snapshots).toEqual(["readable", "revoked"]);
});

test("booking search prefers the current tool name when its master data is readable", async () => {
  const oldName = {
    customId: 20,
    brand: "Werkzeugbau",
    category: "Messgerät",
    label: "Rotationslaser",
  };
  const newName = { ...oldName, label: "Nivelliergerät" };
  const client = {
    async query(path, input) {
      if (path === "tools.list") return [[{ id: "1", ...newName }], null];

      expect(path).toBe("tools.trackings.list");
      expect(input.finished).toBe(false);

      const activeBooking = {
        id: "2",
        toolId: "1",
        toolSummary: oldName,
        responsibleUserId: null,
        projectId: null,
        comment: null,
        toolUsageCostPerDay: 25,
      };
      return [[activeBooking], null];
    },
  };
  const signal = new AbortController().signal;
  const current = openChatTools(client, async (signal) =>
    access(signal, "member", [master, booking]),
  );
  const result = await current.search(
    "tools.trackings.list",
    { query: "Nivellier" },
    10,
    signal,
  );
  expect(result.records[0].tool).toEqual(newName);
  expect(result.records[0]).not.toHaveProperty("toolUsageCostPerDay");

  const own = openChatTools(client, async (signal) =>
    access(signal, "own", [booking]),
  );
  const ownResult = await own.search(
    "tools.trackings.list",
    { query: "Rotations" },
    10,
    signal,
  );
  expect(ownResult.records[0].tool).toEqual(oldName);
});
