import { expect, test } from "bun:test";
import { lockCryptoSession } from "../crypto/session";
import { fileCollection } from "./projectFileData";
import { createProtectedProjectFiles } from "./projectFiles";
import { duckDriver } from "./testing/duckDriver.mjs";
import { protectedTenant } from "./testing/protectedTenant.mjs";

function requestedFileAreas(calls) {
  const pages = calls.flatMap(({ path, input }) => {
    if (path === "zerotrust.access.snapshot") return input.pages?.selections ?? [];
    if (path === "zerotrust.objects.pages") return input.selections;
    if (path === "zerotrust.objects.list") return [input];
    return [];
  });
  return new Set(pages.map(({ domain }) => domain));
}

test("refresh checks open file areas without loading the rest of the tenant", async () => {
  const opened = fileCollection("2");
  const unopened = fileCollection("3");
  const { client, calls, domains } = await protectedTenant([opened, unopened]);
  const files = createProtectedProjectFiles(
    client,
    new AbortController().signal,
    async () => [],
    duckDriver,
  );

  try {
    const list = (projectId) => files.query("projects.files.list", { projectId });
    expect(await list("2")).toEqual([]);
    expect(requestedFileAreas(calls)).toEqual(new Set([opened.domain]));

    calls.length = 0;
    await files.refresh({ [unopened.domain]: "2" });
    expect(calls).toEqual([]);

    await files.refresh();
    expect(requestedFileAreas(calls)).toEqual(new Set([opened.domain]));

    calls.length = 0;
    expect(await list("3")).toEqual([]);
    expect(requestedFileAreas(calls)).toEqual(new Set([unopened.domain]));

    domains.delete(opened.domain);
    calls.length = 0;
    await files.refresh();
    expect(requestedFileAreas(calls)).toEqual(new Set([unopened.domain]));
    await expect(list("2")).rejects.toThrow();
  } finally {
    await files.close();
    await lockCryptoSession();
  }
}, 20_000);
