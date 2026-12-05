import { afterEach, expect, test } from "bun:test";
import { InvalidProtectedData } from "@sortsys/zerotrust/sortsys";
import { lockCryptoSession } from "../crypto/session";
import { createBusinessDatabase } from "./database";
import { loadFileContent } from "./fileContent";
import { prepareProjectFiles } from "./migrateProjectFiles";
import { fileCollection, fileObject, folderObject } from "./projectFileData";
import { projectCompleteRows } from "./projection";
import { row } from "./testing/businessRow.mjs";
import { duckDriver } from "./testing/duckDriver.mjs";
import { protectedTenant } from "./testing/protectedTenant.mjs";

afterEach(() => lockCryptoSession());

test("file import batches small originals separately from previews and skips confirmed bytes on replay", async () => {
  const project = "2";
  const area = fileCollection(project);
  const emptyArea = fileCollection("7");
  const foldersArea = fileCollection("8");
  const { client, calls, plain, seed } = await protectedTenant(
    [area, emptyArea, foldersArea],
    undefined,
    { backup: true },
  );
  const source = await createBusinessDatabase(await duckDriver());
  const signal = new AbortController().signal;
  const plans = ["4", "5", "6", "7", "8"];
  const bytes = new Map([
    ["image", new Uint8Array([12, 243, 17])],
    ["preview", new Uint8Array([31, 73])],
    ...plans.map((id) => [`plan-${id}`, new Uint8Array([Number(id)])]),
  ]);
  const reads = [];
  let shortLastOriginal = true;
  const originals = {
    async read({ key }) {
      const value = bytes.get(key);
      if (!value) throw new Error("Unexpected file key");
      reads.push(key);
      if (shortLastOriginal && key === "plan-8") return new Blob([]);
      return new Blob([value]);
    },
  };

  try {
    const folder = row("project_file_folders", {
      id: "4",
      project_id: "8",
      name: "Bauunterlagen",
    });
    await projectCompleteRows(source, [
      row("projects", { id: project, title: "Mit Foto" }),
      row("projects", { id: "7", title: "Ohne Dateien" }),
      row("projects", { id: "8", title: "Nur mit Ordner" }),
      folder,
      row("project_files", {
        id: "3",
        project_id: project,
        file_name: "Montage.jpg",
        mime_type: "image/jpeg",
        kind: "image",
        status: "uploaded",
        size_bytes: "3",
        object_key: "image",
        storage_bucket: "files",
        thumbnail_status: "ready",
        thumbnail_object_key: "preview",
        thumbnail_size_bytes: "2",
        text_extraction_status: "not_applicable",
      }),
      ...plans.map((id) => row("project_files", {
        id,
        project_id: project,
        file_name: `Plan-${id}.pdf`,
        mime_type: "application/pdf",
        kind: "file",
        status: "uploaded",
        size_bytes: "1",
        object_key: `plan-${id}`,
        storage_bucket: "files",
        thumbnail_status: "none",
        text_extraction_status: "not_applicable",
      })),
    ]);

    const convert = () =>
      prepareProjectFiles(client, source, "user:1", signal, originals);
    await expect(convert()).rejects.toBeInstanceOf(InvalidProtectedData);

    const retryStart = calls.length;
    shortLastOriginal = false;
    await convert();

    expect(calls.filter(({ path }) => path === "zerotrust.access.snapshot"))
      .toHaveLength(2);
    expect(calls.filter(({ path }) => path === "zerotrust.setup.backup.status"))
      .toHaveLength(2);

    const uploadSizes = (requests) => requests
      .filter(({ path }) => path === "zerotrust.fileChunks.putMany")
      .map(({ input }) => input.envelopes.length);
    const filePublications = calls
      .filter(({ path }) => path === "zerotrust.objects.batch")
      .map(({ input }) => input.objects.filter(
        ({ envelope }) => envelope.object.startsWith(`${area.prefix}file:`),
      ).length)
      .filter(Boolean);
    expect(uploadSizes(calls)).toEqual([1, 1, 4, 1]);
    expect(filePublications).toEqual([1, 4, 1]);
    expect(uploadSizes(calls.slice(retryStart))).toEqual([1]);

    expect(await plain(foldersArea, folderObject("8", "4"))).toEqual({
      format: "sortsys-project-folder-v1",
      folder,
    });

    const id = fileObject(project, "3");
    const { original, thumbnail } = await plain(area, id);
    const manifests = [
      ["3", original, "image", "image/jpeg"],
      ["3", thumbnail, "preview", "image/webp"],
    ];
    for (const plan of plans) {
      const { original: manifest } = await plain(area, fileObject(project, plan));
      manifests.push([plan, manifest, `plan-${plan}`, "application/pdf"]);
    }
    for (const [file, manifest, key, mime] of manifests) {
      const blob = await loadFileContent(
        client,
        project,
        file,
        manifest,
        mime,
        signal,
      );
      expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes.get(key));
    }

    const before = calls.length;
    await convert();
    const replayCalls = calls.slice(before);
    const replay = replayCalls.map(({ path }) => path);
    expect(reads).toEqual([
      "image",
      "preview",
      ...plans.map((id) => `plan-${id}`),
      "plan-8",
    ]);
    expect(
      replay.filter((path) => path === "zerotrust.access.snapshot"),
    ).toHaveLength(1);
    const pages = replayCalls.filter(({ path }) => path === "zerotrust.objects.pages");
    expect(pages).toHaveLength(1);
    expect(pages[0].input.selections.map(({ domain }) => domain).sort()).toEqual(
      [emptyArea.domain, foldersArea.domain].sort(),
    );
    expect(replay).not.toContain("zerotrust.objects.batch");
    expect(replay).not.toContain("zerotrust.setup.backup.status");
    expect(replay.some((path) => path.startsWith("zerotrust.fileChunks."))).toBe(false);

    await seed(emptyArea, folderObject("7", "5"), {
      format: "sortsys-project-folder-v1",
      folder: row("project_file_folders", {
        id: "5",
        project_id: "7",
        name: "Nicht im Archiv",
      }),
    });
    await expect(convert()).rejects.toBeInstanceOf(InvalidProtectedData);
  } finally {
    await source.close();
  }
}, 120_000);
