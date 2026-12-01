import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { chromium } from "playwright";
import { build, preview } from "vite";
import { OCR_ASSET_DIRECTORY, OCR_WORKER_FILE } from "../app/lib/pdfOcrAssets.ts";
import { embeddedText, makeScanImage, makeScanPdf, scanLines } from "./e2e/fixtures/scanPdf.mjs";
import { pdfOcrAssetsPlugin } from "./pdfOcrAssetsPlugin.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixture = "scripts/e2e/fixtures/inspectPdf.html";

test("Document inspection reads PDF and photo text locally in the production bundle", async () => {
  const outDir = await mkdtemp(join(tmpdir(), "sortsys-pdf-ocr-"));
  let browser;
  let server;

  try {
    const config = { root, configFile: false, logLevel: "error" };
    await build({
      ...config,
      plugins: [pdfOcrAssetsPlugin()],
      worker: { format: "es" },
      build: { outDir, rollupOptions: { input: join(root, fixture) } },
    });
    server = await preview({
      ...config,
      build: { outDir },
      preview: {
        host: "127.0.0.1",
        port: 0,
        headers: {
          "Content-Security-Policy": [
            "default-src 'none'",
            "script-src 'self' 'wasm-unsafe-eval'",
            "connect-src 'self'",
            "worker-src 'self'",
            "img-src 'self' blob: data:",
          ].join("; "),
        },
      },
    });
    const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
    browser = await chromium.launch({ executablePath: process.env.SORTSYS_E2E_CHROMIUM });
    const context = await browser.newContext({ serviceWorkers: "block" });
    const requested = [];
    const external = [];
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.origin === origin) {
        requested.push(url.pathname);
        return route.continue();
      }

      external.push(url.origin);
      return route.abort();
    });

    const generator = await context.newPage();
    const textPdf = await makeScanPdf(generator, ["text"]);
    const scanPdf = await makeScanPdf(generator, ["scan"]);
    const markedPdf = await makeScanPdf(generator, ["marked"]);
    const mixedPdf = await makeScanPdf(generator, ["scan", ...Array(10).fill("text"), "scan"]);
    const photos = await Promise.all([
      ["image/jpeg", 90],
      ["image/png", 180],
      ["image/webp", 0],
    ].map(async ([mime, rotation]) => {
      const url = await makeScanImage(generator, mime, rotation);
      assert.ok(url.startsWith(`data:${mime};base64,`));
      return { bytes: [...Buffer.from(url.split(",")[1], "base64")], mime, rotation };
    }));
    await generator.close();

    const page = await context.newPage();
    await page.addInitScript(() => {
      const postMessage = Worker.prototype.postMessage;
      const terminate = Worker.prototype.terminate;
      const recognizers = new WeakSet();
      window.closedRecognizers = 0;

      Worker.prototype.postMessage = function (message, ...options) {
        postMessage.call(this, message, ...options);
        if (!(message instanceof Blob) && !(message?.image instanceof Blob)) return;

        recognizers.add(this);
        if (window.cancelOnRecognition) queueMicrotask(window.cancelOcrFixture);
      };

      Worker.prototype.terminate = function () {
        if (recognizers.delete(this)) window.closedRecognizers++;
        return terminate.call(this);
      };
    });
    await page.goto(`${origin}/${fixture}`);
    await page.waitForFunction(() => typeof window.inspectOcrFixture === "function");
    const inspect = (pdf) => page.evaluate((bytes) => window.inspectOcrFixture(bytes), [...pdf]);
    const inspectPhoto = (photo) => page.evaluate(({ bytes, mime }) => {
      return window.inspectOcrFixture(bytes, "aufnahme", mime);
    }, photo);

    assert.deepEqual(await inspect(textPdf), {
      pages: 1,
      text: embeddedText,
      textMethod: "pdfjs-browser",
    });
    const earlyOcrRequests = requested.filter((path) => /\/pdfOcr[.-]|\/ocr\//.test(path));
    assert.deepEqual(earlyOcrRequests, [], "Text-only PDFs must not load OCR assets");

    const scanned = await inspect(scanPdf);
    assert.equal(scanned.pages, 1);
    assert.equal(scanned.textMethod, "pdfjs-tesseract-browser");
    for (const line of scanLines) assert.ok(scanned.text.includes(line), scanned.text);

    const marked = await inspect(markedPdf);
    assert.match(marked.text, /\bSeite 1\b/);
    assert.match(marked.text, /Müller/, "A page label must not hide the scan");

    const mixed = await inspect(mixedPdf);
    assert.equal(mixed.pages, 12);
    assert.equal(mixed.text.match(/Müller/g)?.length, 2);
    assert.equal(mixed.text.match(/Embedded inspection report/g)?.length, 10);

    const aborted = await page.evaluate(async (bytes) => {
      window.cancelOnRecognition = true;
      try {
        await window.inspectOcrFixture(bytes);
        return null;
      } catch (error) {
        return error.name;
      } finally {
        window.cancelOnRecognition = false;
      }
    }, [...scanPdf]);
    assert.equal(aborted, "AbortError");
    assert.equal(await page.evaluate(() => window.closedRecognizers), 4);

    const assertThumbnail = (result, width, height) => {
      assert.equal(result.thumbnail.type, "image/webp");
      assert.ok(result.thumbnail.size > 0);
      assert.equal(result.width, width);
      assert.equal(result.height, height);
    };

    for (const photo of photos) {
      const result = await inspectPhoto(photo);
      const sideways = Math.abs(photo.rotation) === 90;
      assertThumbnail(result, sideways ? 149 : 400, sideways ? 400 : 149);
      assert.equal(result.textMethod, "image-tesseract-browser");
      for (const line of scanLines) assert.ok(result.text.includes(line), result.text);
    }
    assert.equal(await page.evaluate(() => window.closedRecognizers), 7);

    await context.route("**/eng.traineddata.gz", (route) => route.abort());
    const unavailable = await inspectPhoto(photos[0]);
    assertThumbnail(unavailable, 149, 400);
    assert.equal(unavailable.textFailed, true);
    assert.equal(unavailable.text, undefined);
    assert.deepEqual(await inspect(scanPdf), { pages: 1, textFailed: true });
    assert.deepEqual(await inspect(markedPdf), {
      pages: 1,
      text: "Seite 1",
      textMethod: "pdfjs-browser",
    });
    assert.equal(await page.evaluate(() => window.closedRecognizers), 10);
    assert.deepEqual(external, []);

    const workerLicense = `${OCR_WORKER_FILE}.LICENSE.txt`;
    const originalLicense = createRequire(import.meta.url).resolve(
      `tesseract.js/dist/${workerLicense}`,
    );
    const license = await context.request.get(`${origin}/${OCR_ASSET_DIRECTORY}${workerLicense}`);
    assert.ok(license.ok());
    assert.deepEqual(await license.body(), await readFile(originalLicense));
  } finally {
    await browser?.close();
    await server?.close();
    await rm(outDir, { recursive: true, force: true });
  }
});
