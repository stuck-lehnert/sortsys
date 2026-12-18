import { SectionRoutes } from "~/components/SectionRoutes";
import { useSessionInfo } from "~/hooks/useSessionInfo";
import { uiText } from "~/lib/i18n";
import { projectCostRoles } from "~/lib/sectionNavigation";

export default function ProjectsShell() {
  const session = useSessionInfo();
  return (
    <SectionRoutes
      scope="projects.content"
      tabs={[
        { path: "/projects", label: uiText("Projekte") },
        {
          path: "/projects/costs",
          label: uiText("Kostenübersicht"),
          hideIf: !projectCostRoles.every((role) => session.canDo(role)),
        },
      ]}
    />
  );
}
