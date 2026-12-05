import assert from "node:assert/strict";
import { createClient } from "@sortsys/v2-client";
import { initializeTenant } from "../../app/lib/crypto/initializeTenant";
import { lockCryptoSession } from "../../app/lib/crypto/session";
import { commitOwner, prepareOwner, tenantSetupRequest } from "../../app/lib/crypto/tenantSetup";
import { createBusinessClient } from "../../app/lib/data/businessClient";
import { required } from "../../app/lib/data/protectedObjects";
import { duckDriver } from "../../app/lib/data/testing/duckDriver.mjs";

assert.equal(process.env.SORTSYS_DISPOSABLE_AUTH_TEST, "1");

const {
  SORTSYS_AUTH_E2E_API: endpoint,
  SORTSYS_AUTH_E2E_USERNAME: login,
  SORTSYS_AUTH_E2E_PASSWORD: password,
  SORTSYS_AUTH_E2E_OPERATOR_PASSWORD: operatorPassword,
} = process.env;
assert.ok(endpoint && login && password && operatorPassword);

const api = new URL(endpoint);
assert.equal(api.protocol, "http:");
assert.equal(api.hostname, "127.0.0.1");
assert.equal(api.href, `${api.origin}/`);

const [username, tenant, extra] = login.split("@");
assert.ok(username && tenant && extra === undefined);

const operator = createClient(api.href, "browser-auth-test-operator");
const owner = createClient(api.href, "browser-auth-test-owner");

async function fixtureStep<T>(name: string, run: () => Promise<T>): Promise<T> {
  console.log(`Session fixture: ${name} started`);
  const start = performance.now();
  const result = await run();
  console.log(`Session fixture: ${name} completed in ${Math.round(performance.now() - start)} ms`);
  return result;
}

try {
  const session = await fixtureStep("operator sign-in", () =>
    required(operator.mutate("admin.login", { tenant: null, password: operatorPassword })),
  );
  operator.setToken(session.token);

  const setup = await fixtureStep("tenant creation", async () => {
    const setup = await tenantSetupRequest(tenant);
    await required(operator.mutate("admin.tenants.create", setup.request));
    return setup;
  });

  await fixtureStep("owner registration", async () => {
    const draft = await prepareOwner(owner, setup.link, username, password);
    await commitOwner(owner, draft);
  });

  await fixtureStep("default data", () =>
    initializeTenant(owner, new AbortController().signal, duckDriver),
  );

  const offerTitle = process.env.SORTSYS_AUTH_E2E_OFFER_TITLE;
  if (process.env.SORTSYS_AUTH_E2E_SCENARIO === "offer-retirement") {
    assert.ok(offerTitle);
    const business = createBusinessClient(owner, {
      productDriver: duckDriver,
      endpoint: api.href,
      realtime: false,
    });
    try {
      await fixtureStep("standalone offer", () => required(
        business.mutate("commercial.cases.create", {
          title: offerTitle, kind: "offer", scopeItemIds: [],
        }),
      ));
    } finally {
      business.dispose();
    }
  }

  console.log("Browser session: disposable owner initialized");
} finally {
  await lockCryptoSession();
  owner.setToken(null);
  operator.setToken(null);
}
