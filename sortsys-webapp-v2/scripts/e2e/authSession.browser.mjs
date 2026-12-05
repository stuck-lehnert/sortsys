import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";
import { applicationServer } from "./applicationServer.mjs";

const env = process.env;
assert.equal(env.SORTSYS_DISPOSABLE_AUTH_TEST, "1");
const endpoint = env.SORTSYS_AUTH_E2E_API ??
  JSON.parse(env.SORTSYS_AUTH_TEST_ENDPOINTS ?? "null")?.[1];
const username = env.SORTSYS_AUTH_E2E_USERNAME;
const password = env.SORTSYS_AUTH_E2E_PASSWORD;
const scenario = env.SORTSYS_AUTH_E2E_SCENARIO ?? "all";
const revocationEndpoint = env.SORTSYS_AUTH_E2E_REVOKE_API;
assert.ok(endpoint, "An isolated test API is required");
assert.ok(username && password, "An initialized test owner is required");
assert.ok(["all", "session", "project", "offer-retirement"].includes(scenario));
if (revocationEndpoint) {
  assert.equal(scenario, "offer-retirement");
  assert.notEqual(new URL(revocationEndpoint).origin, new URL(endpoint).origin);
}

const assets = env.SORTSYS_E2E_APPLICATION_BUILD ??
  new URL("../../build/client", import.meta.url).pathname;
const actionTimeout = Number(env.SORTSYS_E2E_ACTION_TIMEOUT_MS ?? 120_000);
const projectSubmitTimeout = Number(
  env.SORTSYS_E2E_PROJECT_SUBMIT_TIMEOUT_MS ?? actionTimeout,
);
assert.ok(Number.isSafeInteger(actionTimeout) && actionTimeout > 0);
assert.ok(Number.isSafeInteger(projectSubmitTimeout) && projectSubmitTimeout > 0);

const upstreamCalls = [];
let offerRetirementRequests = 0;
let submitStarted;
const server = await applicationServer(assets, endpoint, {
  observeRpc(procedure) {
    if (procedure.split(",").includes("zerotrust.commercial.removeOffer")) {
      offerRetirementRequests++;
    }
    const start = submitStarted;
    if (start === undefined) return;

    const elapsed = () => Math.round(performance.now() - start);
    const call = { procedure, startedMs: elapsed(), status: "pending" };
    upstreamCalls.push(call);
    return (status) => {
      call.status = status;
      call.finishedMs = elapsed();
    };
  },
});
let browser;

try {
  browser = await chromium.launch({ executablePath: env.SORTSYS_E2E_CHROMIUM });
  const context = await browser.newContext({
    locale: "de-DE",
    viewport: { width: 1440, height: 900 },
  });
  const page = await context.newPage();
  page.setDefaultTimeout(actionTimeout);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const eventConnections = observeEventConnections(page);

  const signIn = page.getByRole("button", { name: "Anmelden", exact: true });
  const projects = `${server.origin}/projects`;
  const create = page.getByRole("button", { name: "Projekt erstellen", exact: true });
  const form = page.getByRole("dialog", { name: "Projekt erstellen", exact: true });

  console.log("Browser session: sign in with a password");
  await page.goto(`${server.origin}/auth/login`);
  await page.getByRole("textbox", { name: /^Nutzername/ }).fill(username);
  await page.getByLabel(/^Passwort/).fill(password);
  await signIn.click();
  await page.getByRole("link", { name: "Einstellungen", exact: true }).waitFor();

  let protectedPage;
  if (scenario === "offer-retirement") {
    protectedPage = `${server.origin}/offers`;
    submitStarted = performance.now();
    try {
      await retireOffer(page);
    } catch (error) {
      console.error("Offer workflow upstream RPCs:", upstreamCalls.slice(-30));
      console.error("Browser error count:", errors.length);
      throw error;
    } finally {
      submitStarted = undefined;
    }
  } else {
    await page.goto(projects);
    if (scenario !== "project") {
      await create.click();
      await form.waitFor();
      await page.reload();
      await create.waitFor();
      await form.waitFor({ state: "hidden" });

      // The protected route must not render until the vault is unlocked, even
      // if the browser still has the authentication token.
      console.log("Browser session: reload with the token but without the vault");
      const cdp = await context.newCDPSession(page);
      await cdp.send("Storage.clearDataForOrigin", {
        origin: server.origin,
        storageTypes: "indexeddb",
      });
      await cdp.detach();
      await page.reload();
      await page.getByRole("heading", { name: "Anmeldung bestätigen" }).waitFor();
      assert.equal(await create.count(), 0);

      await page.getByLabel(/^Passwort/).fill(password);
      await signIn.click();
      await create.waitFor();
    }

    protectedPage = scenario === "session"
      ? projects
      : await createProject(page, create, form, eventConnections);
  }

  await page.locator("nav").getByText("Abmelden", { exact: true }).click();
  await signIn.waitFor();
  await page.goto(protectedPage);
  await signIn.waitFor();
  assert.equal(await create.count(), 0);
  assert.deepEqual(errors, []);

  console.log(`Production SPA: ${scenario} scenario passed, including sign-out.`);
} finally {
  await browser?.close();
  await server.close();
}

async function retireOffer(page) {
  const title = env.SORTSYS_AUTH_E2E_OFFER_TITLE;
  assert.ok(title);

  const list = page.getByRole("region", { name: "Angebotsübersicht", exact: true });
  const row = list.getByRole("row").filter({
    has: page.getByText(title, { exact: true }),
  });
  const empty = list.getByText(/^Noch keine Angebote\./);

  async function expectLoadedOffers() {
    await list.and(page.locator('[aria-busy="false"]')).waitFor();
    const error = list.getByText("Vorgänge nicht geladen", { exact: true });
    assert.equal(await error.count(), 0, "Offer list reported a load failure");
  }

  console.log("Browser offer: open the offer list from navigation");
  const menu = page.getByRole("button", { name: "Projektarbeit", exact: true });
  if (await menu.getAttribute("aria-expanded") === "false") await menu.click();

  await page.getByRole("link", { name: "Angebote", exact: true }).click();
  await expectLoadedOffers();
  assert.equal(await row.count(), 1, "Offer list must display the seeded offer");
  await row.press("Enter");

  const grant = page.getByRole("button", {
    name: "Löschung für dieses Angebot freigeben", exact: true,
  });
  const remove = page.getByRole("button", { name: "Angebot löschen", exact: true });
  await grant.waitFor();
  assert.equal(await remove.count(), 0);

  await page.getByRole("button", { name: "Vorgangsverlauf", exact: true }).click();
  const history = page.getByRole("dialog", { name: "Vorgangsverlauf", exact: true });
  const created = history.getByRole("listitem").filter({ hasText: "Vorgang angelegt" });
  const authorName = username.split("@")[0];
  await created.getByText(authorName, { exact: true }).waitFor();
  await history.getByRole("button", { name: "Schließen", exact: true }).click();
  await history.waitFor({ state: "hidden" });
  console.log("Browser offer: workflow history resolves the author from protected personnel data");

  await grant.click();
  await remove.waitFor();
  assert.equal(offerRetirementRequests, 0, "Granting access must not delete the offer");
  console.log("Browser offer: explicit grant enables the delete action");

  const dialog = page.getByRole("dialog", { name: "Angebot löschen?", exact: true });
  await remove.click();
  await dialog.getByText(title, { exact: true }).waitFor();
  await dialog.getByRole("button", { name: "Abbrechen", exact: true }).click();
  await dialog.waitFor({ state: "hidden" });
  assert.equal(offerRetirementRequests, 0, "Cancelling must not submit a deletion");

  await remove.click();
  await dialog.getByText(title, { exact: true }).waitFor();
  if (revocationEndpoint) {
    const helper = fileURLToPath(new URL("./revokeAuthOffer.ts", import.meta.url));
    await promisify(execFile)(env.SORTSYS_E2E_BUN ?? "bun", [helper], {
      timeout: actionTimeout,
    });

    // No navigation or explicit refresh before checking the live update.
    await dialog.waitFor({ state: "hidden" });
    assert.equal(offerRetirementRequests, 0, "Revoking a grant must not submit deletion");

    await page.goto(`${server.origin}/offers`);
    await expectLoadedOffers();
    await row.waitFor();
    await row.press("Enter");
    await grant.waitFor();
    assert.equal(await remove.count(), 0);
    console.log("Browser offer: peer revocation cleared the open confirmation; the offer remains readable");

    const offer = page.getByRole("dialog", { name: "Angebot", exact: true });
    await offer.getByRole("button", { name: "Schließen", exact: true }).click();
    await offer.waitFor({ state: "hidden" });
    return;
  }

  await dialog.getByRole("button", { name: "Angebot löschen", exact: true }).click();

  await empty.waitFor();
  await expectLoadedOffers();
  assert.equal(await row.count(), 0);
  assert.equal(offerRetirementRequests, 1, "Only the explicit confirmation may submit deletion");

  await page.reload();
  await empty.waitFor();
  await expectLoadedOffers();
  assert.equal(await row.count(), 0);
  console.log("Browser offer: deletion persists after reloading the offer list");
}

function observeEventConnections(page) {
  const connections = [];
  page.on("websocket", (socket) => {
    if (new URL(socket.url()).pathname !== "/api/v2/zerotrust/events") return;

    const start = performance.now();
    const elapsed = () => Math.round(performance.now() - start);
    const timings = {};
    connections.push(timings);
    if (connections.length > 16) connections.shift();

    socket.on("framesent", () => {
      timings.proofMs ??= elapsed();
    });
    socket.on("framereceived", ({ payload }) => {
      if (typeof payload !== "string") return;
      try {
        const type = JSON.parse(payload)?.type;
        // Never include frame contents, credentials, IDs or error messages.
        if (["challenge", "ready", "revoked"].includes(type)) {
          timings[`${type}Ms`] ??= elapsed();
        }
      } catch {
        timings.invalidFrame = true;
      }
    });
    socket.on("close", () => {
      timings.closedMs = elapsed();
    });
    socket.on("socketerror", () => {
      timings.failedMs = elapsed();
    });
  });
  return connections;
}

async function createProject(page, create, form, eventConnections) {
  console.log("Browser session: create a project without an offer");
  const title = "Werkstatt Süd – Browserprüfung";
  await create.click();
  await form.waitFor();
  await form.getByRole("textbox", { name: /^Titel\b/ }).fill(title);

  // Record only procedure names and statuses. Query strings and payloads
  // may contain credentials and aren't needed to diagnose a failed submit.
  const calls = new Map();
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (/^\/api\/v2\/[\w.,]+$/.test(path)) {
      calls.set(request, {
        procedure: path.slice("/api/v2/".length),
        status: "pending",
      });
    }
  });
  page.on("response", (response) => {
    const call = calls.get(response.request());
    if (call) call.status = response.status();
  });
  page.on("requestfailed", (request) => {
    const call = calls.get(request);
    if (call) call.status = "request failed";
  });

  const projectPath = /^\/projects\/[0-9a-v]+$/;
  submitStarted = performance.now();
  try {
    await form.getByRole("button", { name: "Erstellen", exact: true }).click();

    const failure = form
      .getByRole("alert")
      .filter({ hasText: "Aktion fehlgeschlagen" })
      .first();
    await Promise.race([
      page.waitForURL((url) => projectPath.test(url.pathname), {
        timeout: projectSubmitTimeout,
      }),
      failure.waitFor({ timeout: projectSubmitTimeout }).then(async () => {
        throw new Error(await failure.innerText());
      }),
    ]);
    const duration = Math.round(performance.now() - submitStarted);
    console.log(`Project navigation after submit: ${duration} ms`);
  } catch (error) {
    console.error("Project submit browser RPCs:", [...calls.values()]);
    console.error("Project submit upstream RPCs:", upstreamCalls);
    console.error("Browser event-channel handshake timings:", eventConnections);

    const pathname = new URL(page.url()).pathname;
    const route = projectPath.test(pathname)
      ? "project detail"
      : pathname === "/projects" ? "project list" : "other";
    console.error("Browser route after submit:", route);
    throw error;
  } finally {
    submitStarted = undefined;
  }

  await page.reload();
  await page.getByText(title, { exact: true }).first().waitFor();

  return page.url();
}
