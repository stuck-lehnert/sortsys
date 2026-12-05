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

async function exercise(canRetire, run) {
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
    await page.evaluate((canRetire) =>
      window.cryptoFixture.showOfferRetirement({ canRetire }), canRetire,
    );

    const offer = page.getByRole("dialog", { name: "Angebot", exact: true });
    await expect(offer.getByText("ANG-34", { exact: true })).toBeVisible();
    await run(page, offer);
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}

const deleteName = { name: "Angebot löschen", exact: true };
const calls = (page) => page.evaluate(() => window.cryptoFixture.offerRetirement.calls);
const settle = (page, accepted) => page.evaluate((result) =>
  window.cryptoFixture.offerRetirement.settleSubmission(result), accepted,
);

test("editing an offer alone does not expose the deletion action", async () => {
  await exercise(false, async (page, offer) => {
    await expect(offer.getByRole("button", { name: "Leistungsumfang beginnen" })).toBeVisible();
    await expect(offer.getByRole("button", deleteName)).toHaveCount(0);
    assert.deepEqual(await calls(page), { prepared: 0, submitted: 0 });
  });
});

test("offer deletion requires confirmation and leaves a rejected offer open", async () => {
  await exercise(true, async (page, offer) => {
    const remove = offer.getByRole("button", deleteName);
    const confirm = page.getByRole("dialog", { name: "Angebot löschen?" });
    const submit = confirm.getByRole("button", deleteName);
    const cancel = confirm.getByRole("button", { name: "Abbrechen", exact: true });

    await remove.click();
    await expect(confirm.getByText("Fenstersanierung", { exact: true })).toBeVisible();
    await expect(confirm.getByText(/Die Nummer bleibt belegt/)).toBeVisible();
    await cancel.click();
    await expect(confirm).toBeHidden();
    assert.deepEqual(await calls(page), { prepared: 1, submitted: 0 });

    await remove.click();
    await submit.click();
    await expect(submit).toBeDisabled();
    await expect(cancel).toBeDisabled();
    assert.deepEqual(await calls(page), { prepared: 2, submitted: 1 });
    await settle(page, false);
    await expect(confirm.getByRole("alert")).toHaveText("Das Angebot wurde inzwischen geändert.");
    await cancel.click();
    await expect(offer).toBeVisible();

    await remove.click();
    await submit.click();
    await expect(submit).toBeDisabled();
    await settle(page, true);
    await expect(confirm).toBeHidden();
    await expect(offer).toBeHidden();
    assert.deepEqual(await calls(page), { prepared: 3, submitted: 2 });
  });
});

test("losing deletion permission closes the confirmation without submitting", async () => {
  await exercise(true, async (page, offer) => {
    const remove = offer.getByRole("button", deleteName);
    const confirm = page.getByRole("dialog", { name: "Angebot löschen?" });

    await remove.click();
    await expect(confirm.getByRole("button", deleteName)).toBeEnabled();
    await page.evaluate(() => window.cryptoFixture.offerRetirement.setAllowed(false));

    await expect(confirm).toBeHidden();
    await expect(offer).toBeVisible();
    await expect(remove).toHaveCount(0);

    await page.evaluate(() => window.cryptoFixture.offerRetirement.setAllowed(true));
    await expect(remove).toBeVisible();
    await expect(confirm).toBeHidden();
    assert.deepEqual(await calls(page), { prepared: 1, submitted: 0 });
  });
});

test("preparation started before revocation cannot reopen the confirmation", async () => {
  await exercise(true, async (page, offer) => {
    const remove = offer.getByRole("button", deleteName);
    const confirm = page.getByRole("dialog", { name: "Angebot löschen?" });

    await page.evaluate(() => window.cryptoFixture.offerRetirement.holdPreparation());
    await remove.click();
    assert.deepEqual(await calls(page), { prepared: 1, submitted: 0 });

    await page.evaluate(() => window.cryptoFixture.offerRetirement.setAllowed(false));
    await expect(remove).toHaveCount(0);
    await page.evaluate(() => window.cryptoFixture.offerRetirement.setAllowed(true));
    await expect(remove).toBeVisible();
    await page.evaluate(async () => {
      window.cryptoFixture.offerRetirement.releasePreparation();
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });

    await expect(confirm).toBeHidden();
    assert.deepEqual(await calls(page), { prepared: 1, submitted: 0 });
  });
});
