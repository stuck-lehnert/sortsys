import { SectionRoutes } from "~/components/SectionRoutes";
import { useSessionInfo } from "~/hooks/useSessionInfo";
import { uiText } from "~/lib/i18n";

export default function ToolsShell() {
  const session = useSessionInfo();
  const canViewTrackings = session.canDo("view:toolTrackings");
  return (
    <SectionRoutes
      scope="tools.content"
      tabs={[
        { path: "/tools", label: uiText("Werkzeuge") },
        {
          path: "/tools/trackings",
          label: uiText("Buchungshistorie"),
          hideIf: !canViewTrackings,
        },
        {
          path: "/tools/transferRequests",
          label: uiText("Umbuchungsanfragen"),
          hideIf: !canViewTrackings,
        },
      ]}
    />
  );
}
