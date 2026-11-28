import { expect, test } from "bun:test";
import { lockCryptoSession } from "../crypto/session";
import { fileCollection, folderObject } from "./projectFileData";
import { createProtectedProjectFiles } from "./projectFiles";
import { row } from "./testing/businessRow.mjs";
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

test("empty attachment lists and refresh verify opened areas without starting DuckDB", async () => {
  const opened = fileCollection("2");
  const unopened = fileCollection("3");
  const { client, calls, domains } = await protectedTenant([opened, unopened]);
  let driverOpens = 0;
  const files = createProtectedProjectFiles(
    client,
    new AbortController().signal,
    async () => [],
    async () => {
      driverOpens++;
      throw new Error("An empty projection does not need a SQL worker");
    },
  );

  try {
    const list = (projectId) => files.query("projects.files.list", { projectId });
    const initial = await Promise.all([
      list("2"),
      files.query("projects.files.folders.list", { projectId: "2" }),
    ]);
    expect(initial).toEqual([[], []]);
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
    expect(driverOpens).toBe(0);
  } finally {
    await files.close();
    await lockCryptoSession();
  }
}, 20_000);

test("the first folder starts SQL validation and duplicate sibling names are rejected", async () => {
  const projectId = "2";
  const area = fileCollection(projectId);
  const { client, seed } = await protectedTenant([area]);
  let driverOpens = 0;
  const files = createProtectedProjectFiles(
    client,
    new AbortController().signal,
    async () => [],
    async () => {
      driverOpens++;
      return duckDriver();
    },
  );
  const list = () => files.query("projects.files.folders.list", { projectId });
  const addFolder = (id) => seed(area, folderObject(projectId, id), {
    format: "sortsys-project-folder-v1",
    folder: row("project_file_folders", {
      id,
      project_id: projectId,
      name: "Pläne",
    }),
  });

  try {
    expect(await list()).toEqual([]);
    expect(driverOpens).toBe(0);

    await addFolder("4");
    await files.refresh();
    expect(await list()).toMatchObject([{ id: "4", name: "Pläne" }]);
    expect(driverOpens).toBe(1);

    await addFolder("5");
    await expect(files.refresh()).rejects.toThrow();
    expect(await list()).toMatchObject([{ id: "4", name: "Pläne" }]);
  } finally {
    await files.close();
    await lockCryptoSession();
  }
}, 30_000);
