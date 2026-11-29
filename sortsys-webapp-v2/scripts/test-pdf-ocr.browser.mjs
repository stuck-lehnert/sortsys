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
import { embeddedText, makeScanPdf, scanLines } from "./e2e/fixtures/scanPdf.mjs";
import { pdfOcrAssetsPlugin } from "./pdfOcrAssetsPlugin.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixture = "scripts/e2e/fixtures/inspectPdf.html";

test("PDF inspection reads text and raster pages locally in the production bundle", async () => {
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
    await generator.close();

    const page = await context.newPage();
    await page.addInitScript(() => {
      const postMessage = Worker.prototype.postMessage;
      const terminate = Worker.prototype.terminate;
      const recognizers = new WeakSet();
      window.closedRecognizers = 0;

      Worker.prototype.postMessage = function (message, ...options) {
        postMessage.call(this, message, ...options);
        if (!(message instanceof Blob)) return;

        recognizers.add(this);
        if (window.cancelOnRecognition) queueMicrotask(window.cancelPdfFixture);
      };

      Worker.prototype.terminate = function () {
        if (recognizers.delete(this)) window.closedRecognizers++;
        return terminate.call(this);
      };
    });
    await page.goto(`${origin}/${fixture}`);
    await page.waitForFunction(() => typeof window.inspectPdfFixture === "function");
    const inspect = (pdf) => page.evaluate((bytes) => window.inspectPdfFixture(bytes), [...pdf]);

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
        await window.inspectPdfFixture(bytes);
        return null;
      } catch (error) {
        return error.name;
      } finally {
        window.cancelOnRecognition = false;
      }
    }, [...scanPdf]);
    assert.equal(aborted, "AbortError");
    assert.equal(await page.evaluate(() => window.closedRecognizers), 4);

    await context.route("**/eng.traineddata.gz", (route) => route.abort());
    assert.deepEqual(await inspect(scanPdf), { pages: 1, textFailed: true });
    assert.deepEqual(await inspect(markedPdf), {
      pages: 1,
      text: "Seite 1",
      textMethod: "pdfjs-browser",
    });
    assert.equal(await page.evaluate(() => window.closedRecognizers), 6);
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
