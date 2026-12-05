import { afterEach, expect, test } from "bun:test";
import { RpcClientError } from "@sortsys/v2-client";
import {
  ACTIONS,
  bytes,
  digest,
  documentObject,
  signDocumentHead,
  signPolicy,
} from "@sortsys/zerotrust/sortsys";
import { lockCryptoSession } from "../crypto/session";
import { createProtectedCommercial } from "./commercial";
import { COMMERCIAL_FACETS, commercialCollection } from "./commercialAreas";
import { splitCommercialRows } from "./commercialData";
import { row } from "./testing/businessRow.mjs";
import { duckDriver } from "./testing/duckDriver.mjs";
import { protectedTenant } from "./testing/protectedTenant.mjs";
import { announceDataChanges } from "./runtime/changes";
import { createProtectedAddressBook, CUSTOMER_COLLECTION } from "./addressBook";
import { createBusinessClient } from "./businessClient";
import { publicId } from "./products";
import { projectCollection } from "./projectData";
import { fixtureTimeout } from "./testing/fixtureTimeout.mjs";

afterEach(() => lockCryptoSession());

async function unusedDependency() {
  throw new Error("A document choice must not load related business records");
}

test("case detail loads its related names without waiting for the GAEB head", async () => {
  const caseArea = commercialCollection("34", "master-data");
  const customerId = publicId("201");
  const projectId = publicId("200");
  const tenant = await protectedTenant([
    caseArea,
    CUSTOMER_COLLECTION,
    projectCollection(projectId),
  ]);
  const values = splitCommercialRows("34", [
    row("commercial_cases", {
      id: "100",
      customer_id: "201",
      project_id: "200",
      title: "Innenausbau",
      kind: "offer",
      status: "draft",
      scope_item_ids: "[]",
    }),
    row("commercial_documents", {
      id: "103",
      case_id: "100",
      purpose: "inquiry",
      phase: "83",
    }),
  ]);
  await tenant.seed(caseArea, `${caseArea.prefix}case`, values.get("master-data"));

  const query = tenant.client.query;
  const projectStarted = Promise.withResolvers();
  let namesStarted = false;
  let namesPending = false;
  let headReads = 0;
  tenant.client.query = async (path, input, options) => {
    if (path === "zerotrust.documents.registrations") {
      return [{ documents: [], after: null }, null];
    }
    if (path !== "zerotrust.documents.get") return query(path, input, options);

    expect(input).toEqual({ scope: caseArea.scope, id: publicId("103") });
    expect(namesStarted).toBe(true);
    headReads++;
    return [null, null];
  };
  const store = createProtectedCommercial(
    tenant.client,
    new AbortController().signal,
    async () => {
      namesStarted = true;
      return {
        async customerNames(ids) {
          expect(ids).toEqual([customerId]);
          namesPending = true;
          await projectStarted.promise;
          namesPending = false;
          return new Map([[customerId, "Verwaltung Süd"]]);
        },
      };
    },
    async () => ({
      async getMany(ids) {
        expect(ids).toEqual([projectId]);
        expect(namesPending).toBe(true);
        projectStarted.resolve();
        return [{ id: projectId, title: "Halle West" }];
      },
    }),
    duckDriver,
  );
  try {
    const detail = await store.query("commercial.cases.get", { id: "34" });
    expect(detail.case).toMatchObject({
      customerName: "Verwaltung Süd",
      projectTitle: "Halle West",
    });
    expect(headReads).toBe(1);
  } finally {
    store.close();
  }
}, fixtureTimeout(45_000));

test("case detail checks the version of a shared GAEB source in another case", async () => {
  const target = commercialCollection("34", "master-data");
  const parent = commercialCollection("35", "master-data");
  const parentScope = commercialCollection("35", "scope");
  const tenant = await protectedTenant([target, parent, parentScope]);
  const caseRow = row("commercial_cases", {
    id: "100",
    project_id: "200",
    parent_case_id: "101",
    kind: "offer",
    status: "draft",
    scope_item_ids: "[]",
  });
  const offers = ["103", "104"].map((id) =>
    row("commercial_documents", {
      id,
      case_id: "100",
      purpose: "offer",
      phase: "84",
      source_document_id: "102",
      source_version: "1",
    }),
  );
  const parts = splitCommercialRows("34", [caseRow, ...offers]);
  await tenant.seed(target, `${target.prefix}case`, parts.get("master-data"));

  const source = "36";
  const head = await signDocumentHead({
    tenant: "test",
    scope: parent.scope,
    id: source,
    version: "1",
    previous: "",
    generation: "1",
    policyVersion: "2",
    author: "user:1",
    modifiedMicros: "1794484800000000",
    readOnly: false,
    locked: false,
    parts: [{
      facet: "scope",
      object: documentObject(parent.scope, source, "scope", "a".repeat(32), "manifest"),
      hash: await digest(bytes("Protected source manifest")),
      keys: [{ facet: "scope", generation: "1" }],
    }],
  }, tenant.identity.signingKey.privateKey);
  const forbidden = new RpcClientError({
    code: -32003,
    data: { code: "FORBIDDEN" },
    message: "Source no longer readable",
  });
  const query = tenant.client.query;
  const sourceReads = [];
  let available = "shared";
  tenant.client.query = async (path, input, options) => {
    if (path === "zerotrust.documents.registrations") {
      return [{ documents: [], after: null }, null];
    }
    if (path !== "zerotrust.documents.get") return query(path, input, options);
    if (input.id !== source) return [null, null];

    sourceReads.push(input.scope);
    if (available === "denied" || (available === "revoked" && input.scope)) {
      return [null, forbidden];
    }
    if (available === "missing") return [null, null];
    if (available === "tampered" && input.scope) {
      return [{ ...head, readOnly: true }, null];
    }
    return [head, null];
  };
  const store = createProtectedCommercial(
    tenant.client,
    new AbortController().signal,
    unusedDependency,
    unusedDependency,
    duckDriver,
  );
  const read = async () => {
    const detail = await store.query("commercial.cases.get", { id: "34" });
    return detail.documents.map((document) => document.sourceCurrentVersion);
  };
  try {
    expect(await read()).toEqual([1n, 1n]);
    expect(sourceReads).toEqual([undefined, parent.scope]);

    available = "denied";
    expect(await read()).toEqual([null, null]);
    expect(sourceReads.at(-1)).toBeUndefined();

    available = "revoked";
    expect(await read()).toEqual([null, null]);
    expect(sourceReads.slice(-2)).toEqual([undefined, parent.scope]);

    available = "missing";
    expect(await read()).toEqual([null, null]);

    available = "tampered";
    await expect(read()).rejects.toThrow();
  } finally {
    store.close();
  }
});

test("subscribed headers follow project moves and signed revocation without exposing business queries", async () => {
  const area = commercialCollection("34", "master-data");
  const tenant = await protectedTenant([area]);
  async function seed(project, title) {
    const parts = splitCommercialRows("34", [
      row("commercial_cases", {
        id: "100",
        project_id: project,
        title,
        kind: "offer",
        status: "accepted",
        scope_item_ids: "[]",
      }),
    ]);
    await tenant.seed(area, `${area.prefix}case`, parts.get("master-data"));
  }
  await seed("43", "Private contract header 682915");
  const business = createBusinessClient(tenant.client, {
    productDriver: duckDriver,
    realtime: false,
  });
  const queued = [];
  const waiting = [];
  const subscription = business
    .streamQuery("commercial.cases.headers", { projectId: "1b", kind: "offer" })
    .subscribe((event) => {
      const receive = waiting.shift();
      if (receive) receive(event);
      else queued.push(event);
    });
  const next = () =>
    queued.length
      ? Promise.resolve(queued.shift())
      : new Promise((resolve) => waiting.push(resolve));
  try {
    expect((await next())[0].map((value) => value.id)).toEqual(["34"]);
    await seed("44", "Private moved contract 419872");
    announceDataChanges(tenant.client, new Set([area.domain]));
    expect(await next()).toEqual([[], null]);
    await seed("43", "Private returned contract 951862");
    announceDataChanges(tenant.client, new Set([area.domain]));
    expect((await next())[0][0].title).toBe("Private returned contract 951862");
    const [previous] = await tenant.client.query("zerotrust.policy.get");
    const { signature, ...unsigned } = previous;
    const denied = await signPolicy(
      {
        ...unsigned,
        version: "3",
        rules: unsigned.rules.filter((rule) => rule.scope !== area.scope),
      },
      tenant.authorityKey.privateKey,
    );
    const query = tenant.client.query;
    tenant.client.query = (path, input, options) => {
      if (path === "zerotrust.policy.get")
        return Promise.resolve([denied, null]);
      return query(path, input, options);
    };
    announceDataChanges(tenant.client, new Set([area.domain]), {
      control: true,
    });
    expect(await next()).toEqual([[], null]);
    await lockCryptoSession();
    const [closed, error] = await next();
    expect(closed).toBeNull();
    expect(error.code).toBe("DATA_SESSION_UNAVAILABLE");
    expect(
      tenant.calls.some((call) => call.path.startsWith("commercial.")),
    ).toBe(false);
    expect(JSON.stringify(tenant.calls)).not.toContain(
      "Private contract header",
    );
  } finally {
    subscription.unsubscribe();
    business.dispose();
  }
});

test("document choices batch only verified headers and never open price or calculation records", async () => {
  const ids = [100, 101, 102].map((id) => id.toString(32));
  const unsharedHeader = commercialCollection("37", "master-data");
  const privatePrice = commercialCollection("37", "offer-prices");
  const areas = ids.flatMap((id) => [
    commercialCollection(id, "master-data"),
    commercialCollection(id, "offer-prices"),
    commercialCollection(id, "calculation"),
  ]);
  areas.push(unsharedHeader, privatePrice);
  const tenant = await protectedTenant(areas, (area) => {
    if (area.domain === unsharedHeader.domain) return [];
    return [...ACTIONS];
  });
  await tenant.seed(privatePrice, `${privatePrice.prefix}case`, {
    invalid: true,
  });
  for (const [index, id] of ids.entries()) {
    // The last header has no document yet and must not produce an empty choice.
    if (index === 2) continue;
    const parts = splitCommercialRows(id, [
      row("commercial_cases", {
        id: String(100 + index),
        title: `Fassadenarbeiten Bauabschnitt ${index + 1}`,
        reference: `ANG-26-${index + 1}`,
        kind: "offer",
        status: "draft",
        scope_item_ids: "[]",
        project_id: String(43 + index),
        net_amount: "123456.78",
        notes: "Vertraulicher Kalkulationsansatz",
      }),
    ]);
    const header = commercialCollection(id, "master-data");
    await tenant.seed(header, `${header.prefix}case`, parts.get("master-data"));
    // These encrypted records deliberately fail the business decoder. A
    // header-only choice must succeed without reading or decoding them.
    for (const facet of ["offer-prices", "calculation"]) {
      const area = commercialCollection(id, facet);
      await tenant.seed(area, `${area.prefix}case`, { invalid: true });
    }
  }
  tenant.calls.length = 0;
  const store = createProtectedCommercial(
    tenant.client,
    new AbortController().signal,
    unusedDependency,
    unusedDependency,
    duckDriver,
  );
  try {
    expect(await store.choices()).toEqual(
      ids.slice(0, 2).map((id, index) => ({
        id,
        title: `Fassadenarbeiten Bauabschnitt ${index + 1}`,
        reference: `ANG-26-${index + 1}`,
      })),
    );
    expect(
      await store.query("commercial.cases.headers", {
        projectId: "1b",
        kind: "offer",
      }),
    ).toEqual([
      {
        id: ids[0],
        title: "Fassadenarbeiten Bauabschnitt 1",
        reference: "ANG-26-1",
        projectId: "1b",
        kind: "offer",
        status: "draft",
      },
    ]);
    expect(
      (await store.query("commercial.cases.headers", { kind: "sales" })).map(
        (value) => value.id,
      ),
    ).toEqual(ids.slice(0, 2));
    expect(
      await store.query("commercial.cases.headers", { kind: "measurement" }),
    ).toEqual([]);
    expect(
      await store.query("commercial.cases.headers", { projectId: "9" }),
    ).toEqual([]);
    const beforeInvalidRead = tenant.calls.length;
    for (const input of [{ kind: 3 }, { projectId: "0" }, { limit: 1n }]) {
      await expect(
        store.query("commercial.cases.headers", input),
      ).rejects.toThrow();
    }
    expect(tenant.calls.length).toBe(beforeInvalidRead);
    const batches = tenant.calls.filter(
      (call) => call.path === "zerotrust.objects.pages",
    );
    expect(batches.length).toBeGreaterThan(0);
    expect(batches.some((call) => call.input.selections.length > 1)).toBe(true);
    const reads = tenant.calls.filter((call) =>
      [
        "zerotrust.objects.pages",
        "zerotrust.objects.list",
        "zerotrust.objects.get",
      ].includes(call.path),
    );
    for (const call of reads) {
      const selections = call.input.selections ?? [call.input];
      for (const selection of selections) {
        expect(selection.domain.endsWith(":master-data")).toBe(true);
      }
    }
    expect(JSON.stringify(tenant.calls)).not.toContain("Fassadenarbeiten");
    expect(JSON.stringify(tenant.calls)).not.toContain("Kalkulationsansatz");
    store.close();
    const callsBeforeClosedRead = tenant.calls.length;
    await expect(store.choices()).rejects.toThrow();
    expect(tenant.calls).toHaveLength(callsBeforeClosedRead);
  } finally {
    store.close();
  }
});

test("the offers table reads checked totals without opening private notes or attachment fields", async () => {
  const id = "34";
  const customerId = publicId("201");
  const areas = [
    "master-data",
    "scope",
    "offer-prices",
    "calculation",
    "attachment",
    "contract-quantities",
  ].map((facet) => commercialCollection(id, facet));
  const unrelated = commercialCollection("35", "master-data");
  const tenant = await protectedTenant([...areas, unrelated, CUSTOMER_COLLECTION]);
  const rows = splitCommercialRows(id, [
    row("commercial_cases", {
      id: "100",
      kind: "offer",
      status: "draft",
      title: "Innenputz Nordflügel",
      reference: "ANG-73",
      currency: "EUR",
      net_amount: "123456.78",
      notes: "Interner Kalkulationsansatz",
      project_id: "43",
      customer_id: "201",
      scope_item_ids: "[]",
    }),
    row("commercial_documents", {
      id: "101",
      case_id: "100",
      purpose: "offer",
      phase: "84",
      net_amount: "123456.78",
    }),
  ]);
  for (const area of areas) {
    const value = rows.get(area.facet);
    await tenant.seed(area, `${area.prefix}case`, value);
  }

  const scope = areas[0].scope;
  const documentId = publicId("101");
  const manifest = documentObject(scope, documentId, "scope", "a".repeat(32), "manifest");
  const head = await signDocumentHead({
    tenant: "test",
    scope,
    id: documentId,
    version: "1",
    previous: "",
    generation: "1",
    policyVersion: "2",
    author: "user:1",
    modifiedMicros: "1794484800000000",
    readOnly: false,
    locked: false,
    parts: [{
      facet: "scope",
      object: manifest,
      hash: await digest(bytes("Protected offer manifest")),
      keys: [{ facet: "scope", generation: "1" }],
    }],
  }, tenant.identity.signingKey.privateKey);

  const documentReads = [];
  const totalsStarted = Promise.withResolvers();
  const query = tenant.client.query;
  tenant.client.query = async (path, input, options) => {
    if (path === "zerotrust.documents.get") {
      documentReads.push(input);
      totalsStarted.resolve(true);
      return [structuredClone(head), null];
    }
    return query(path, input, options);
  };
  const store = createProtectedCommercial(
    tenant.client,
    new AbortController().signal,
    async () => ({
      async customerNames(ids) {
        expect(ids).toEqual([customerId]);

        const deadline = Promise.withResolvers();
        const timer = setTimeout(
          () => deadline.resolve(false),
          fixtureTimeout(5_000),
        );
        try {
          const started = await Promise.race([
            totalsStarted.promise,
            deadline.promise,
          ]);
          expect(started).toBe(true);
        } finally {
          clearTimeout(timer);
        }

        return new Map([[customerId, "Verwaltung Süd"]]);
      },
    }),
    unusedDependency,
    duckDriver,
  );
  try {
    tenant.calls.length = 0;
    expect(
      await store.query("commercial.cases.overview", {
        kind: "sales",
      }),
    ).toEqual([
      {
        id,
        reference: "ANG-73",
        title: "Innenputz Nordflügel",
        projectId: "1b",
        kind: "offer",
        status: "draft",
        customerName: "Verwaltung Süd",
        counterpartyName: null,
        currency: "EUR",
        netAmount: "123456.78",
      },
    ]);
    expect(documentReads).toEqual([{ id: documentId, scope }]);
    const accessSelections = tenant.calls
      .filter(({ path, input }) =>
        path === "zerotrust.access.snapshot" && input.domains,
      )
      .map(({ input }) => input.domains);
    expect(accessSelections).toContainEqual(
      COMMERCIAL_FACETS.map((facet) => commercialCollection(id, facet).domain),
    );

    const reads = tenant.calls
      .filter((call) => call.path === "zerotrust.objects.pages")
      .flatMap((call) => call.input.selections.map(({ domain }) => domain));
    // Discovering table rows still reads headers outside the document scope.
    expect(new Set(reads)).toEqual(
      new Set([unrelated, ...areas.slice(0, 3)].map((area) => area.domain)),
    );
    expect(JSON.stringify(tenant.calls)).not.toContain("Kalkulationsansatz");
  } finally {
    store.close();
  }
}, fixtureTimeout(30_000));

test("offer overview opens only linked customer records and still searches by their names", async () => {
  const area = commercialCollection("34", "master-data");
  const older = commercialCollection("35", "master-data");
  const tenant = await protectedTenant([area, older, CUSTOMER_COLLECTION]);
  const parts = splitCommercialRows("34", [
    row("commercial_cases", {
      id: "100",
      customer_id: "2",
      kind: "offer",
      status: "draft",
      title: "Innenausbau",
      reference: "ANG-26-100",
      created_at: "2026-11-20T12:00:00Z",
      scope_item_ids: "[]",
    }),
  ]);
  await tenant.seed(area, `${area.prefix}case`, parts.get("master-data"));

  const olderParts = splitCommercialRows("35", [
    row("commercial_cases", {
      id: "101",
      customer_id: "3",
      kind: "offer",
      status: "draft",
      title: "Fassade",
      reference: "ANG-26-101",
      created_at: "2026-11-19T12:00:00Z",
      scope_item_ids: "[]",
    }),
  ]);
  await tenant.seed(older, `${older.prefix}case`, olderParts.get("master-data"));

  const customers = [
    ["2", "Hausverwaltung Nord"],
    ["3", "Hausverwaltung Süd"],
    ["4", "Fremdverwaltung"],
  ];
  for (const [id, name] of customers) {
    await tenant.seed(CUSTOMER_COLLECTION, CUSTOMER_COLLECTION.prefix + id, {
      format: "sortsys-address-v1",
      kind: "customers",
      row: row("customers", {
        id,
        name,
        phone_numbers: "[]",
        email_addresses: "[]",
      }),
      links: [],
    });
  }

  const signal = new AbortController().signal;
  const directory = createProtectedAddressBook(tenant.client, signal, duckDriver);
  const store = createProtectedCommercial(
    tenant.client,
    signal,
    async () => directory,
    unusedDependency,
    duckDriver,
  );
  try {
    const search = (search) =>
      store.query("commercial.cases.overview", {
        kind: "sales",
        search,
        limit: 1n,
      });
    const customerSelections = () =>
      tenant.calls.flatMap(({ path, input }) => {
        if (path === "zerotrust.objects.getMany" && input.domain === CUSTOMER_COLLECTION.domain)
          return input.ids;
        if (path === "zerotrust.objects.get" && input.id.startsWith(CUSTOMER_COLLECTION.prefix))
          return [input.id];
        return [];
      });
    const firstPage = await search(undefined);
    expect(firstPage.map(({ id, customerName }) => [id, customerName])).toEqual([
      ["34", "Hausverwaltung Nord"],
    ]);
    expect(customerSelections()).toEqual(["customer:2"]);

    const offers = await search("verwaltung Süd");
    expect(offers.map(({ id, customerName }) => [id, customerName])).toEqual([
      ["35", "Hausverwaltung Süd"],
    ]);
    expect(new Set(customerSelections())).toEqual(
      new Set(["customer:2", "customer:3"]),
    );

    const pages = tenant.calls.flatMap(({ path, input }) => {
      if (path === "zerotrust.objects.pages") return input.selections;
      if (path === "zerotrust.objects.list") return [input];
      return input?.pages?.selections ?? [];
    });
    const customerPages = pages.filter(
      ({ domain, headOnly }) => domain === CUSTOMER_COLLECTION.domain && !headOnly,
    );
    expect(customerPages).toEqual([]);

    const [policy] = await tenant.client.query("zerotrust.policy.get");
    const { signature, ...unsigned } = policy;
    const revoked = await signPolicy({
      ...unsigned,
      version: "3",
      rules: unsigned.rules.filter((rule) => rule.scope !== CUSTOMER_COLLECTION.scope),
    }, tenant.authorityKey.privateKey);
    const query = tenant.client.query;
    tenant.client.query = (path, input, options) =>
      path === "zerotrust.policy.get"
        ? Promise.resolve([revoked, null])
        : query(path, input, options);

    tenant.calls.length = 0;
    announceDataChanges(tenant.client, new Set([CUSTOMER_COLLECTION.domain]), {
      control: true,
    });
    expect(await search("verwaltung Süd")).toEqual([]);
    const remaining = await search("Innenausbau");
    expect(remaining.map(({ id, customerName }) => [id, customerName])).toEqual([
      ["34", null],
    ]);
    expect(customerSelections()).toEqual([]);
  } finally {
    store.close();
    directory.close();
  }
}, fixtureTimeout(30_000));

test("commercial pagination filters patterns and sorts by creation microsecond before numeric case ID", async () => {
  const cases = [
    { id: "31", createdAt: "2026-11-20T00:00:00.123002Z", reference: "ANG-26-31" },
    { id: "32", createdAt: "2026-11-20T01:00:00.123001+01:00", reference: "ANG-26-32" },
    { id: "100", createdAt: "2026-11-20T00:00:00.123001Z", reference: "ANG-26-100" },
    { id: "101", createdAt: "2026-11-20T00:00:00.123003Z", reference: "ANG-27-101" },
  ];
  const areas = cases.map(({ id }) => commercialCollection(publicId(id), "master-data"));
  const tenant = await protectedTenant(areas);

  for (const [index, { id, createdAt, reference }] of cases.entries()) {
    const area = areas[index];
    const parts = splitCommercialRows(publicId(id), [
      row("commercial_cases", {
        id,
        kind: id === "32" ? "offer" : "alternative",
        status: "draft",
        title: `Fenstermontage ${id}`,
        reference,
        project_id: "43",
        parent_case_id: id === "32" ? null : "32",
        created_at: createdAt,
        scope_item_ids: "[]",
      }),
    ]);
    await tenant.seed(area, `${area.prefix}case`, parts.get("master-data"));
  }

  const store = createProtectedCommercial(
    tenant.client,
    new AbortController().signal,
    unusedDependency,
    unusedDependency,
    duckDriver,
  );
  try {
    const search = "ang_26-%";
    const firstPage = await store.query("commercial.cases.overview", {
      kind: "sales",
      search,
      limit: 2n,
    });
    const secondPage = await store.query("commercial.cases.list", {
      kind: "sales",
      search,
      limit: 2n,
      offset: 2n,
    });

    expect(firstPage.map(({ id }) => id)).toEqual([
      publicId("31"),
      publicId("100"),
    ]);
    expect(secondPage.map(({ id }) => id)).toEqual([publicId("32")]);

    const headers = await store.query("commercial.cases.headers", {
      projectId: publicId("43"),
    });
    expect(headers.map(({ id }) => id)).toEqual(
      ["101", "31", "100", "32"].map(publicId),
    );
    expect(headers.every((header) => !("createdAt" in header))).toBe(true);
  } finally {
    store.close();
  }
}, fixtureTimeout(30_000));

test("concurrent searches share one running case inventory and the next search observes a fresh read", async () => {
  const areas = ["34", "35"].map((id) =>
    commercialCollection(id, "master-data"),
  );
  const tenant = await protectedTenant(areas);
  for (const [index, area] of areas.entries()) {
    const values = splitCommercialRows(area.prefix.split(":")[1], [
      row("commercial_cases", {
        id: String(100 + index),
        title: index === 0 ? "Innenputz" : "Außenputz",
        reference: `ANG-26-${index + 1}`,
        kind: "offer",
        status: "draft",
        scope_item_ids: "[]",
      }),
    ]);
    await tenant.seed(area, `${area.prefix}case`, values.get("master-data"));
  }
  const original = tenant.client.query;
  let scans = 0;
  let release;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  tenant.client.query = async (path, input, options) => {
    if (path === "zerotrust.access.snapshot") {
      scans++;
      await blocked;
    }
    return original(path, input, options);
  };
  const store = createProtectedCommercial(
    tenant.client,
    new AbortController().signal,
    unusedDependency,
    unusedDependency,
    duckDriver,
  );
  try {
    const first = store.query("commercial.cases.list", {
      kind: "offer",
      search: "Innen",
    });
    const second = store.query("commercial.cases.list", {
      kind: "offer",
      search: "Außen",
    });
    expect(scans).toBe(1);
    release();
    const complete = store.query("commercial.cases.list", {
      kind: "offer",
      search: "putz",
    });
    const [inside, outside, all] = await Promise.all([first, second, complete]);
    expect(inside.map((value) => value.title)).toEqual(["Innenputz"]);
    expect(outside.map((value) => value.title)).toEqual(["Außenputz"]);
    inside[0].scopeItemIds.push("changed-by-one-reader");
    expect(all.find((value) => value.id === inside[0].id).scopeItemIds).toEqual(
      [],
    );
    await store.query("commercial.cases.list", {
      kind: "offer",
      search: "putz",
    });
    expect(scans).toBe(2);
    const failure = new Error("Inventory temporarily unavailable");
    tenant.client.query = async (path, input, options) => {
      if (path === "zerotrust.access.snapshot") {
        scans++;
        return [null, failure];
      }
      return original(path, input, options);
    };
    const rejected = await Promise.allSettled([
      store.query("commercial.cases.list", { kind: "offer", search: "Innen" }),
      store.query("commercial.cases.list", { kind: "offer", search: "Außen" }),
    ]);
    expect(scans).toBe(3);
    expect(rejected.map((value) => value.status)).toEqual([
      "rejected",
      "rejected",
    ]);
    tenant.client.query = original;
    expect(
      (await store.query("commercial.cases.list", { kind: "offer" })).length,
    ).toBe(2);
    for (const change of [
      { domains: new Set(["preferences:user:1:master-data"]), detached: false },
      { domains: new Set([areas[0].domain]), detached: true },
      { domains: new Set([CUSTOMER_COLLECTION.domain]), detached: true },
      { options: { control: true, revalidate: true }, detached: true },
    ]) {
      let resume;
      const held = new Promise((resolve) => {
        resume = resolve;
      });
      let inventories = 0;
      tenant.client.query = async (path, input, options) => {
        if (path === "zerotrust.access.snapshot") {
          inventories++;
          await held;
        }
        return original(path, input, options);
      };
      const previous = store.query("commercial.cases.list", { kind: "offer" });
      expect(inventories).toBe(1);
      announceDataChanges(tenant.client, change.domains, change.options);
      const current = store.query("commercial.cases.list", { kind: "offer" });
      expect(inventories).toBe(change.detached ? 2 : 1);
      resume();
      expect(
        (await Promise.all([previous, current])).map((values) => values.length),
      ).toEqual([2, 2]);
    }
  } finally {
    release();
    store.close();
  }
});
