import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { Plugin } from "vite";
import {
  OCR_ASSET_DIRECTORY,
  OCR_CORE_FILE,
  OCR_LANGUAGES,
  OCR_WORKER_FILE,
} from "../app/lib/pdfOcrAssets.ts";

const resolvePackageFile = createRequire(import.meta.url).resolve;
const workerLicense = `${OCR_WORKER_FILE}.LICENSE.txt`;
const files = new Map([
  [OCR_WORKER_FILE, `tesseract.js/dist/${OCR_WORKER_FILE}`],
  [workerLicense, `tesseract.js/dist/${workerLicense}`],
  [OCR_CORE_FILE, `tesseract.js-core/${OCR_CORE_FILE}`],
  ...OCR_LANGUAGES.map((language) => [
    `${language}.traineddata.gz`,
    `@tesseract.js-data/${language}/4.0.0_best_int/${language}.traineddata.gz`,
  ] as const),
]);

export function pdfOcrAssetsPlugin(): Plugin {
  return {
    name: "sortsys-pdf-ocr-assets",

    configureServer(server) {
      const prefix = server.config.base + OCR_ASSET_DIRECTORY;

      server.middlewares.use(async (request, response, next) => {
        const pathname = request.url?.split("?")[0] ?? "";
        if (!pathname.startsWith(prefix)) return next();

        const name = pathname.slice(prefix.length);
        const file = files.get(name);
        if (!file) {
          response.statusCode = 404;
          response.end();
          return;
        }

        if (request.method !== "GET" && request.method !== "HEAD") {
          response.statusCode = 405;
          response.setHeader("Allow", "GET, HEAD");
          response.end();
          return;
        }

        try {
          const bytes = await readFile(resolvePackageFile(file));
          const type = name === workerLicense
            ? "text/plain; charset=utf-8"
            : name.endsWith(".js")
              ? "application/javascript"
              : "application/octet-stream";
          response.setHeader("Content-Type", type);
          response.setHeader("Content-Length", bytes.length);
          response.setHeader("X-Content-Type-Options", "nosniff");
          response.end(request.method === "HEAD" ? undefined : bytes);
        } catch (error) {
          next(error);
        }
      });
    },

    async generateBundle() {
      if (this.environment.config.build.ssr) return;

      for (const [name, file] of files) {
        this.emitFile({
          type: "asset",
          fileName: OCR_ASSET_DIRECTORY + name,
          source: await readFile(resolvePackageFile(file)),
        });
      }
    },
  };
}
