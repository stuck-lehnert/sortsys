import assert from "node:assert/strict";
import { test } from "node:test";
import { chromium, expect } from "playwright/test";
import { createFixtureServer } from "./browser-support.mjs";

async function withDeliveryEdit(run, { unavailableProduct = false, scopedDetails = false } = {}) {
  const server = await createFixtureServer();
  const browser = await chromium.launch({ executablePath: process.env.SORTSYS_E2E_CHROMIUM });

  try {
    const context = await browser.newContext();
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === server.origin ? route.continue() : route.abort(),
    );

    const query = new URLSearchParams();
    if (unavailableProduct) query.set("unavailableProduct", "");
    if (scopedDetails) query.set("scopedDetails", "");

    await page.goto(`${server.origin}/crypto.html?${query}`);
    await page.waitForFunction(() => window.cryptoFixture);
    await page.evaluate(() => window.cryptoFixture.showDeliveryEdit());
    if (scopedDetails) {
      await run({ page });
      assert.deepEqual(errors, []);
      return;
    }

    await page.getByRole("button", { name: "Lieferschein öffnen", exact: true }).click();
    await page.waitForFunction(() => window.cryptoFixture.releaseDeliveryProduct);

    const form = page.getByRole("dialog", { name: "Lieferschein bearbeiten", exact: true });
    const save = form.getByRole("button", { name: "Speichern", exact: true });
    await run({ page, form, save });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await server.close();
  }
}

test("a delivery note cannot be saved before its existing lines are initialized", async () => {
  await withDeliveryEdit(async ({ page, form, save }) => {
    await expect(save).toBeDisabled();
    assert.deepEqual(await page.evaluate(() => window.cryptoFixture.deliverySaves()), []);

    await page.evaluate(() => window.cryptoFixture.releaseDeliveryProduct());
    await expect(form.getByRole("spinbutton", { name: /Anzahl/ })).toHaveValue("2");
    await expect(save).toBeEnabled();
    await save.click();
    await expect(form).toBeHidden();

    const saves = await page.evaluate(() => window.cryptoFixture.deliverySaves());
    assert.equal(saves.length, 1);
    assert.deepEqual(saves[0].data.records, [{ id: "3", productId: "4", quantity: 24, unit: "Paket" }]);
  });
});

test("editing a delivery note preserves lines whose catalogue entries are unavailable", async () => {
  await withDeliveryEdit(async ({ page, form, save }) => {
    await page.evaluate(() => window.cryptoFixture.releaseDeliveryProduct());
    await expect(form.getByText("Produktstammdaten nicht verfügbar. Die Position bleibt unverändert.")).toBeVisible();
    await expect(form.getByText("Befestigung", { exact: true })).toHaveCount(0);
    await form.getByRole("textbox", { name: "Kommentar", exact: true }).fill("Baustellenbereich korrigiert");
    await save.click();
    await expect(form).toBeHidden();

    const saves = await page.evaluate(() => window.cryptoFixture.deliverySaves());
    assert.equal(saves.length, 1);
    assert.equal(saves[0].data.comment, "Baustellenbereich korrigiert");
    assert.deepEqual(saves[0].data.records, [{ id: "3", productId: "4", quantity: 24, unit: "Paket" }]);
  }, { unavailableProduct: true });
});

test("delivery note actions follow the selected project's rights", async () => {
  await withDeliveryEdit(async ({ page }) => {
    const actions = page.getByRole("button", { name: "Aktionen", exact: true });
    const edit = page.getByRole("menuitem", { name: "Bearbeiten", exact: true });
    const remove = page.getByRole("menuitem", { name: "Löschen", exact: true });
    const form = page.getByRole("dialog", { name: "Lieferschein bearbeiten", exact: true });

    await expect(page.getByText("Lieferschein #2", { exact: true })).toBeVisible();
    await actions.click();
    await expect(page.getByRole("menuitem", { name: "PDF", exact: true })).toBeVisible();
    await expect(edit).toHaveCount(0);
    await expect(remove).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+e");
    await expect(form).toHaveCount(0);

    await page.getByRole("link", { name: "Zum bearbeitbaren Lieferschein" }).click();
    await expect(page.getByText("Lieferschein #1", { exact: true })).toBeVisible();
    await actions.click();
    await expect(edit).toBeVisible();
    await expect(remove).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Control+e");
    await expect(form).toBeVisible();
  }, { scopedDetails: true });
});
