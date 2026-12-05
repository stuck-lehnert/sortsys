import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { chromium } from "playwright";
import { applicationServer } from "./applicationServer.mjs";
import { interactionDiagnostics } from "./interactionDiagnostics.mjs";

const [beforeDirectory, afterDirectory] = process.argv.slice(2);
const {
  SORTSYS_AUTH_E2E_API: endpoint,
  SORTSYS_AUTH_E2E_USERNAME: username,
  SORTSYS_AUTH_E2E_PASSWORD: password,
  SORTSYS_E2E_CHROMIUM: executablePath,
} = process.env;

assert.equal(process.env.SORTSYS_DISPOSABLE_AUTH_TEST, "1");
assert.ok(beforeDirectory && afterDirectory && endpoint && username && password);

const samples = Number(process.env.SORTSYS_LATENCY_SAMPLES ?? 6);
const diagnosticsEnabled = process.env.SORTSYS_LATENCY_DIAGNOSTICS === "1";
assert.ok(Number.isSafeInteger(samples) && samples > 0 && samples <= 100);

async function openProject(browser, origin) {
  const context = await browser.newContext({
    locale: "de-DE",
    viewport: { width: 1440, height: 1000 },
  });

  try {
    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    const diagnostics = diagnosticsEnabled
      ? await interactionDiagnostics(context, page, origin)
      : undefined;

    await page.goto(`${origin}/auth/login`);
    await page.getByRole("textbox", { name: /^(Nutzername|Username)/ }).fill(username);
    await page.getByLabel(/^(Passwort|Password)/).fill(password);
    await page.getByRole("button", { name: /^(Anmelden|Sign in)$/ }).click();

    await page.waitForURL((url) => url.pathname === "/dashboard", { waitUntil: "commit" });
    await page.locator(".dashboard-activity").waitFor({ state: "visible" });
    await page.locator(".dashboard-loading:visible, .dashboard-activity-loading:visible")
      .first()
      .waitFor({ state: "hidden" });

    const navigation = page.getByRole("button", { name: /^(Projektarbeit|Project work)$/ });
    await navigation.waitFor({ state: "visible" });
    if (await navigation.getAttribute("aria-expanded") === "false") await navigation.click();

    await page.locator('nav a[href="/projects"]').filter({ visible: true }).click();
    await page.waitForURL((url) => url.pathname === "/projects", { waitUntil: "commit" });

    const title = "Werkstatt Süd – API-Prüfung";
    const project = page.getByRole("row").filter({
      has: page.getByText(title, { exact: true }),
    });
    const leader = page.getByRole("link", { name: "Tanja Fuchs", exact: true });
    await project.waitFor({ state: "visible" });

    const start = diagnostics ? await diagnostics.snapshot() : performance.now();
    await project.press("Enter");
    await leader.waitFor({ state: "visible" });
    const measurement = diagnostics ? await diagnostics.since(start) : performance.now() - start;

    const path = new URL(page.url()).pathname;
    const leaderPath = await leader.getAttribute("href");
    assert.match(path, /^\/projects\/[0-9a-v]+$/);
    assert.match(leaderPath, /^\/users\/[0-9a-v]+$/);

    const contacts = page.getByRole("button", { name: /^(Ansprechpartner|Contacts) \(1\)$/ });
    await contacts.waitFor({ state: "visible" });

    return { fixture: { path, leaderPath }, measurement };
  } catch (error) {
    const [page] = context.pages();
    const pathname = page ? new URL(page.url()).pathname : "(no page)";
    throw new Error(`Project overview workflow stopped at ${pathname}`, { cause: error });
  } finally {
    await context.close();
  }
}

const before = await applicationServer(beforeDirectory, endpoint);

try {
  const after = await applicationServer(afterDirectory, endpoint);

  try {
    const browser = await chromium.launch({ executablePath });

    try {
      const targets = { before: before.origin, after: after.origin };
      const rounds = [];
      let fixture;

      for (let index = 0; index < samples; index++) {
        const order = index % 2 === 0 ? ["before", "after"] : ["after", "before"];
        const round = {};

        for (const name of order) {
          const run = await openProject(browser, targets[name]).catch((error) => {
            throw new Error(`Project overview: pair ${index + 1}, ${name}`, { cause: error });
          });
          fixture ??= run.fixture;
          assert.deepEqual(run.fixture, fixture);
          round[name] = run.measurement;
        }

        rounds.push(round);
      }

      console.log(JSON.stringify({
        fixture,
        diagnosticsEnabled,
        browser: browser.version(),
        rounds,
      }));
    } finally {
      await browser.close();
    }
  } finally {
    await after.close();
  }
} finally {
  await before.close();
}
