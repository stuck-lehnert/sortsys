import { expect, test } from "bun:test";
import { row } from "./rowCodec.test.mjs";
import { createProjectMatcher, projectChanges, projectCollection, projectCreationInput, projectDomainId, projectPayload, wireProject } from "./projectData";
import { projectContactLinks, projectContactRow } from "./projectWrites";

test("creation validates and normalizes contacts with the same rules as project edits", () => {
  const contacts = [
    { contactId: "35", label: "Alt" },
    { contactId: "36" },
    { contactId: "35", label: " Bauleitung " },
  ];
  const creation = projectCreationInput({ title: " Renovierung ", contacts });
  const links = projectContactLinks(creation.contacts);

  expect(creation.changes.title).toBe("Renovierung");
  expect([...links]).toEqual([["101", "Bauleitung"], ["102", null]]);
  expect(projectContactRow("100", "101", links.get("101")).values).toEqual({
    project_id: "100",
    contact_id: "101",
    label: "Bauleitung",
  });
  expect(projectCreationInput({ title: "Werkstatt" }).contacts).toBeUndefined();
  expect(() => projectChanges({ contacts }, false)).toThrow();
  expect(() => projectContactLinks([{ contactId: "-1" }])).toThrow();
});

function payload() { return { format: "sortsys-project-v1", project: row("projects", { id: "100", title: "Fenstersanierung", address: '{"city":"Nürnberg","streetAddress":"Pirckheimer Straße"}' }),
  contacts: [row("project_contacts", { project_id: "100", contact_id: "101", label: "Bauleitung" })] }; }
test("project scopes and payloads bind identity and exclude other facets and relations", () => {
  const source = payload();
  expect(projectCollection("34").domain).toBe("project:34:master-data");
  expect(projectDomainId("project:34:calculation")).toBeNull();
  expect(projectPayload(source, "project:34", "34").contacts.length).toBe(1);
  for (const invalid of [{ ...source, project: { ...source.project, values: { ...source.project.values, net_amount: "123.00" } } },
    { ...source, contacts: [...source.contacts, ...source.contacts] }, { ...source, contacts: [row("project_contacts", { project_id: "102", contact_id: "101" })] }])
    expect(() => projectPayload(invalid, "project:34", "34")).toThrow();
  expect(() => projectPayload(source, "project:35", "34")).toThrow();
  expect(() => projectPayload({ ...source, project: null }, "project:34", "34")).toThrow();
  expect(projectPayload({ ...source, project: null, contacts: [] }, "project:34", "34").project).toBeNull();
});
test("project changes retain absent fields and submillisecond input, reject malformed dates and identities", () => {
  expect(projectChanges({ title: " Fenster " }, false)).toEqual({ title: "Fenster" });

  const original = "2026-11-09T12:00:00.123456+01:00";
  expect(projectChanges({ orderReceivedAt: original }, false)).toEqual({
    order_received_at: original,
  });
  expect(projectChanges({ orderReceivedAt: new Date(original) }, false)).toEqual({
    order_received_at: "2026-11-09T11:00:00.123Z",
  });
  expect(projectChanges({ orderReceivedAt: null }, false)).toEqual({
    order_received_at: null,
  });

  const invalid = [
    {},
    { title: " " },
    { customerId: "-1" },
    { salary: 1 },
    { orderReceivedAt: "2026-11-09" },
    { orderReceivedAt: "2026-02-30T12:00:00Z" },
    { orderReceivedAt: "2026-11-09T24:00:00Z" },
    { address: { city: "Nürnberg" } },
  ];
  for (const input of invalid) {
    expect(() => projectChanges(input, false)).toThrow();
  }
});
test("project search covers title and address, without hidden keys or other project data", () => {
  const project = wireProject(projectPayload(payload(), "project:34", "34"));
  expect(createProjectMatcher("Fenster Nürn")(project)).toBe(true);
  expect(createProjectMatcher("Pirckheimer")(project)).toBe(true);
  for (const search of ["customerId", "createdAt", "2026", "Bauleitung", "Hamburg"])
    expect(createProjectMatcher(search)(project)).toBe(false);
});
