import type { QueryInput, QueryPath } from "@sortsys/v2-client";
import { useCallback } from "react";
import { useSessionInfo } from "~/hooks/useSessionInfo";
import { client } from "~/lib/client";
import type { Role } from "~/type-helpers";

// These lookups supplement another view. Projects, tools and active colleagues
// have personal or reduced views which the API filters for each signed-in user.
const readRoles = {
  "contacts.get": "view:contacts",
  "contacts.list": "view:contacts",
  "customers.get": "view:customers",
  "customers.list": "view:customers",
  "deliveryNotes.get": "view:deliveryNotes",
  "products.get": "view:products",
  "products.list": "view:products",
  "products.vendors.get": "view:productVendors",
  "products.vendors.list": "view:productVendors",
  "projects.get": "view:projects",
  "regieReports.get": "view:regieReports",
  "tools.get": "view:tools",
} satisfies Partial<Record<QueryPath, Role>>;

type RelatedPath = keyof typeof readRoles;

// A booking may refer to a project the user isn't assigned to or to a tool
// already returned. Resolve these references from the API's personal lists.
// A direct lookup of an out-of-scope ID would issue a not-found error report.
const personalReads: {
  [Path in RelatedPath]?: (input: QueryInput<Path>) => ReturnType<typeof client.query<Path>>;
} = {
  "projects.get": async ({ id }) => {
    const [projects, error] = await client.query("projects.list", {}, { strategy: "network-only" });
    return [projects?.find(project => project.id === id) ?? null, error];
  },
  "tools.get": async ({ id }) => {
    const [tools, error] = await client.query("tools.list", {}, { strategy: "network-only" });
    return [tools?.find(tool => tool.id === id) ?? null, error];
  },
};

export function useRelatedQuery() {
  const session = useSessionInfo();
  return useCallback(
    async <Path extends RelatedPath>(
      path: Path,
      input: QueryInput<Path>,
      options?: Parameters<typeof client.query>[2],
    ): ReturnType<typeof client.query<Path>> => {
      if (!session.canDo(readRoles[path])) {
        const personalRead = personalReads[path];
        return personalRead ? personalRead(input) : [null, null];
      }
      return client.query(path, input, options);
    },
    [session],
  );
}

export type RelatedQuery = ReturnType<typeof useRelatedQuery>;
