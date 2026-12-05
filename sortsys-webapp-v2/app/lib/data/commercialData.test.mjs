import { expect, spyOn, test } from "bun:test";
import {
  areaKey,
  base64,
  bytes,
  encryptObject,
  frame,
  objectPacketHash,
  signingPair,
  verify,
} from "@sortsys/zerotrust/sortsys";
import { row } from "./rowCodec.test.mjs";
import { publicId } from "./products";
import { COMMERCIAL_FACETS } from "./commercialAreas";
import {
  commercialCaseLinks,
  commercialLinksFrame,
  commercialLinksPacket,
  financialLinkFrame,
  projectRegisterLinksFrame,
  reviewCommercialLinks,
} from "./commercialCaseLinks";
import { emptyProjectCommercial } from "./projectCommercial";
import { prepareOfferRetirement } from "./commercialRetirement";
import * as collections from "./protectedObjects";
import {
  commercialAmountFacet,
  commercialCents,
  commercialFacetPayload,
  commercialMoney,
  joinCommercialFacets,
  splitCommercialRows,
  wireCommercialCase,
  wireCommercialEvents,
  wireCommercialInvoice,
} from "./commercialData";
import {
  checkConfirmationSources,
  RestoreDocumentConflict,
} from "./commercialRegistrations";

function source(kind = "offer") {
  return [row("commercial_cases", { id: "100", title: "Fenstersanierung", kind, status: "draft", scope_item_ids: '["window-1"]', notes: "Interner Lohnansatz 53,71", net_amount: "1234567890123.45" }),
    row("commercial_documents", { id: "101", case_id: "100", purpose: kind === "invoice" ? "invoice" : "offer", phase: kind === "invoice" ? "89" : "84", file_name: "Fenstersanierung.x84", object_key: "private-source-storage-key", net_amount: "9876543210123.45" }),
    row("commercial_case_events", { id: "102", case_id: "100", action: "created", status: "draft" })];
}
function clone(parts) { return new Map([...parts].map(([facet, value]) => [facet, structuredClone(value)])); }
const sorted = rows => rows.slice().sort((a, b) => a.table.localeCompare(b.table) || String(a.values.id).localeCompare(String(b.values.id)));

test("workflow history uses the original microseconds and numeric event order", () => {
  const earlier = "2026-11-20T09:00:00.123455Z";
  const later = "2026-11-20T09:00:00.123456Z";
  const event = (id, createdAt, actorId) => row("commercial_case_events", {
    id,
    case_id: "100",
    action: "created",
    status: "draft",
    created_at: createdAt,
    created_by_user_id: actorId,
  });

  const history = wireCommercialEvents([
    event("32", later, "2"),
    event("31", later, null),
    event("33", earlier, "1"),
  ]);

  expect(history.map(({ id, createdAt, actorId }) => ({ id, createdAt, actorId }))).toEqual([
    { id: publicId("33"), createdAt: earlier, actorId: "1" },
    { id: publicId("31"), createdAt: later, actorId: undefined },
    { id: publicId("32"), createdAt: later, actorId: "2" },
  ]);
});

test("offer retirement signs the epoch and reference, only with explicit delete grants", async () => {
  const tenant = "retire-test";
  const subject = "user:2";
  const scope = "commercial:34";
  const signingKey = await signingPair();
  const payload = splitCommercialRows("34", source()).get("master-data");
  const envelope = await encryptObject(
    {
      tenant,
      scope,
      facet: "master-data",
      object: `${scope}:master-data:case`,
      generation: "1",
      policyVersion: "3",
      revision: "1",
      author: subject,
    },
    bytes(JSON.stringify(payload)),
    await areaKey(),
    signingKey.privateKey,
  );
  const snapshot = {
    account: { tenant, identity: { signingKey } },
    subject,
    authorityGeneration: "2",
    contentEpoch: "4",
    policy: {
      tenant,
      version: "3",
      rules: COMMERCIAL_FACETS.map((facet) => ({
        subject,
        scope,
        facet,
        actions: ["delete"],
        effect: "allow",
      })),
    },
    object: { envelope, value: payload },
    live() {},
  };
  const read = spyOn(collections, "protectedLivePacket")
    .mockResolvedValue(snapshot);
  const signal = new AbortController().signal;

  try {
    const { title, command } = await prepareOfferRetirement({}, "34", signal);
    const canonical = JSON.stringify(envelope, Object.keys(envelope).sort());
    const digest = await crypto.subtle.digest("SHA-256", bytes(canonical));
    const reference = Buffer.from(digest).toString("hex");
    const message = (epoch, hash) => frame("sortsys/commercial-retirement/v1", [
      tenant,
      subject,
      "2",
      "3",
      epoch,
      "34",
      hash,
    ]);

    expect(title).toBe("Fenstersanierung");
    expect(command.expectedReference).toBe(reference);
    expect(command.contentEpoch).toBe("4");
    await verify(signingKey.publicKey, command.signature, message("4", reference));
    await expect(
      verify(signingKey.publicKey, command.signature, message("5", reference)),
    ).rejects.toThrow();
    await expect(
      verify(signingKey.publicKey, command.signature, message("4", "00".repeat(32))),
    ).rejects.toThrow();

    const linked = source();
    linked[0].values.project_id = "64";
    snapshot.object.value = splitCommercialRows("34", linked).get("master-data");
    await expect(prepareOfferRetirement({}, "34", signal)).rejects.toThrow();

    snapshot.object.value = payload;
    snapshot.policy.rules.pop();
    await expect(prepareOfferRetirement({}, "34", signal)).rejects.toThrow();
  } finally {
    read.mockRestore();
  }
});

test("deletion metadata binds all case and document links without commercial details", () => {
  const rows = source("alternative");
  rows[0].values.parent_case_id = "64";
  rows[1].values.source_document_id = "99";
  rows[1].values.source_version = "1";
  rows.push(row("commercial_documents", {
    ...rows[1].values,
    id: "98",
    source_document_id: null,
    source_version: null,
  }));

  const master = () => splitCommercialRows("34", rows).get("master-data");
  expect(commercialCaseLinks(master())).toEqual({
    standaloneOffer: true,
    parentCase: "20",
    documents: [{ id: "32", source: null }, { id: "35", source: "33" }],
  });

  rows[0].values.project_id = "64";
  expect(commercialCaseLinks(master()).standaloneOffer).toBe(false);
  rows[0].values.project_id = null;
  rows[0].values.kind = "invoice";
  expect(commercialCaseLinks(master()).standaloneOffer).toBe(false);

  const incomplete = master();
  delete incomplete.rows.find((row) => row.table === "commercial_documents")
    .values.source_document_id;
  expect(() => commercialCaseLinks(incomplete)).toThrow();
});

test("case relationship signatures cannot be copied onto another ciphertext revision", async () => {
  const signing = await signingPair();
  const payload = splitCommercialRows("34", source()).get("master-data");
  const body = bytes(JSON.stringify(payload));
  const key = await areaKey();
  const context = {
    tenant: "test-tenant",
    scope: "commercial:34",
    object: "commercial:34:master-data:case",
    facet: "master-data",
    revision: "1",
    generation: "1",
    policyVersion: "1",
    author: "user:2",
  };

  const envelope = await encryptObject(context, body, key, signing.privateKey);
  const later = await encryptObject({ ...context, revision: "2" }, body, key, signing.privateKey);
  const { signature, ...links } = await commercialLinksPacket(envelope, payload, signing.privateKey);
  const originalFrame = commercialLinksFrame(await objectPacketHash(envelope), links);
  const laterFrame = commercialLinksFrame(await objectPacketHash(later), links);

  await expect(verify(signing.publicKey, signature, originalFrame)).resolves.toBeUndefined();
  await expect(verify(signing.publicKey, signature, laterFrame)).rejects.toThrow();
  await expect(
    commercialLinksPacket(envelope, { ...payload, caseId: "35" }, signing.privateKey),
  ).rejects.toThrow();
});

test("a legacy review signs the exact storage reference separately from object publication", async () => {
  const author = await signingPair();
  const authority = await signingPair();
  const payload = splitCommercialRows("34", source()).get("master-data");
  const context = {
    tenant: "test-tenant",
    scope: "commercial:34",
    object: "commercial:34:master-data:case",
    facet: "master-data",
    revision: "1",
    generation: "1",
    policyVersion: "1",
    author: "user:2",
  };
  const envelope = await encryptObject(
    context, bytes(JSON.stringify(payload)), await areaKey(), author.privateKey,
  );

  const review = await reviewCommercialLinks({ envelope, value: payload }, authority.privateKey);
  const { signature, ...links } = review.links;
  const statement = commercialLinksFrame(await objectPacketHash(envelope), links);
  const reviewFrame = (reference) => frame("sortsys/commercial-legacy-binding/v1", [
    context.tenant, review.domain, review.object, reference, base64(statement),
  ]);

  expect(review.reference).toMatch(/^[a-f0-9]{64}$/);
  expect(review.object).toBe(context.object);
  expect(links).toEqual(commercialCaseLinks(payload));
  await expect(verify(authority.publicKey, signature, reviewFrame(review.reference))).resolves.toBeUndefined();
  await expect(verify(authority.publicKey, signature, reviewFrame("0".repeat(64)))).rejects.toThrow();
  await expect(verify(authority.publicKey, signature, statement)).rejects.toThrow();
});

test("financial proofs disclose the case link, not the amount or entry ID as a link", async () => {
  const signing = await signingPair();
  const key = await areaKey();

  for (const [type, facet, object, caseId] of [
    ["offer", "offer-prices", "financial:3:offer:4", null],
    ["invoice", "billing", "financial:3:invoice:4", null],
    ["invoice", "billing", "immutable:project:3:billing:financial-invoice:4", "7"],
  ]) {
    const value = {
      format: "sortsys-project-financial-v1",
      row: row("project_financial_entries", {
        id: "4",
        project_id: "3",
        type,
        commercial_case_id: caseId,
        amount: 128.75,
        comment: "Interner Vermerk",
      }),
      exactAmount: null,
    };
    const context = {
      tenant: "test-tenant", scope: "project:3", object, facet,
      revision: "1", generation: "1", policyVersion: "1", author: "user:2",
    };
    const envelope = await encryptObject(context, bytes(JSON.stringify(value)), key, signing.privateKey);
    const proof = await commercialLinksPacket(envelope, value, signing.privateKey);
    expect(proof).toEqual({ financialCase: caseId, signature: expect.any(String) });

    const hash = await objectPacketHash(envelope);
    await expect(verify(signing.publicKey, proof.signature, financialLinkFrame(hash, caseId)))
      .resolves.toBeUndefined();
    await expect(verify(signing.publicKey, proof.signature, financialLinkFrame(hash, "4")))
      .rejects.toThrow();
    await expect(commercialLinksPacket(envelope, {
      ...value,
      row: { ...value.row, values: { ...value.row.values, project_id: "5" } },
    }, signing.privateKey)).rejects.toThrow();
  }
});

test("project registers attest to offer and award references, but not their contents", async () => {
  const signing = await signingPair();
  const key = await areaKey();
  const offer = {
    ...emptyProjectCommercial("3", "offer-prices"),
    mainCaseId: "7",
    offers: [
      {
        row: row("project_financial_entries", {
          id: "4", project_id: "3", type: "offer",
          commercial_case_id: "2", amount: 128.75,
        }),
        exactAmount: null,
      },
    ],
  };
  const award = {
    ...emptyProjectCommercial("3", "procurement"),
    awards: [
      { caseId: "7", parentCaseId: "2", scopeItemIds: ["private-position"] },
      { caseId: "2", parentCaseId: null, scopeItemIds: ["other-position"] },
    ],
  };

  for (const register of [offer, award]) {
    const { facet } = register;
    const context = {
      tenant: "test-tenant", scope: "project:3", facet,
      object: `project:3:${facet}:workflow:register`, revision: "1",
      generation: "1", policyVersion: "1", author: "user:2",
    };
    const value = bytes(JSON.stringify(register));
    const envelope = await encryptObject(context, value, key, signing.privateKey);
    const proof = await commercialLinksPacket(envelope, register, signing.privateKey);
    expect(proof).toEqual({ projectCases: ["2", "7"], signature: expect.any(String) });

    const hash = await objectPacketHash(envelope);
    await expect(verify(signing.publicKey, proof.signature, projectRegisterLinksFrame(hash, ["2", "7"])))
      .resolves.toBeUndefined();
    await expect(verify(signing.publicKey, proof.signature, projectRegisterLinksFrame(hash, ["7"])))
      .rejects.toThrow();
  }
});

test("commercial headers, prices, notes, scope and source references round trip under independent facets", () => {
  const original = source(), parts = splitCommercialRows("34", original);
  expect([...parts.keys()]).toEqual(COMMERCIAL_FACETS);
  expect(sorted(joinCommercialFacets("34", parts))).toEqual(sorted(original));
  const master = JSON.stringify(parts.get("master-data"));
  for (const canary of ["1234567890123.45", "9876543210123.45", "Lohnansatz", "window-1", "private-source-storage-key", "net_amount", "notes", "scope_item_ids", "object_key"]) expect(master).not.toContain(canary);
  expect(JSON.stringify(parts.get("offer-prices"))).toContain("9876543210123.45");
  expect(JSON.stringify(parts.get("calculation"))).toContain("Lohnansatz");
  expect(JSON.stringify(parts.get("attachment"))).toContain("private-source-storage-key");
});
test("reading only master data cannot synthesize a price, internal note or selected scope", () => {
  const all = splitCommercialRows("34", source()), partial = joinCommercialFacets("34", new Map([["master-data", all.get("master-data")]]));
  const output = wireCommercialCase(partial);
  expect(output.title).toBe("Fenstersanierung"); expect(output.netAmount).toBeNull(); expect(output.notes).toBeNull(); expect(output.scopeItemIds).toEqual([]);
  expect(output.modifiedAt).toBe("2026-11-08T12:30:00.123456Z");
  expect(partial.find(row => row.table === "commercial_documents").values.object_key).toBe("");
  const withNotes = new Map([["master-data", all.get("master-data")], ["calculation", all.get("calculation")]]);
  expect(wireCommercialCase(joinCommercialFacets("34", withNotes)).notes).toContain("Lohnansatz");
  expect(wireCommercialCase(joinCommercialFacets("34", withNotes)).netAmount).toBeNull();
});
test("commercial facet readers reject misplaced private fields, missing rows and cross-case substitution", () => {
  const all = splitCommercialRows("34", source());
  const invalid = [
    parts => { parts.get("master-data").rows.find(row => row.table === "commercial_cases").values.notes = "injected"; },
    parts => { parts.get("offer-prices").rows.pop(); },
    parts => { parts.get("scope").caseId = "35"; },
    parts => { parts.get("attachment").rows[0].values.case_id = "101"; },
    parts => { parts.get("calculation").rows.push(structuredClone(parts.get("calculation").rows[0])); },
    parts => { parts.get("master-data").rows[0].values.unrecognized_column = true; },
    parts => { parts.get("offer-prices").rows.find(row => row.table === "commercial_cases").values.net_amount = "123.456"; },
    parts => { parts.get("scope").schema = "different-schema"; },
    parts => { parts.get("master-data").rows.find(row => row.table === "commercial_documents").values.file_name = "../escape.x84"; },
    parts => { parts.get("master-data").rows.find(row => row.table === "commercial_documents").values.version = "0"; },
  ];
  for (const corrupt of invalid) { const parts = clone(all); corrupt(parts); expect(() => joinCommercialFacets("34", parts)).toThrow(); }
  expect(() => splitCommercialRows("35", source())).toThrow();
});
test("independently loaded commercial fragments reject foreign cases, wrong ownership and invalid cells before projection", () => {
  const all = splitCommercialRows("34", source());
  for (const [facet, corrupt] of [
    ["master-data", part => { part.rows.find(row => row.table === "commercial_cases").values.net_amount = "1.00"; }],
    ["offer-prices", part => { part.rows.find(row => row.table === "commercial_documents").values.case_id = "999"; }],
    ["calculation", part => { part.rows[0].values.notes = 123; }],
    ["scope", part => { delete part.rows[0].values.scope_item_ids; }],
    ["attachment", part => { part.rows[0].values.net_amount = "1.00"; }],
  ]) {
    const part = structuredClone(all.get(facet)); corrupt(part);
    expect(() => commercialFacetPayload(part, "34", facet)).toThrow();
  }
});
test("supplier, calculation and invoice amounts follow their actual private area", () => {
  for (const [kind, facet] of [["subcontract", "procurement"], ["procurement", "procurement"], ["calculation", "calculation"], ["invoice", "billing"], ["progress_invoice", "billing"], ["final_invoice", "billing"]]) {
    const parts = splitCommercialRows("34", source(kind));
    expect(commercialAmountFacet(kind)).toBe(facet);
    expect(JSON.stringify(parts.get(facet))).toContain("1234567890123.45");
    for (const other of COMMERCIAL_FACETS.filter(value => value !== facet)) expect(JSON.stringify(parts.get(other))).not.toContain("1234567890123.45");
  }
});
test("invoice details and payments stay in billing and retain exact decimal sums", () => {
  const original = [...source("invoice"), row("commercial_invoice_details", { case_id: "100", basis: "work", vat_rate: "19.00", total_net: "1234567890123.45", gross_amount: "1469135789246.91", deducted_net: "0.00" }),
    row("commercial_invoice_payments", { id: "103", case_id: "100", amount: "1234567890123.40", reference: "Abschlag 1" }), row("commercial_invoice_payments", { id: "104", case_id: "100", amount: "0.05", reference: "Restbetrag" })];
  const parts = splitCommercialRows("34", original), restored = joinCommercialFacets("34", parts);
  expect(sorted(restored)).toEqual(sorted(original)); expect(wireCommercialInvoice(restored).paidAmount).toBe("1234567890123.45");
  expect(wireCommercialInvoice(joinCommercialFacets("34", new Map([["master-data", parts.get("master-data")]])))).toBeNull();
  for (const other of COMMERCIAL_FACETS.filter(facet => facet !== "billing")) expect(JSON.stringify(parts.get(other))).not.toContain("Restbetrag");
  expect(commercialMoney(commercialCents("-0.05") + commercialCents("1.1"))).toBe("1.05");
  for (const invalid of [1.23, "1,23", "1.234", "NaN", "1e3"]) expect(() => commercialCents(invalid)).toThrow();
});

test("a retained confirmation requires the referenced order version in the same restored case", () => {
  const order = row("commercial_documents", {
    id: "101",
    case_id: "100",
    phase: "86",
    purpose: "order",
    version: "2",
  });
  const confirmation = row("commercial_documents", {
    id: "102",
    case_id: "100",
    phase: "87",
    purpose: "confirmation",
    source_document_id: "101",
    source_version: "2",
  });
  const retained = new Map([["confirmation", confirmation]]);
  expect(() => checkConfirmationSources([order], retained)).not.toThrow();
  expect(() => checkConfirmationSources([], retained)).toThrow(
    RestoreDocumentConflict,
  );
  const invalidOrders = [
    { version: "1" },
    { case_id: "200" },
    { phase: "84", purpose: "offer" },
  ];
  for (const fields of invalidOrders) {
    const values = { ...order.values, ...fields };
    expect(() =>
      checkConfirmationSources([{ ...order, values }], retained),
    ).toThrow(RestoreDocumentConflict);
  }
});
