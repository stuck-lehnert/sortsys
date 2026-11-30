import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { chromium, expect as playwrightExpect } from "playwright/test";
import { applicationServer } from "./applicationServer.mjs";
import { makeScanPdf } from "./fixtures/scanPdf.mjs";

assert.equal(process.env.SORTSYS_DISPOSABLE_AUTH_TEST, "1");
const fixture = JSON.parse(await readFile(process.argv[2], "utf8"));
const endpoints = JSON.parse(process.env.SORTSYS_AUTH_TEST_ENDPOINTS);
const server = await applicationServer(
  process.env.SORTSYS_E2E_APPLICATION_BUILD ??
    new URL("../../build/client", import.meta.url).pathname,
  endpoints[1],
);
const expect = playwrightExpect.configure({ timeout: 20_000 });

async function signIn(page, username, password) {
  await page.goto(`${server.origin}/auth/login`);
  await page.getByRole("textbox", { name: /^Nutzername/ }).fill(
    `${username}@${fixture.tenant}`,
  );
  await page.getByLabel(/^Passwort/).fill(password);
  await page.getByRole("button", { name: "Anmelden", exact: true }).click();
  await expect(page.getByRole("link", { name: "Einstellungen", exact: true }))
    .toBeVisible();
}

async function changeProjectTitleAccess(message) {
  const reply = once(process, "message", {
    signal: AbortSignal.timeout(20_000),
  });
  process.send(message);
  const [acknowledgement] = await reply;
  assert.equal(acknowledgement, "project-title-access-updated");
}

async function checkProjectPalette(page, projectMenu) {
  const openPalette = page.getByRole("button", {
    name: "Befehle und Suche",
    exact: true,
  });
  const palette = page.getByRole("dialog", { name: "Befehlspalette" });
  const search = palette.getByRole("searchbox", { name: "Befehl oder Suche" });
  const projectLink = page.locator('nav a[href="/projects"]');
  const option = (title) =>
    palette.getByRole("option").filter({
      has: page.getByText(title, { exact: true }),
    });
  const allowed = option(fixture.projectTitle);
  const denied = option(fixture.deniedProjectTitle);

  async function searchForProjects() {
    await openPalette.click();
    await expect(palette).toBeVisible();
    await search.fill("519842");
    await expect(palette.locator("[data-searching]")).toHaveAttribute(
      "data-searching",
      "false",
    );
  }

  await searchForProjects();
  await expect(allowed).toHaveCount(0);
  await expect(denied).toHaveCount(0);
  await palette.getByText("Schließen", { exact: true }).click();

  await changeProjectTitleAccess("grant-project-title");
  if ((await projectMenu.getAttribute("aria-expanded")) !== "true") {
    await projectMenu.click();
  }
  await expect(projectLink).toBeVisible();
  await searchForProjects();
  await expect(allowed).toBeVisible();
  await expect(denied).toHaveCount(0);

  await changeProjectTitleAccess("revoke-project-title");
  await expect(projectLink).toHaveCount(0);
  await expect(allowed).toHaveCount(0);
  if (await palette.isVisible()) {
    await palette.getByText("Schließen", { exact: true }).click();
  }
  await searchForProjects();
  await expect(allowed).toHaveCount(0);
  await expect(denied).toHaveCount(0);
}

async function uploadDocuments(browser) {
  const page = await browser.newPage({ locale: "de-DE" });
  const image = {
    name: "Medienprobe.png",
    mimeType: "image/png",
    path: "../../public/icon-192x192.png",
  };
  const video = {
    name: "Medienprobe.webm",
    mimeType: "video/webm",
    path: "./fixtures/media-sample.webm",
  };
  const filesUrl = `${server.origin}/projects/${fixture.projectId}/files`;

  async function openFromList(entry) {
    await entry.click();
    await page.waitForURL((url) => url.href.startsWith(`${filesUrl}/`), {
      timeout: 20_000,
    });
    return page.url();
  }

  try {
    const scan = {
      name: "Scanprobe.pdf",
      mimeType: "application/pdf",
      buffer: await makeScanPdf(page, ["marked"]),
    };
    await signIn(
      page,
      process.env.SORTSYS_E2E_OWNER_USER,
      process.env.SORTSYS_E2E_OWNER_PASSWORD,
    );
    await page.goto(filesUrl);
    const upload = page.getByRole("button", { name: "Dateien hochladen", exact: true });
    await expect(upload).toBeEnabled();

    const [chooser] = await Promise.all([
      page.waitForEvent("filechooser", { timeout: 20_000 }),
      upload.click(),
    ]);
    const selected = await Promise.all(
      [image, video].map(async ({ name, mimeType, path }) => ({
        name,
        mimeType,
        buffer: await readFile(new URL(path, import.meta.url)),
      })),
    );
    await chooser.setFiles([...selected, scan]);
    await expect(page.getByText("3 Dateien hochgeladen", { exact: true }))
      .toBeVisible({ timeout: 90_000 });

    const tile = page.getByRole("img", { name: image.name, exact: true });
    const videoRow = page.getByRole("button", { name: video.name, exact: true });
    await expect(tile).toBeVisible();
    await expect(videoRow).toBeVisible();

    await page.reload();
    await expect(tile).toBeVisible();
    await expect.poll(() => tile.evaluate((img) => img.naturalWidth))
      .toBeGreaterThan(0);
    const imageUrl = await openFromList(tile);

    await page.goto(filesUrl);
    const videoUrl = await openFromList(videoRow);

    return {
      image: { ...image, url: imageUrl },
      video: { ...video, url: videoUrl },
      scan,
    };
  } finally {
    await page.close();
  }
}

async function openAndDownloadMedia(
  page,
  file,
  viewerName,
  mediaLocator,
  checkDecoded,
) {
  const viewerFor = (tab) => tab.getByRole("dialog", { name: viewerName, exact: true });
  await page.goto(file.url);

  const viewer = viewerFor(page);
  await expect(mediaLocator(viewer)).toBeVisible();

  const actions = viewer.getByRole("button", { name: "Aktionen", exact: true });
  const menu = page.getByRole("menu", { name: "Aktionen", exact: true });
  await actions.click();
  const [original] = await Promise.all([
    page.context().waitForEvent("page", { timeout: 20_000 }),
    menu.getByRole("menuitem", { name: "Original öffnen", exact: true }).click(),
  ]);
  await expect(original).toHaveURL(file.url);
  const originalMedia = mediaLocator(viewerFor(original));
  await expect(originalMedia).toBeVisible();
  await checkDecoded(originalMedia);

  await actions.click();
  const [download] = await Promise.all([
    page.waitForEvent("download", { timeout: 20_000 }),
    menu.getByRole("menuitem", { name: "Herunterladen", exact: true }).click(),
  ]);
  assert.equal(download.suggestedFilename(), file.name);
  assert.deepEqual(
    await readFile(await download.path()),
    await readFile(new URL(file.path, import.meta.url)),
  );

  // Revocation must remove both the original and any thumbnails in the tab.
  return mediaLocator(original);
}

let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.SORTSYS_E2E_CHROMIUM,
    args: ["--no-sandbox"],
  });
  const { image, video, scan } = await uploadDocuments(browser);
  const readerContext = await browser.newContext({ locale: "de-DE" });
  const page = await readerContext.newPage();
  await page.addInitScript(() => {
    const messages = [];
    const searchWorkers = new WeakSet();
    window.documentSearchMessages = messages;
    window.documentSearchStops = 0;
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (...args) {
      const [message] = args;
      if (typeof message?.query === "string" && Array.isArray(message.batches)) {
        for (const { batch, source } of message.batches) {
          messages.push({ batch, hasSource: !!source });
        }
        searchWorkers.add(this);
      }
      return Reflect.apply(post, this, args);
    };
    const terminate = Worker.prototype.terminate;
    Worker.prototype.terminate = function () {
      if (searchWorkers.delete(this)) window.documentSearchStops++;
      return Reflect.apply(terminate, this, []);
    };
  });
  page.setDefaultTimeout(20_000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await signIn(page, "document.reader", process.env.SORTSYS_E2E_READER_PASSWORD);
  const documentsPage = `${server.origin}/documents`;
  const pagedQuery = "Pfostenanker";
  const textQuery = "Suchfenster OR Rückbau Asbest Genehmigung";
  const fileNameQuery = "Freigegebener Plan";
  const scanQueries = ["Müller", "Delivery"];
  const searchRequests = [];
  page.on("request", (request) => {
    searchRequests.push(
      decodeURIComponent(request.url()),
      request.postData() ?? "",
    );
  });

  const projectMenu = page.getByRole("button", {
    name: "Projektarbeit",
    exact: true,
  });
  await expect(projectMenu).toBeVisible();
  if ((await projectMenu.getAttribute("aria-expanded")) !== "true") {
    await projectMenu.click();
  }
  await expect(projectMenu).toHaveAttribute("aria-expanded", "true");
  await page.getByRole("link", { name: "Dokumente", exact: true }).click();
  await expect(page).toHaveURL(documentsPage);

  const search = page.getByRole("searchbox", { name: "Dokumente durchsuchen" });
  await search.fill(pagedQuery);
  await page.getByRole("button", { name: "Suchen", exact: true }).click();

  const pagedResults = page.locator(".documents-search__result");
  try {
    await expect(pagedResults).toHaveCount(1);
  } catch (error) {
    const loading = await page.getByText("Dokumente werden gesucht …", { exact: true }).isVisible();
    const empty = await page.getByText("Keine passenden Dokumente gefunden.", { exact: true }).isVisible();
    const failed = await page.getByText(/^Die Dokumentensuche ist fehlgeschlagen\./).isVisible();
    const workerBatches = await page.evaluate(() => window.documentSearchMessages.length);

    console.error("Initial document search state", {
      loading, empty, failed, workerBatches, pageErrors: errors.length,
    });
    throw error;
  }
  await expect(pagedResults.getByRole("link")).toHaveAttribute(
    "href",
    `/projects/${fixture.projectId}/files/${fixture.pagedFileId}`,
  );
  const workerMessages = () => page.evaluate(() => window.documentSearchMessages);
  const cold = await workerMessages();
  assert.ok(cold.length >= 2 && cold.every(({ hasSource }) => hasSource));

  await search.fill(textQuery);
  await search.press("Enter");
  const hit = page.getByRole("link", { name: fixture.fileName, exact: true });
  await expect(hit).toBeVisible();
  await expect(page.locator(".documents-search__excerpt mark"))
    .toHaveText("Suchfenster");
  const warm = (await workerMessages()).slice(cold.length);
  assert.equal(warm.length, cold.length);
  assert.ok(warm.every(({ hasSource }) => !hasSource));
  await search.fill("Wärmebrückennachweis");
  await search.press("Enter");
  const excerpt = page.locator(".documents-search__excerpt");
  await expect(excerpt).toContainText("Wärmebrückennachweis Erstfassung");
  const beforeVersionChange = (await workerMessages()).length;
  const stopsBeforeVersionChange = await page.evaluate(() => window.documentSearchStops);
  assert.ok(process.send);
  const replacement = once(process, "message", {
    signal: AbortSignal.timeout(20_000),
  });
  process.send("replace-document-search-version");
  const [replacementMessage] = await replacement;
  assert.equal(replacementMessage, "document-search-version-replaced");
  await expect(excerpt).toContainText("Wärmebrückennachweis Prüffassung");
  await expect(excerpt).not.toContainText("Erstfassung");
  const refreshedBatches = (await workerMessages()).slice(beforeVersionChange);
  const receivedAgain = new Set(refreshedBatches
    .filter(({ hasSource }) => hasSource)
    .map(({ batch }) => batch));
  assert.equal(receivedAgain.size, 1, "Only the revised project's batch is transferred");
  assert.ok(refreshedBatches.some(({ hasSource }) => !hasSource));
  assert.equal(
    await page.evaluate(() => window.documentSearchStops),
    stopsBeforeVersionChange,
    "A file revision does not restart the worker",
  );
  await expect(page).toHaveURL(documentsPage);
  await search.fill(fileNameQuery);
  await search.press("Enter");
  await expect(hit).toBeVisible();
  await expect(page.locator(".documents-search__excerpt")).toHaveCount(0);
  await expect(page).toHaveURL(documentsPage);
  await page.reload();
  await expect(search).toHaveValue("");
  await expect(hit).toHaveCount(0);
  await search.fill(fileNameQuery);
  await search.press("Enter");
  await expect(hit).toBeVisible();
  assert.ok((await workerMessages()).some(({ hasSource }) => hasSource));
  assert.ok(searchRequests.length > 0);
  const privateQueries = [pagedQuery, textQuery, fileNameQuery];
  assert.ok(
    searchRequests.every(
      (request) => privateQueries.every((query) => !request.includes(query)),
    ),
    "Document search terms must stay out of browser requests, including on reload",
  );
  await expect(page.getByRole("link", { name: fixture.projectTitle, exact: true }))
    .toHaveCount(0);
  await hit.click();
  const target = `${server.origin}/projects/${fixture.projectId}/files/${fixture.fileId}`;
  await expect(page).toHaveURL(target);
  await expect(page.getByRole("heading", { name: "Projektanhänge", exact: true }))
    .toBeVisible();
  const pdf = page.frameLocator('iframe[title="PDF ansehen"]');
  await expect(pdf.locator('.page[data-page-number="1"] canvas')).toBeVisible();
  await page.reload();
  await expect(pdf.locator('.page[data-page-number="1"] canvas')).toBeVisible();
  await expect(page.getByText(fixture.projectTitle, { exact: true }))
    .toHaveCount(0);
  await page.goto(`${server.origin}/projects/${fixture.projectId}`);
  await expect(page.getByRole("heading", { name: "404", exact: true }))
    .toBeVisible();
  await page.goto(
    `${server.origin}/projects/${fixture.deniedProjectId}/files/${fixture.deniedFileId}`,
  );
  await expect(page.getByRole("heading", { name: "404", exact: true }))
    .toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const originalImage = await openAndDownloadMedia(
    page,
    image,
    "Bilder",
    (scope) => scope.getByRole("img", { name: image.name, exact: true }),
    async (resource) => {
      await expect.poll(() => resource.evaluate((img) => img.naturalWidth)).toBe(192);
    },
  );
  const originalVideo = await openAndDownloadMedia(
    page,
    video,
    "Video",
    (scope) => scope.getByLabel(video.name, { exact: true }),
    async (resource) => {
      await expect.poll(() => resource.evaluate((element) => element.videoWidth)).toBe(64);
      await resource.evaluate(async (element) => {
        element.muted = true;
        await element.play();
      });
      await expect.poll(() => resource.evaluate((element) => element.currentTime)).toBeGreaterThan(0);
    },
  );

  await page.goto(documentsPage);
  await search.fill(fileNameQuery);
  await search.press("Enter");
  await expect(hit).toBeVisible();
  const scanHit = page.getByRole("link", { name: scan.name, exact: true });
  const scanResult = page.locator(".documents-search__result").filter({ has: scanHit });
  for (const query of scanQueries) {
    await search.fill(query);
    await search.press("Enter");
    await expect(scanResult.locator(".documents-search__excerpt mark")).toHaveText(query);
  }

  const scanTab = await readerContext.newPage();
  const scanUrl = new URL(await scanHit.getAttribute("href"), server.origin);
  await scanTab.goto(scanUrl.href);
  const scanFrame = scanTab.frameLocator('iframe[title="PDF ansehen"]');
  const originalScan = scanFrame.locator('.page[data-page-number="1"] canvas');
  await expect(originalScan).toBeVisible();

  const [scanDownload] = await Promise.all([
    scanTab.waitForEvent("download", { timeout: 20_000 }),
    scanFrame.locator("#downloadButton").click(),
  ]);
  assert.equal(scanDownload.suggestedFilename(), scan.name);
  assert.deepEqual(await readFile(await scanDownload.path()), scan.buffer);

  const initialStops = await page.evaluate(() => window.documentSearchStops);
  const acknowledgement = once(process, "message", {
    signal: AbortSignal.timeout(20_000),
  });
  process.send("revoke-document-search");
  const [message] = await acknowledgement;
  assert.equal(message, "document-search-revoked");
  await expect(originalImage).toHaveCount(0);
  await expect(originalVideo).toHaveCount(0);
  await expect(originalScan).toHaveCount(0);
  await expect(scanHit).toHaveCount(0);
  await search.fill(fileNameQuery);
  await search.press("Enter");
  await expect(hit).toHaveCount(0);
  assert.ok(
    searchRequests.every((request) => scanQueries.every((query) => !request.includes(query))),
    "OCR search terms must stay out of browser requests",
  );
  await expect.poll(() => page.evaluate(() => window.documentSearchStops))
    .toBeGreaterThan(initialStops);

  await checkProjectPalette(page, projectMenu);
  assert.deepEqual(errors, []);
  console.log(`Chromium reused ${warm.length} document batches, replaced only one project's batch after a file change, and discarded the worker on live revocation.`);
  console.log(
    "Chromium showed only the granted project in the command palette and removed it after live revocation.",
  );
} finally {
  await browser?.close();
  await server.close();
}
