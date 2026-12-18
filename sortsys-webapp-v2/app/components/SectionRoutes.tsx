import { Tabs as HeroTabs } from "@heroui/react";
import { Tab, TabList, Tabs } from "@sortsys/react-components";
import { Outlet, useLocation, useNavigate } from "react-router";
import { ScopedErrorBoundary } from "~/components/ScopedErrorBoundary";
import { uiText } from "~/lib/i18n";

type SectionTab = {
  path: string;
  label: string;
  hideIf?: boolean;
  includeChildren?: boolean;
};

export function SectionRoutes({
  tabs,
  scope,
  context,
}: {
  tabs: SectionTab[];
  scope: string;
  context?: unknown;
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const path = pathname.replace(/\/+$/, "");
  const visible = tabs.filter((tab) => !tab.hideIf);
  const content = (
    <ScopedErrorBoundary scope={scope} resetKey={pathname}>
      <Outlet context={context} />
    </ScopedErrorBoundary>
  );
  if (visible.length < 2) return content;

  const selected = visible.find(
    (tab) =>
      tab.path === path ||
      (tab.includeChildren && path.startsWith(`${tab.path}/`)),
  );

  return (
    <Tabs
      selectedKey={selected?.path ?? null}
      onSelectionChange={(key: string) => {
        if (key !== selected?.path) navigate(key);
      }}
    >
      <TabList aria-label={uiText("Bereichsnavigation", "Section navigation")}>
        {visible.map((tab) => (
          <Tab key={tab.path} id={tab.path}>
            {tab.label}
          </Tab>
        ))}
      </TabList>
      {selected ? (
        <HeroTabs.Panel
          key={selected.path}
          id={selected.path}
          className="m-0 flex min-w-0 flex-col gap-2 p-0"
        >
          {content}
        </HeroTabs.Panel>
      ) : content}
    </Tabs>
  );
}
