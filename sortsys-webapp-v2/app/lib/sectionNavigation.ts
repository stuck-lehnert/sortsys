import type { useSessionInfo } from "~/hooks/useSessionInfo";
import { uiText } from "~/lib/i18n";
import type { Role } from "~/type-helpers";

export const projectCostRoles: Role[] = [
  "view:projects",
  "view:deliveryNotes",
  "view:dailyProjectReports",
];

export function productTabs(session: ReturnType<typeof useSessionInfo>) {
  const tabs = [
    { path: "/products", label: uiText("Produkte"), role: "view:products" },
    {
      path: "/products/deliveryNotes",
      label: uiText("Lieferscheine"),
      role: "view:deliveryNotes",
    },
    {
      path: "/products/vendors",
      label: uiText("Händler"),
      role: "view:productVendors",
    },
  ] as const;
  return tabs.filter((tab) => session.canDo(tab.role));
}
