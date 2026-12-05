import { afterEach, expect, test } from "bun:test";
import { lockCryptoSession } from "../crypto/session";
import { provisionOwnedCollections } from "./prepareCollections";
import { protectedTenant } from "./testing/protectedTenant.mjs";

afterEach(() => lockCryptoSession());

const area = {
  domain: "tool:1:master-data",
  scope: "tool:1",
  facet: "master-data",
  prefix: "tool:1:master-data:",
};
const prerequisites = [
  "zerotrust.status",
  "auth.sessionInfo",
  "zerotrust.trust.history",
];

for (const cancel of [false, true]) {
  const outcome = cancel ? "honors cancellation" : "keeps existing domains";
  test(`domain preparation reads prerequisites together and ${outcome}`, async () => {
    const { client, calls } = await protectedTenant([area]);
    const original = client.query;
    const started = [];
    const gate = Promise.withResolvers();
    client.query = async (path, ...args) => {
      if (prerequisites.includes(path)) {
        started.push(path);
        await gate.promise;
      }
      return original(path, ...args);
    };

    const controller = new AbortController();
    const result = provisionOwnedCollections(
      client,
      "user:1",
      [area],
      controller.signal,
    );
    const concurrentReads = started.slice();
    if (cancel) controller.abort();
    gate.resolve();

    if (cancel) {
      await expect(result).rejects.toThrow();
      expect(calls.some(({ path }) => path === "zerotrust.policy.get")).toBe(false);
    } else {
      await result;
      expect(calls.some(({ path }) => path === "zerotrust.domains.list")).toBe(true);
    }

    expect(concurrentReads).toEqual(prerequisites);
    expect(calls.some(({ path }) => path === "zerotrust.domains.putMany")).toBe(false);
  });
}
