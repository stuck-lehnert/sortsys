import type { Client } from "@sortsys/v2-client";
import { InvalidProtectedData } from "@sortsys/zerotrust/sortsys";
import { readBusinessRows, type BusinessDatabase } from "./database";
import type { BusinessRow } from "./rowCodec";
import { missingBackupFiles, type BackupFiles } from "../backups/files";
import { groupBy } from "../groupBy";
import { publicId } from "./products";
import { prepareOwnerCollections } from "./prepareCollections";
import { protectedCollections } from "./protectedObjects";
import {
  fileCollection,
  fileObject,
  folderObject,
  filePayload,
  folderPayload,
  FILE_CHUNK_BYTES,
  MAX_FILE_BYTES,
  type FilePayload,
  type FolderPayload,
} from "./projectFileData";
import { storeFileContent, storeFileContents } from "./fileContent";
import {
  copyProtectedAreas,
  copyProtectedCollection,
  lazyCopyAttester,
} from "./copyCollection";

async function original(
  files: BackupFiles,
  file: BusinessRow,
  thumbnail: boolean,
  signal: AbortSignal,
): Promise<Blob> {
  const key = thumbnail
    ? file.values.thumbnail_object_key
    : file.values.object_key;
  if (typeof key !== "string" || typeof file.values.storage_bucket !== "string")
    throw new InvalidProtectedData();
  const size = thumbnail
    ? file.values.thumbnail_size_bytes
    : file.values.size_bytes;
  const blob = await files.read(
    {
      bucket: file.values.storage_bucket,
      key,
      size: size == null ? null : Number(size),
    },
    signal,
  );
  if (blob.size > MAX_FILE_BYTES || (size != null && blob.size !== Number(size)))
    throw new InvalidProtectedData();
  const mime = thumbnail
    ? (file.values.thumbnail_mime_type ?? "image/webp")
    : file.values.mime_type;
  if (typeof mime !== "string") throw new InvalidProtectedData();
  return new Blob([blob], { type: mime });
}

function hasThumbnail(file: BusinessRow): boolean {
  return (
    file.values.kind === "image" &&
    file.values.thumbnail_status === "ready" &&
    !!file.values.thumbnail_object_key
  );
}

function fitsSmallFilePage(file: BusinessRow): boolean {
  if (
    file.values.status !== "uploaded" ||
    hasThumbnail(file) ||
    file.values.size_bytes == null
  ) {
    return false;
  }

  const bytes = Number(file.values.size_bytes);
  return Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= FILE_CHUNK_BYTES;
}

// At most four one-block originals share a staging run. Files with previews,
// unknown sizes or multiple blocks keep the single-file path.
function* filePages(files: readonly BusinessRow[]) {
  let offset = 0;
  while (offset < files.length) {
    const file = files[offset++]!;
    const page = [file];
    if (fitsSmallFilePage(file)) {
      while (
        page.length < 4 &&
        offset < files.length &&
        fitsSmallFilePage(files[offset]!)
      ) {
        page.push(files[offset++]!);
      }
    }
    yield page;
  }
}

async function filePageRows(
  client: Client,
  project: string,
  page: readonly BusinessRow[],
  originals: BackupFiles,
  signal: AbortSignal,
  open: Awaited<ReturnType<typeof protectedCollections>>,
) {
  const rows = page.map((file) => {
    const fileId = publicId(file.values.id);
    const value: FilePayload & { file: BusinessRow } = {
      format: "sortsys-project-file-v1",
      file,
      original: null,
      thumbnail: null,
      office: null,
    };
    return { id: fileObject(project, fileId), fileId, value };
  });
  const storage = { open };

  async function stageOriginals() {
    const sources = [];
    for (const { fileId, value } of rows) {
      if (value.file.values.status !== "uploaded") continue;
      const blob = await original(originals, value.file, false, signal);
      sources.push({ file: fileId, blob, version: "legacy" });
    }
    return storeFileContents(client, project, sources, signal, storage);
  }

  const manifests = await stageOriginals();
  for (const [index, { fileId, value }] of rows.entries()) {
    if (value.file.values.status !== "uploaded") continue;

    value.original = manifests[index]!;
    if (!hasThumbnail(value.file)) continue;

    const thumbnail = await original(originals, value.file, true, signal);
    value.thumbnail = await storeFileContent(
      client,
      project,
      fileId,
      thumbnail,
      "legacy-thumbnail",
      signal,
      storage,
    );
  }

  return rows;
}

export async function prepareProjectFiles(
  client: Client,
  source: BusinessDatabase,
  subject: string,
  signal: AbortSignal,
  originals: BackupFiles = missingBackupFiles,
): Promise<void> {
  const projects = await readBusinessRows(source, "projects"),
    files = await readBusinessRows(source, "project_files"),
    folders = await readBusinessRows(source, "project_file_folders");

  const projectId = (row: BusinessRow) => publicId(row.values.project_id);
  const filesByProject = groupBy(files, projectId);
  const foldersByProject = groupBy(folders, projectId);
  const attest = lazyCopyAttester(client, signal);
  const migrations = projects.map((project) => {
    const id = publicId(project.values.id);
    const area = fileCollection(id);

    const rows: { id: string; value: FilePayload | FolderPayload }[] = (
      foldersByProject.get(id) ?? []
    ).map((folder) => ({
      id: folderObject(id, publicId(folder.values.id)),
      value: { format: "sortsys-project-folder-v1", folder },
    }));
    const validate = (value: unknown, object: string) =>
      object.startsWith(`${area.prefix}file:`)
        ? filePayload(value, object, id)
        : folderPayload(value, object, id);

    return {
      id,
      area,
      rows,
      validate,
      attest,
      projectFiles: filesByProject.get(id) ?? [],
    };
  });

  await prepareOwnerCollections(
    client,
    subject,
    migrations.map(({ area }) => area),
    signal,
  );

  if (!migrations.length) return;

  const open = await protectedCollections(client, signal);

  // Without files there are no byte uploads to resume. Verify empty and small
  // folder collections in shared pages, including the absence of extra rows.
  await copyProtectedAreas(
    client,
    migrations.filter(({ projectFiles }) => !projectFiles.length),
    signal,
    open,
  );

  for (const { id, area, rows, validate, projectFiles } of migrations) {
    if (!projectFiles.length) continue;

    signal.throwIfAborted();
    const existing = await open.read(area);
    const byObject = new Map(
      existing.map(({ envelope, value }) => [envelope.object, value]),
    );

    const pending: BusinessRow[] = [];
    for (const file of projectFiles) {
      signal.throwIfAborted();
      const fileId = publicId(file.values.id),
        object = fileObject(id, fileId),
        previous = byObject.get(object);
      if (previous) {
        const checked = filePayload(previous, object, id);
        if (JSON.stringify(checked.file) !== JSON.stringify(file))
          throw new InvalidProtectedData();
        rows.push({ id: object, value: checked });
      } else {
        pending.push(file);
      }
    }

    for (const page of filePages(pending)) {
      signal.throwIfAborted();
      const staged = await filePageRows(client, id, page, originals, signal, open);
      // Confirm this page before staging the next one. A replay skips all
      // confirmed originals and only resumes blocks in the interrupted page.
      await copyProtectedCollection(
        client,
        area,
        staged,
        validate,
        signal,
        true,
        open,
        attest,
      );
      rows.push(...staged);
    }

    await copyProtectedCollection(
      client,
      area,
      rows,
      validate,
      signal,
      false,
      open,
      attest,
    );
  }
}
