import {
  InvalidProtectedData,
  DELIVERY_NOTES_ROLE,
  isOrganizationRole,
  ORGANIZATION_ROLES,
  organizationDeliveryFacet,
  organizationRoleRules,
  reconcilePolicyRules,
  record,
  type OrganizationRole,
  type Rule,
} from "@sortsys/zerotrust/sortsys";
import { MASTER_DATA_AREAS } from "./accessProfiles";
import type { Collection } from "../data/protectedObjects";

export const organizationRoles = Object.keys(
  ORGANIZATION_ROLES,
) as OrganizationRole[];
export type OrganizationRoleState = Record<OrganizationRole, boolean>;
export type OrganizationRolePatch = Partial<OrganizationRoleState>;
type RegisteredDomain = { id: string; scope: string; facet: string };

export function emptyOrganizationRoles(): OrganizationRoleState {
  return Object.fromEntries(
    organizationRoles.map((role) => [role, false]),
  ) as OrganizationRoleState;
}

export function memberOrganizationRoles(
  rules: readonly Rule[],
  subject: string,
): OrganizationRoleState {
  const state = emptyOrganizationRoles();
  for (const rule of rules) {
    if (
      rule.subject === subject &&
      rule.origin &&
      isOrganizationRole(rule.origin)
    )
      state[rule.origin] = true;
  }
  return state;
}

export function parseOrganizationRolePatch(
  input: unknown,
): OrganizationRolePatch {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new InvalidProtectedData();
  const keys = Object.keys(input);
  const data = record(input, keys);
  const result: OrganizationRolePatch = {};
  for (const key of keys) {
    const enabled = data[key];
    if (!isOrganizationRole(key) || typeof enabled !== "boolean")
      throw new InvalidProtectedData();
    result[key] = enabled;
  }
  return result;
}

export function editOrganizationRoles(
  current: readonly Rule[],
  subject: string,
  patch: OrganizationRolePatch,
  registered?: readonly RegisteredDomain[],
) {
  const changed = organizationRoles.filter((role) =>
    Object.hasOwn(patch, role),
  );
  const domains = new Set<string>();
  const desired = changed.flatMap((role) => {
    const rules = organizationRoleRules(role, subject);
    if (role !== DELIVERY_NOTES_ROLE) {
      for (const { scope, facet } of rules) domains.add(`${scope}:${facet}`);
    }
    return patch[role] ? rules : [];
  });
  const rules = reconcilePolicyRules(
    current,
    desired,
    (rule) =>
      rule.subject === subject &&
      !!rule.origin &&
      isOrganizationRole(rule.origin) &&
      changed.includes(rule.origin),
  );
  const areas: Collection[] = Object.values(MASTER_DATA_AREAS).filter((area) =>
    domains.has(area.domain),
  );
  if (areas.length !== domains.size) throw new InvalidProtectedData();

  if (changed.includes(DELIVERY_NOTES_ROLE)) {
    if (!registered) throw new InvalidProtectedData();
    for (const domain of registered) {
      const { id, scope } = domain;
      const facet = organizationDeliveryFacet(scope, domain.facet);
      if (!facet) continue;
      if (id !== `${scope}:${facet}`) throw new InvalidProtectedData();
      areas.push({ domain: id, scope, facet, prefix: "" });
    }
  }

  return { rules, areas };
}
