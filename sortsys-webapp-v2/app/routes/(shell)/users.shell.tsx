import { SectionRoutes } from "~/components/SectionRoutes";
import { uiText } from "~/lib/i18n";

export default function UsersShell() {
  return (
    <SectionRoutes
      scope="users.content"
      tabs={[
        { path: "/users", label: uiText("Benutzer") },
        { path: "/users/supervisors", label: uiText("Vorgesetzte") },
      ]}
    />
  );
}
