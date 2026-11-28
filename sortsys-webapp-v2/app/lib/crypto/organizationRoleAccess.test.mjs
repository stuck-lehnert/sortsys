import { expect, test } from "bun:test";
import { compilePolicy } from "@sortsys/zerotrust/sortsys";
import { patchAccessRules } from "./accessProfiles";
import {
  editOrganizationRoles,
  memberOrganizationRoles,
  parseOrganizationRolePatch,
} from "./organizationRoleAccess";

test("removing one business role preserves independent permissions and explicit denials", () => {
  const subject = "user:2";
  const direct = { subject, facet: "master-data" };
  const manual = [
    {
      ...direct,
      scope: "catalog:products",
      actions: ["update"],
      effect: "allow",
    },
    { ...direct, scope: "catalog:contacts", actions: ["read"], effect: "deny" },
  ];
  const enabled = editOrganizationRoles(manual, subject, {
    "organization-office": true,
    "organization-procurement": true,
  });
  const purchaseRemoved = editOrganizationRoles(enabled.rules, subject, {
    "organization-procurement": false,
  });
  expect(memberOrganizationRoles(purchaseRemoved.rules, subject)).toEqual({
    "organization-office": true,
    "organization-procurement": false,
    "organization-delivery-notes": false,
  });
  expect(purchaseRemoved.rules.filter((rule) => !rule.origin)).toEqual(manual);
  const access = compilePolicy(
    {
      tenant: "test",
      version: "1",
      rules: purchaseRemoved.rules,
    },
    [subject],
  );
  expect(access.allows("catalog:products", "master-data", "read")).toBe(true);
  expect(access.allows("catalog:products", "master-data", "update")).toBe(true);
  expect(access.allows("catalog:products", "procurement", "read")).toBe(false);
  expect(access.allows("catalog:contacts", "master-data", "read")).toBe(false);
});

test("cross-project delivery assignment targets only registered delivery domains and preserves direct access", () => {
  const subject = "user:2";
  const first = "project:1:delivery-notes";
  const second = "project:2:delivery-notes";
  const direct = { subject, scope: first, facet: "master-data", actions: ["read"], effect: "allow" };
  const registered = [
    { id: `${first}:master-data`, scope: first, facet: "master-data" },
    { id: `${second}:procurement`, scope: second, facet: "procurement" },
    {
      id: "project:1:delivery-project-label:master-data",
      scope: "project:1:delivery-project-label",
      facet: "master-data",
    },
    { id: "project:1:master-data", scope: "project:1", facet: "master-data" },
  ];

  const role = { "organization-delivery-notes": true };
  expect(() => editOrganizationRoles([direct], subject, role)).toThrow();
  const assigned = editOrganizationRoles([direct], subject, role, registered);
  expect(assigned.areas.map(({ domain }) => domain)).toEqual([
    `${first}:master-data`,
    `${second}:procurement`,
    "project:1:delivery-project-label:master-data",
  ]);
  expect(memberOrganizationRoles(assigned.rules, subject)["organization-procurement"]).toBe(false);
  expect(memberOrganizationRoles(assigned.rules, subject)["organization-delivery-notes"]).toBe(true);

  const removed = editOrganizationRoles(
    assigned.rules,
    subject,
    { "organization-delivery-notes": false },
    registered,
  );
  expect(removed.rules).toEqual([direct]);
  expect(removed.areas).toEqual(assigned.areas);
});

test("role patches accept only supported incremental boolean decisions", () => {
  expect(parseOrganizationRolePatch({ "organization-office": false })).toEqual({
    "organization-office": false,
  });
  expect(() => parseOrganizationRolePatch({ ":admin": true })).toThrow();
  expect(() =>
    parseOrganizationRolePatch({ "organization-procurement": "yes" }),
  ).toThrow();
  expect(() => parseOrganizationRolePatch([])).toThrow();
});

test("clearing a catalogue override restores role access without granting independent rights", () => {
  const subject = "user:2";
  const area = { scope: "catalog:products", facet: "master-data" };
  const management = {
    subject,
    ...area,
    actions: ["grant"],
    effect: "allow",
  };
  const withRole = editOrganizationRoles([management], subject, {
    "organization-office": true,
  }).rules;
  const denied = patchAccessRules(withRole, subject, [
    { area, patch: { read: false } },
  ]);
  const canRead = (rules) =>
    compilePolicy({ tenant: "test", version: "1", rules }, [subject]).allows(
      area.scope,
      area.facet,
      "read",
    );
  expect(canRead(denied)).toBe(false);

  const inherited = patchAccessRules(denied, subject, [
    { area, patch: { read: null, update: null } },
  ]);
  expect(inherited).toEqual(withRole);
  expect(canRead(inherited)).toBe(true);

  const removed = editOrganizationRoles(inherited, subject, {
    "organization-office": false,
  }).rules;
  expect(removed).toEqual([management]);
  expect(canRead(removed)).toBe(false);
});
