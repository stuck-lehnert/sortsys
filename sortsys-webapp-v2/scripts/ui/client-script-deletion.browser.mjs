import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { chromium, expect } from "playwright/test";
import { createFixtureServer } from "./browser-support.mjs";

let browser;
let server;

before(async () => {
  server = await createFixtureServer();
  browser = await chromium.launch({
    executablePath: process.env.SORTSYS_E2E_CHROMIUM,
  });
});

after(async () => {
  await browser?.close();
  await server?.close();
});

async function exercise(options, run) {
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/*", (route) =>
    new URL(route.request().url()).origin === server.origin
      ? route.continue()
      : route.abort("blockedbyclient"),
  );

  try {
    await page.goto(`${server.origin}/crypto.html`);
    await page.waitForFunction(() => window.cryptoFixture?.showClientScripts);
    await page.evaluate(
      (settings) => window.cryptoFixture.showClientScripts(settings),
      options,
    );

    const first = page.getByRole("button", { name: /Fixture script/ });
    const editor = page.locator(".script-editor-tile");
    await first.click();
    await expect(
      editor.getByRole("heading", { name: "Fixture script" }),
    ).toBeVisible();

    await run(page, first, editor);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

const deleteName = { name: "Löschen", exact: true };

function requestedDeletions(page) {
  return page.evaluate(() => window.cryptoFixture.requestedScriptDeletions());
}

test("an account that can edit scripts is not offered deletion without the separate right", async () => {
  await exercise({ actions: ["read", "update"] }, async (page, _first, editor) => {
    await expect(
      editor.getByRole("button", { name: "Bearbeiten", exact: true }),
    ).toBeVisible();
    await expect(editor.getByRole("button", deleteName)).toHaveCount(0);
    assert.deepEqual(await requestedDeletions(page), []);
  });
});

test("deleting the selected script closes its editor and removes it from the list", async () => {
  await exercise({}, async (page, first, editor) => {
    await editor.getByRole("button", deleteName).click();
    const confirmation = page.getByRole("dialog", { name: "Skript löschen" });
    await confirmation.getByRole("button", deleteName).click();

    await expect(first).toHaveCount(0);
    await expect(editor).toHaveCount(0);
    assert.deepEqual(await requestedDeletions(page), ["7"]);
  });
});

test("deleting a script requires confirmation and leaves a newer selection open", async () => {
  await exercise({ twoScripts: true, holdDelete: true }, async (page, first, editor) => {
    const remove = editor.getByRole("button", deleteName);
    const confirmation = page.getByRole("dialog", {
      name: "Skript löschen",
      exact: true,
    });
    await remove.click();
    await expect(confirmation).toContainText("Fixture script");
    await confirmation.getByRole("button", { name: "Abbrechen", exact: true }).click();
    await expect(confirmation).toBeHidden();
    await expect(first).toBeVisible();
    assert.deepEqual(await requestedDeletions(page), []);

    await remove.click();
    await confirmation.getByRole("button", deleteName).click();
    await expect.poll(() => requestedDeletions(page)).toEqual(["7"]);

    const second = page.getByRole("button", { name: /Second script/ });
    const secondHeading = editor.getByRole("heading", { name: "Second script" });
    await second.click();
    await expect(secondHeading).toBeVisible();
    await expect(first).toBeVisible();
    await page.evaluate(() => window.cryptoFixture.releaseScriptDelete());

    await expect(first).toHaveCount(0);
    await expect(second).toBeVisible();
    await expect(secondHeading).toBeVisible();
    assert.deepEqual(await requestedDeletions(page), ["7"]);
  });
});
