import assert from "node:assert/strict";
import { createClient } from "@sortsys/v2-client";
import { lockCryptoSession, signIn } from "../../app/lib/crypto/session";
import { createBusinessClient } from "../../app/lib/data/businessClient";
import { setOwnOfferRetirement } from "../../app/lib/data/commercialRetirement";
import { required } from "../../app/lib/data/protectedObjects";
import { duckDriver } from "../../app/lib/data/testing/duckDriver.mjs";

assert.equal(process.env.SORTSYS_DISPOSABLE_AUTH_TEST, "1");
assert.equal(process.env.SORTSYS_AUTH_E2E_SCENARIO, "offer-retirement");

const {
  SORTSYS_AUTH_E2E_REVOKE_API: endpoint,
  SORTSYS_AUTH_E2E_USERNAME: login,
  SORTSYS_AUTH_E2E_PASSWORD: password,
  SORTSYS_AUTH_E2E_OFFER_TITLE: title,
} = process.env;
assert.ok(endpoint && login && password && title);

const api = new URL(endpoint);
assert.equal(api.protocol, "http:");
assert.equal(api.hostname, "127.0.0.1");
assert.equal(api.href, `${api.origin}/`);

const [username, tenant, extra] = login.split("@");
assert.ok(username && tenant && extra === undefined);

const owner = createClient(api.href, "browser-auth-revocation-owner");
const business = createBusinessClient(owner, {
  productDriver: duckDriver,
  endpoint: api.href,
  realtime: false,
});

try {
  await signIn(owner, { tenant, username, password });
  const offers = await required(business.query("commercial.cases.list", {}));
  const matches = offers.filter((offer) =>
    offer.title === title && offer.kind === "offer" && offer.projectId === null,
  );
  assert.equal(matches.length, 1);

  const id = matches[0]!.id;
  const visible = await required(business.query("commercial.cases.get", { id }));
  assert.equal(visible.canRetire, true);
  await setOwnOfferRetirement(owner, id, false, new AbortController().signal);
} finally {
  business.dispose();
  await lockCryptoSession();
  owner.setToken(null);
}
