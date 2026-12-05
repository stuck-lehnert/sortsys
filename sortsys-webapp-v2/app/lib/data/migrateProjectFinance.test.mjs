import { expect, spyOn, test } from "bun:test";
import * as copy from "./copyCollection";
import { prepareProjectFinance } from "./migrateProjectFinance";
import * as provisioning from "./prepareCollections";
import { financialCollection } from "./projectFinancialData";
import * as objects from "./protectedObjects";
import { row } from "./testing/businessRow.mjs";

test("finance copies both invoice prefixes without repeating a domain within a batch", async () => {
  const [manualOffer, managedOffer, manualInvoice, issuedInvoice] = [
    ["1", "offer", null],
    ["2", "offer", "7"],
    ["3", "invoice", null],
    ["4", "invoice", "8"],
  ].map(([id, type, caseId]) => row("project_financial_entries", {
    id,
    type,
    project_id: "1",
    commercial_case_id: caseId,
    amount: 500,
  }));
  const tables = {
    projects: [row("projects", { id: "1" }), row("projects", { id: "2" })],
    project_financial_entries: [manualOffer, managedOffer, manualInvoice, issuedInvoice],
  };
  const source = {
    async query(sql) {
      const table = / FROM "([^"]+)"$/.exec(sql)[1];
      return { rows: tables[table].map(({ values }) => values) };
    },
  };
  const prepare = spyOn(provisioning, "prepareOwnerCollections")
    .mockResolvedValue(undefined);
  const access = spyOn(objects, "protectedCollections").mockResolvedValue(() => {});
  const publish = spyOn(copy, "copyProtectedAreas").mockResolvedValue(undefined);

  try {
    await prepareProjectFinance({}, source, "owner", new AbortController().signal);

    expect(publish).toHaveBeenCalledTimes(2);
    expect(access).toHaveBeenCalledTimes(1);
    const [first, second] = publish.mock.calls;
    const manual = first[1];
    const issued = second[1];
    expect(first[3]).toBe(second[3]);
    expect(prepare.mock.calls[0][2]).toEqual(manual.map(({ area }) => area));
    expect(manual.map(({ area }) => area)).toEqual([
      financialCollection("1", "offer"),
      financialCollection("1", "invoice"),
      financialCollection("2", "offer"),
      financialCollection("2", "invoice"),
    ]);
    expect(issued.map(({ area }) => area)).toEqual([
      financialCollection("1", "invoice", true),
      financialCollection("2", "invoice", true),
    ]);
    expect(issued[0].area.domain).toBe(manual[1].area.domain);
    expect(issued[0].area.prefix).not.toBe(manual[1].area.prefix);

    const decoded = ({ rows, validate }) => rows.map(({ value, id }) =>
      validate(value, id).row,
    );
    expect(manual.map(decoded)).toEqual([[manualOffer], [manualInvoice], [], []]);
    expect(issued.map(decoded)).toEqual([[issuedInvoice], []]);
  } finally {
    for (const spy of [publish, access, prepare]) spy.mockRestore();
  }
});
