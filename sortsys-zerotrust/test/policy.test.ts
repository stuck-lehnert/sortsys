import { expect, test } from "bun:test";
import {
  ACTIONS,
  allows,
  compilePolicy,
  compileReadership,
  organizationRoleRules,
  policy,
} from "../src/sortsys";
import type { Policy } from "../src/sortsys";

const rules: Policy = {
  tenant: "test", version: "1", rules: [
    { subject: "group:measure", scope: "project:123", facet: "scope", effect: "allow", actions: ["read"] },
    { subject: "group:measure", scope: "project:123", facet: "measurement", effect: "allow", actions: ["read", "create", "update"] },
    { subject: "user:1", scope: "project:123", facet: "measurement", effect: "deny", actions: ["delete"] },
  ],
};
const request = { tenant: "test", version: "1", subjects: ["user:1", "group:measure"], scope: "project:123", facet: "measurement", action: "update" } as const;

test("the explicit delivery note role applies to existing and new canonical projects only", () => {
  const subject = "user:1";
  const source = policy({
    ...rules,
    rules: [
      ...organizationRoleRules("organization-delivery-notes", subject),
      ...organizationRoleRules("organization-procurement", "user:2"),
    ],
  });
  const permissions = compilePolicy(source, [subject]);
  const readers = compileReadership(source);

  for (const scope of ["project:1:delivery-notes", "project:8:delivery-notes"]) {
    for (const facet of ["master-data", "procurement"] as const) {
      for (const action of ["read", "create", "update"] as const)
        expect(permissions.allows(scope, facet, action)).toBe(true);
      for (const action of ["delete", "grant", "approve"] as const)
        expect(permissions.allows(scope, facet, action)).toBe(false);
      expect(readers(scope, facet)).toEqual([subject]);
    }
    expect(permissions.allows(scope, "attachment", "read")).toBe(false);
  }

  const label = "project:8:delivery-project-label";
  expect(permissions.allows(label, "master-data", "read")).toBe(true);
  expect(readers(label, "master-data")).toEqual([subject]);
  for (const action of ["create", "update", "delete", "grant", "approve"] as const)
    expect(permissions.allows(label, "master-data", action)).toBe(false);
  expect(permissions.allows(label, "attachment", "read")).toBe(false);
  expect(compilePolicy(source, ["user:2"]).allows(label, "master-data", "read")).toBe(false);

  for (const scope of [
    "project:1",
    "project:01:delivery-notes",
    "project:01:delivery-project-label",
    "project:0:delivery-notes",
    "project:8000000000000:delivery-notes",
    "project:1:daily-reports",
    "catalog:products",
  ]) {
    expect(permissions.allows(scope, "master-data", "read")).toBe(false);
    expect(readers(scope, "master-data")).not.toContain(subject);
  }
});

test("a delivery note role cannot override individual denials or account suspension", () => {
  const subject = "user:1";
  const scope = "project:1:delivery-notes";
  const role = organizationRoleRules("organization-delivery-notes", subject);
  const sources = policy({
    ...rules,
    rules: [
      ...role,
      { subject, scope, facet: "master-data", effect: "deny", actions: ["read"] },
    ],
  });

  expect(compilePolicy(sources, [subject]).allows(scope, "master-data", "read")).toBe(false);
  expect(compileReadership(sources)(scope, "master-data")).toEqual([]);
  expect(compileReadership(sources)(scope, "procurement")).toEqual([subject]);

  const suspended = { ...sources, suspended: [subject] };
  expect(compilePolicy(suspended, [subject]).allows(scope, "procurement", "update")).toBe(false);
  expect(compileReadership(suspended)(scope, "procurement")).toEqual([]);

  expect(() => policy({ ...rules, rules: role.slice(0, 1) })).toThrow();
  expect(() => policy({ ...rules, rules: role.slice(0, 2) })).toThrow();
  const { origin, ...unsignedScope } = role[0]!;
  expect(origin).toBe("organization-delivery-notes");
  expect(() => policy({ ...rules, rules: [unsignedScope] })).toThrow();
});

test("project title editors can update their own delivery label without extending the delivery role", () => {
  const project = "project:8";
  const label = `${project}:delivery-project-label`;
  const editor = "user:1";
  const logistics = "user:2";
  const rootRule = { scope: project, facet: "master-data" } as const;
  const source: Policy = {
    ...rules,
    rules: [
      { ...rootRule, subject: editor, effect: "allow", actions: ["read", "update", "grant"] },
      { ...rootRule, subject: logistics, effect: "deny", actions: ["read", "update"] },
      ...organizationRoleRules("organization-delivery-notes", logistics),
    ],
  };

  const projectEditor = compilePolicy(source, [editor]);
  expect(projectEditor.allows(label, "master-data", "update")).toBe(true);
  expect(projectEditor.allows(label, "master-data", "grant")).toBe(true);
  expect(projectEditor.allows(label, "master-data", "create")).toBe(false);
  expect(projectEditor.allows("project:9:delivery-project-label", "master-data", "update")).toBe(false);
  expect(projectEditor.allows("project:8:delivery-notes", "master-data", "read")).toBe(false);

  const deliveryEditor = compilePolicy(source, [logistics]);
  expect(deliveryEditor.allows(project, "master-data", "read")).toBe(false);
  expect(deliveryEditor.allows(label, "master-data", "read")).toBe(true);
  expect(deliveryEditor.allows(label, "master-data", "update")).toBe(false);
  expect(compileReadership(source)(label, "master-data")).toEqual([editor, logistics]);

  source.rules.push({ ...rootRule, scope: label, subject: logistics, effect: "deny", actions: ["read"] });
  source.rules.push({ ...rootRule, subject: editor, effect: "deny", actions: ["update"] });
  expect(compilePolicy(source, [logistics]).allows(label, "master-data", "read")).toBe(false);
  expect(compilePolicy(source, [editor]).allows(label, "master-data", "update")).toBe(false);
  expect(compileReadership(source)(label, "master-data")).toEqual([editor]);
});

test("measurement edits do not grant price access, deletion, approval or delegation", () => {
  expect(allows(rules, request)).toBe(true);
  expect(allows(rules, { ...request, facet: "calculation", action: "read" })).toBe(false);
  for (const action of ["delete", "approve", "grant"] as const) expect(allows(rules, { ...request, action })).toBe(false);
  expect(allows(rules, { ...request, scope: "project:other" })).toBe(false);
  expect(allows(rules, { ...request, tenant: "other" })).toBe(false);
  expect(allows(rules, { ...request, version: "2" })).toBe(false);
});

test("explicit denial wins over group permissions without affecting a different action", () => {
  const current = policy(rules);
  current.rules.push({ subject: "user:1", scope: "project:123", facet: "measurement", effect: "deny", actions: ["update"] });
  expect(allows(current, request)).toBe(false);
  expect(allows(current, { ...request, action: "read" })).toBe(true);
});

test("policy schema fails closed and does not infer UI hierarchy", () => {
  expect(() => policy({ ...rules, admin: true })).toThrow();
  expect(() => policy({ ...rules, rules: [{ ...rules.rules[0], conditions: { admin: true } }] })).toThrow();
  expect(() => policy({ ...rules, rules: [{ ...rules.rules[0], actions: ["unknown"] }] })).toThrow();
  expect(allows(rules, { ...request, scope: "project:123/child" })).toBe(false);
});

test("compiled permissions match exact rule semantics for every action across users and groups", () => {
  const subjects = ["user:1", "group:measure", "user:else"], scopes = ["project:123", "project:123/child", "project:999"], facets = ["scope", "measurement", "procurement"] as const;
  const generated: Policy = { tenant: "test", version: "9", rules: [] };
  let seed = 711;
  const pick = <T>(values: readonly T[]): T => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return values[seed % values.length]!; };
  for (let i = 0; i < 80; i++) generated.rules.push({ subject: pick(subjects), scope: pick(scopes), facet: pick(facets), effect: pick(["allow", "allow", "deny"] as const), actions: [...new Set([pick(ACTIONS), pick(ACTIONS)])] });
  for (const selected of [[], ["user:1"], ["group:measure"], ["user:1", "group:measure"]]) {
    const compiled = compilePolicy(generated, selected);
    for (const scope of [...scopes, "project:absent"]) for (const facet of facets) for (const action of ACTIONS) {
      const matching = generated.rules.filter(rule => selected.includes(rule.subject) && rule.scope === scope && rule.facet === facet && rule.actions.includes(action));
      const expected = matching.some(rule => rule.effect === "allow") && !matching.some(rule => rule.effect === "deny");
      expect(compiled.allows(scope, facet, action)).toBe(expected);
      expect(allows(generated, { tenant: "test", version: "9", subjects: selected, scope, facet, action })).toBe(expected);
      expect(compiled.areas.find(area => area.scope === scope && area.facet === facet)?.actions.includes(action) ?? false).toBe(expected);
    }
  }
});

test("compiled grants remain immutable and do not infer reads from writes", () => {
  const source = policy(rules);
  source.rules.push({ subject: "user:1", scope: "project:write-only", facet: "scope", effect: "allow", actions: ["update"] });
  const compiled = compilePolicy(source, request.subjects);
  expect(compiled.allows("project:write-only", "scope", "update")).toBe(true);
  expect(compiled.allows("project:write-only", "scope", "read")).toBe(false);
  expect(compiled.allows({ toString: () => "project:write-only" } as unknown as string, "scope", "update")).toBe(false);
  expect(compiled.allows("project:write-only", { toString: () => "scope" } as unknown as "scope", "update")).toBe(false);
  expect(compiled.allows("project:write-only", "scope", { toString: () => "update" } as unknown as "update")).toBe(false);
  expect(compiled.allows("project:write-only", "scope", "constructor" as "update")).toBe(false);
  source.rules[0]!.actions.push("update");
  expect(compiled.allows("project:123", "scope", "update")).toBe(false);
  expect(() => Array.prototype.push.call(compiled.areas[0]!.actions, "delete")).toThrow();
  expect(() => Object.assign(compiled.areas[0]!, { scope: "project:other" })).toThrow();
});

test("a signed account suspension vetoes root and inherited grants without removing individual rules", () => {
  const source = { tenant: "test", version: "1", rules: [{ subject: "user:1", scope: "project:4", facet: "master-data" as const, effect: "allow" as const, actions: [...ACTIONS] }], suspended: ["user:1"] };
  const blocked = compilePolicy(source, ["user:1"]);
  for (const action of ACTIONS) expect(blocked.allows("project:4", "master-data", action)).toBe(false);
  expect(blocked.areas[0]!.actions).toEqual([]);
  expect(compilePolicy({ ...source, suspended: [] }, ["user:1"]).allows("project:4", "master-data", "read")).toBe(true);
  expect(source.rules).toHaveLength(1);
  for (const suspended of [["user:0"], ["user:01"], ["user:1", "user:1"], ["user:2", "user:1"], ["group:all"]]) expect(() => policy({ ...source, suspended })).toThrow();
});
