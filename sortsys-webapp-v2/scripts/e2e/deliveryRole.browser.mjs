import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { chromium, expect as playwrightExpect } from "playwright/test";
import { applicationServer } from "./applicationServer.mjs";

assert.equal(process.env.SORTSYS_DISPOSABLE_AUTH_TEST, "1");
assert.equal(process.env.SORTSYS_NATIVE_BROWSER, "1");
const fixture = JSON.parse(await readFile(process.argv[2], "utf8"));
const endpoints = JSON.parse(process.env.SORTSYS_AUTH_TEST_ENDPOINTS);
assert.equal(endpoints.length, 2);
assert.ok(fixture.tenant);

const expect = playwrightExpect.configure({ timeout: 35_000 });
const directory = new URL("../../build/client", import.meta.url).pathname;
const notes = "/products/deliveryNotes";
const servers = [];
let browser;

async function login(endpoint, { username, password }) {
  const server = await applicationServer(directory, endpoint);
  servers.push(server);
  const context = await browser.newContext({
    locale: "de-DE",
    viewport: { width: 1440, height: 1000 },
  });
  const page = await context.newPage();

  await page.goto(`${server.origin}/auth/login`);
  await page.getByRole("textbox", { name: /^Nutzername/ }).fill(`${username}@${fixture.tenant}`);
  await page.getByLabel(/^Passwort/).fill(password);
  await page.getByRole("button", { name: "Anmelden", exact: true }).click();
  await expect(page.getByRole("link", { name: "Einstellungen", exact: true })).toBeVisible();

  return { page, origin: server.origin };
}

async function trackAccessChange({ page, origin }, change, operation) {
  const started = performance.now();
  const calls = new Map();

  function onRequest(request) {
    const url = new URL(request.url());
    if (url.origin !== origin) return;

    const procedure = /^\/api\/v2\/([\w.,]+)$/.exec(url.pathname)?.[1];
    if (!procedure) return;

    calls.set(request, { procedure, started: performance.now() });
  }

  function onResponse(response) {
    const entry = calls.get(response.request());
    if (!entry) return;

    entry.status = response.status();
    entry.ms = Math.round(performance.now() - entry.started);
  }

  page.on("request", onRequest);
  page.on("response", onResponse);
  try {
    await operation();
  } finally {
    page.off("request", onRequest);
    page.off("response", onResponse);

    const timing = [...calls.values()].map(({ procedure, status, ms }) => ({
      procedure, status, ms,
    }));
    console.log(JSON.stringify({ change, ms: Math.round(performance.now() - started), calls: timing }));
  }
}

try {
  browser = await chromium.launch({
    executablePath: process.env.SORTSYS_E2E_CHROMIUM,
  });
  const owner = await login(endpoints[0], fixture.owner);
  const { page: member, origin: memberOrigin } = await login(endpoints[1], fixture.member);
  const documentLink = ({ id }) => member.locator(`a[href="${notes}/${id}"]`);

  console.log("Delivery role UI: checking the baseline before assignment.");
  await member.goto(`${memberOrigin}${notes}`);
  await expect(documentLink(fixture.retained)).toBeVisible();
  await expect(documentLink(fixture.first)).toHaveCount(0);

  await owner.page.goto(`${owner.origin}/admin?tab=security`);
  await expect(owner.page.getByRole("heading", { name: "Benutzerzugang", exact: true }))
    .toBeVisible();
  const picker = owner.page.getByRole("combobox", { name: "Benutzerkonto", exact: true });
  await expect(picker).toBeEnabled();
  await picker.fill(fixture.member.username);
  const memberOption = owner.page.getByRole("option").filter({ hasText: fixture.member.username });
  await expect(memberOption).toBeVisible();
  const optionId = await memberOption.getAttribute("id");
  assert.ok(optionId);

  await picker.press("ArrowDown");
  await expect(picker).toHaveAttribute("aria-activedescendant", optionId);
  await picker.press("Enter");

  const label = /^Lieferscheine projektübergreifend/;
  const role = owner.page.getByRole("checkbox", { name: label });
  const purchase = owner.page.getByRole("checkbox", { name: /^Einkauf / });
  const save = owner.page.getByRole("button", { name: "Berechtigungen speichern", exact: true });
  const saveError = owner.page.getByText(/^Die Aktion konnte nicht abgeschlossen werden\./);

  async function changeRole(enabled) {
    await expect(role).toBeEnabled();
    await expect(role).toBeChecked({ checked: !enabled });
    await owner.page.getByText(label).click();
    await expect(role).toBeChecked({ checked: enabled });
    await expect(save).toBeEnabled();

    await trackAccessChange(owner, enabled ? "assign" : "revoke", async () => {
      await save.click();

      // Assignment backfills legacy labels; revocation rotates the affected keys.
      // Wait for a terminal UI state, not for a particular background request.
      await expect.poll(async () => (await saveError.isVisible()) || (await role.isEnabled()), {
        message: "Wait for the access change to settle in the admin panel",
        timeout: 120_000,
      }).toBe(true);
      await expect(saveError).toHaveCount(0);
      await expect(role).toBeEnabled();
      await expect(save).toBeDisabled();
      await expect(role).toBeChecked({ checked: enabled });
      await expect(purchase).not.toBeChecked();
    });
  }

  console.log("Delivery role UI: assigning only the new role.");
  await changeRole(true);
  await expect(documentLink(fixture.first)).toBeVisible();
  await expect(documentLink(fixture.denied)).toHaveCount(0);
  await expect(member.getByRole("link", { name: "Händler", exact: true })).toHaveCount(0);

  const create = member.getByRole("dialog", { name: "Lieferschein schreiben", exact: true });
  const project = create.getByRole("combobox", { name: /^Projekt(?:\s*\*)?$/ });
  const cancelCreation = create.getByRole("button", { name: "Abbrechen", exact: true })
    .filter({ hasText: /^Abbrechen$/ });

  async function openCreation() {
    await member.keyboard.press("Control+k");
    const palette = member.getByRole("dialog", { name: "Befehlspalette", exact: true });
    await palette.getByRole("searchbox", { name: "Befehl oder Suche" }).fill(">Lieferschein");
    await palette.getByRole("option").getByText("Lieferschein", { exact: true }).click();
    await expect(project).toBeVisible();
  }

  await openCreation();
  await project.fill(fixture.allowedProject);
  await expect(member.getByRole("option").filter({ hasText: fixture.allowedProject })).toBeVisible();
  await project.fill(fixture.privateProjectNumber);
  const target = member.getByRole("option").filter({ hasText: fixture.privateProject });
  await expect(target).toContainText(fixture.privateProjectNumber);
  await project.fill(fixture.deniedProject);
  await expect(target).toHaveCount(0);
  await expect(member.getByRole("option").filter({ hasText: fixture.deniedProject })).toHaveCount(0);

  await project.fill(fixture.privateProjectNumber);
  await target.click();
  const privateLabel = `${fixture.privateProjectNumber} · ${fixture.privateProject}`;
  await expect(create.getByText(privateLabel, { exact: true })).toBeVisible();
  await cancelCreation.click();

  console.log("Delivery role UI: changing a price without opening private project master data.");
  await documentLink(fixture.first).click();
  await expect(member.getByText(fixture.first.comment, { exact: true })).toBeVisible();
  await expect(member.getByText(/25,00\s*€/).first()).toBeVisible();
  await expect(member.getByText(fixture.privateProject, { exact: true })).toHaveCount(0);

  const actions = member.getByRole("button", { name: "Aktionen", exact: true });
  const edit = member.getByRole("menuitem", { name: "Bearbeiten", exact: true });
  await actions.click();
  await expect(member.getByRole("menuitem", { name: "Löschen", exact: true })).toHaveCount(0);
  await edit.click();

  const form = member.getByRole("dialog", { name: "Lieferschein bearbeiten", exact: true });
  const comment = form.getByRole("textbox", { name: "Kommentar", exact: true });
  const price = form.getByRole("spinbutton", { name: "Preis pro Einheit", exact: true });
  await expect(comment).toHaveValue(fixture.first.comment);
  await expect(form.getByText(privateLabel, { exact: true })).toBeVisible();
  await comment.fill(fixture.editedComment);
  await price.fill("15");
  await form.getByRole("button", { name: "Speichern", exact: true }).click();
  await expect(form).toBeHidden();
  await expect(member.getByText(fixture.editedComment, { exact: true })).toBeVisible();
  await expect(member.getByText(/30,00\s*€/).first()).toBeVisible();

  console.log("Delivery role UI: revoking with a project search and the detail open.");
  await openCreation();
  await project.fill(fixture.privateProjectNumber);
  await expect(target).toBeVisible();

  await changeRole(false);
  // The project picker belongs to the old data context and closes on revocation.
  await expect(create).toBeHidden();
  await expect(target).toHaveCount(0);
  await expect(member.getByText(privateLabel, { exact: true })).toHaveCount(0);
  await expect(member.getByText("Die angeforderte Ressource konnte nicht aufgelöst werden.")).toBeVisible();
  await expect(member.getByText(fixture.editedComment, { exact: true })).toHaveCount(0);

  await member.goto(`${memberOrigin}${notes}`);
  await expect(documentLink(fixture.retained)).toBeVisible();
  await expect(documentLink(fixture.first)).toHaveCount(0);
  await documentLink(fixture.retained).click();
  await expect(member.getByText(fixture.retained.comment, { exact: true })).toBeVisible();
  await actions.click();
  await expect(edit).toHaveCount(0);

  console.log("Delivery role UI: assignment, scoped selection, price editing and live revocation verified.");
} finally {
  try {
    await browser?.close();
  } finally {
    await Promise.all(servers.map((server) => server.close()));
  }
}
