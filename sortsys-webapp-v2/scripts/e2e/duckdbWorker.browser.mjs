import assert from "node:assert/strict";
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright/test";
import { applicationServer } from "./applicationServer.mjs";

const build = resolve(process.env.SORTSYS_E2E_APPLICATION_BUILD ?? "build/client");
const files = await readdir(resolve(build, "assets"));
const driverModule = files.find((file) => /^duckdbBrowser-.+\.js$/.test(file));
assert.ok(driverModule, "The production build must contain the database driver");

const server = await applicationServer(build, "http://127.0.0.1:1");
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.SORTSYS_E2E_CHROMIUM,
    args: ["--no-sandbox"],
  });

  for (const event of ["error", "messageerror"]) {
    const page = await browser.newPage();
    try {
      await page.goto(`${server.origin}/icon.svg`);
      const outcome = await page.evaluate(async ({ url, event }) => {
        let worker;
        const NativeWorker = globalThis.Worker;
        globalThis.Worker = class extends NativeWorker {
          constructor(...args) {
            super(...args);
            worker = this;
          }
        };

        const { createDuckDriver } = await import(url);
        const driver = await createDuckDriver();
        const result = await driver.connection.query("SELECT 42 AS answer");
        const answer = result.toArray()[0].answer;
        const statement = await driver.connection.prepare("SELECT ? AS answer");
        const prepared = (await statement.query(8)).toArray()[0].answer;

        async function settlement(operation) {
          let timeout;
          try {
            return await Promise.race([
              operation.then(() => "resolved", () => "rejected"),
              new Promise((resolve) => {
                timeout = setTimeout(() => resolve("pending"), 1_000);
              }),
            ]);
          } finally {
            clearTimeout(timeout);
          }
        }

        const pending = settlement(statement.query(42));
        worker.terminate();
        worker.dispatchEvent(event === "error"
          ? new ErrorEvent("error", { message: "Test worker stopped" })
          : new MessageEvent("messageerror"));

        const [inFlight, subsequent, closed] = await Promise.all([
          pending,
          settlement(driver.connection.query("SELECT 42")),
          settlement(driver.close()),
        ]);
        const reopened = await createDuckDriver();
        try {
          const result = await reopened.connection.query("SELECT 73 AS answer");
          return {
            answer,
            prepared,
            inFlight,
            subsequent,
            closed,
            reopened: result.toArray()[0].answer,
          };
        } finally {
          await reopened.close();
        }
      }, { url: `/assets/${driverModule}`, event });

      assert.deepEqual(outcome, {
        answer: 42,
        prepared: 8,
        inFlight: "rejected",
        subsequent: "rejected",
        closed: "resolved",
        reopened: 73,
      }, event);
      console.log(`${event}: active and later queries reject; a new worker works`);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  await server.close();
}
