import { useRelatedQuery } from "~/hooks/useRelatedQuery";
import { uiText } from "~/lib/i18n";
import { useLocation, useNavigate, useParams } from "react-router";
import { MyCallout } from "~/components/MyCallout";
import { MyDropdown } from "~/components/MyDropdown";
import { SectionRoutes } from "~/components/SectionRoutes";
import { MyHeader } from "~/components/MyHeader";
import { showRemarkFormModal } from "~/components/Remarks";
import { useClientStream, useOptionalClientStream } from "~/hooks/useClientStream";
import { useMyModals } from "~/hooks/useMyModals";
import { useSessionInfo } from "~/hooks/useSessionInfo";
import { useShortcut } from "~/hooks/useShortcut";
import { useTitle } from "~/hooks/useTitle";
import { client } from "~/lib/client";
import { formatAddress, formatDate } from "~/lib/format";
import { projectCostRoles } from "~/lib/sectionNavigation";
import { visitLabel } from "~/lib/visitLabels";
import { Icons } from "~/lib/icons";
import { showExportWeeklyDailyProjectReportsModal } from "~/modals/dailyProjectReport";
import {
  showExportProjectDeliveryNotesTimespanModal,
  showExportProjectRegieReportsModal,
} from "~/modals/projectExports";
import {
  showCreateProjectInterruptionModal,
  showCreateProjectInvoiceModal,
  showCreateProjectOfferModal,
  showDeleteProjectModal,
  showModifyProjectModal,
} from "~/modals/projects";
import { NotFound } from "./_404";

export default function ProjectDetailShell() {
  const { id } = useParams();

  const sessionInfo = useSessionInfo();
  const queryRelated = useRelatedQuery();
  const modals = useMyModals();
  const supportsProjectFiles = sessionInfo.supportsProjectFiles();

  const path = useLocation().pathname.replace(/\/+$/, "");
  const canViewCosts = projectCostRoles.every((role) => sessionInfo.canDo(role));
  const canViewRegieReports = sessionInfo.canDo("view:regieReports");
  const isCostsTab = path === `/projects/${id}/costs`;
  const isRegieReportsTab = path === `/projects/${id}/regieReports`;
  const navigate = useNavigate();

  const [project, err] = useClientStream(
    () => client.streamQuery("projects.get", { id: id! }),
    [id],
  );
  const [deliveryNotes] = useOptionalClientStream(
    canViewCosts && isCostsTab,
    () => client.streamQuery("deliveryNotes.list", { projectId: id! }),
    [id],
  );
  const [regieReports] = useOptionalClientStream(
    canViewRegieReports && isRegieReportsTab,
    () => client.streamQuery("regieReports.list", { projectId: id! }),
    [id],
  );

  useTitle(
    () => project?.title || visitLabel({ path }),
    [project?.title, path],
  );

  useShortcut("Control+e", (e) => {
    if (!project || !sessionInfo.canDo("manage:projects")) return;
    e.preventDefault();
    showModifyProjectModal(modals, project);
  });

  if (err) return <NotFound reason="resourceNotFound" />;
  if (!project) return;

  const tabs = [
    {
      path: `/projects/${id}`,
      label: uiText("Übersicht"),
    },
    {
      path: `/projects/${id}/contract`,
      label: uiText("Auftrag & Leistungen", "Contract & work"),
      hideIf: !sessionInfo.canDo("view:projects"),
    },
    {
      path: `/projects/${id}/files`,
      label: uiText("Anhänge"),
      includeChildren: true,
      hideIf: !supportsProjectFiles,
    },
    {
      path: `/projects/${id}/costs`,
      label: uiText("Kosten"),
      hideIf: !canViewCosts,
    },
    {
      path: `/projects/${id}/regieReports`,
      label: uiText("Regieberichte"),
      hideIf: !canViewRegieReports,
    },
    {
      path: `/projects/${id}/dailyReports`,
      label: uiText("Bautagesberichte"),
      hideIf: !sessionInfo.canDo("view:dailyProjectReports"),
    },
  ];

  const archivedAt =
    (project as any).archivedAt ?? (project as any).archivedSince ?? null;
  const isOverviewTab = path === `/projects/${id}`;
  const isDailyReportsTab = path.startsWith(`/projects/${id}/dailyReports`);
  const hasDeliveryNotes = (deliveryNotes?.length ?? 0) > 0;
  const hasRegieReports = (regieReports?.length ?? 0) > 0;

  return (
    <>
      <MyHeader
        title={project.title}
        subtitle={!!project.address && formatAddress(project.address)}
        actions={
          <MyDropdown
            icon={Icons.DropdownMenu}
            items={[
              {
                label: uiText("Abschließen"),
                renderIcon: Icons.Finish,
                hideIf:
                  !!project.finishedAt || !sessionInfo.canDo("manage:projects"),
                onClick: async () => {
                  const [, actionErr] = await client.mutate("projects.finish", {
                    id: project.id,
                  });
                  if (actionErr) throw actionErr;
                },
              },
              {
                label: uiText("Fortsetzen"),
                renderIcon: Icons.Resume,
                hideIf:
                  !project.finishedAt || !sessionInfo.canDo("manage:projects"),
                onClick: async () => {
                  const [, actionErr] = await client.mutate("projects.resume", {
                    id: project.id,
                  });
                  if (actionErr) throw actionErr;
                },
              },
              {
                label: uiText("Bearbeiten"),
                renderIcon: Icons.Edit,
                hideIf: !sessionInfo.canDo("manage:projects"),
                onClick: () => showModifyProjectModal(modals, project),
              },
              {
                label: uiText("Unterbrechung eintragen"),
                renderIcon: Icons.Disable,
                hideIf: !sessionInfo.canDo("manage:projectDeployments"),
                onClick: () =>
                  showCreateProjectInterruptionModal(modals, project),
              },
              {
                label: uiText("Vermerk erstellen"),
                renderIcon: Icons.Plus,
                hideIf: !isOverviewTab || !sessionInfo.canDo("manage:projects"),
                onClick: () =>
                  showRemarkFormModal({
                    modals,
                    resourceType: "project",
                    resourceId: project.id,
                  }),
              },
              {
                label: uiText("Nachtragsangebot", "Variation offer"),
                renderIcon: Icons.PriceRecord,
                hideIf: !isCostsTab || !sessionInfo.canDo("manage:projects"),
                onClick: () =>
                  navigate(`/projects/${id}/contract?new=variation`),
              },
              {
                label: uiText("Rechnungssumme"),
                renderIcon: Icons.DeliveryNote,
                hideIf: !isCostsTab || !sessionInfo.canDo("manage:projects"),
                onClick: () => showCreateProjectInvoiceModal(modals, project),
              },
              {
                label: uiText("Lieferscheine Excel (Zeitraum)"),
                renderIcon: Icons.Excel,
                hideIf:
                  !isCostsTab ||
                  !sessionInfo.canDo("view:deliveryNotes") ||
                  !hasDeliveryNotes,
                onClick: () =>
                  showExportProjectDeliveryNotesTimespanModal(modals, project, queryRelated),
              },
              {
                label: uiText("Regieberichte PDF"),
                renderIcon: Icons.Download,
                hideIf:
                  !isRegieReportsTab ||
                  !sessionInfo.canDo("view:regieReports") ||
                  !hasRegieReports,
                onClick: () =>
                  showExportProjectRegieReportsModal(modals, project, queryRelated, "pdf"),
              },
              {
                label: uiText("Regieberichte Excel"),
                renderIcon: Icons.Excel,
                hideIf:
                  !isRegieReportsTab ||
                  !sessionInfo.canDo("view:regieReports") ||
                  !hasRegieReports,
                onClick: () =>
                  showExportProjectRegieReportsModal(modals, project, queryRelated, "excel"),
              },
              {
                label: uiText("Bauwochenberichte PDF (alle)"),
                renderIcon: Icons.Download,
                hideIf:
                  !isDailyReportsTab ||
                  !sessionInfo.canDo("view:dailyProjectReports"),
                onClick: () =>
                  showExportWeeklyDailyProjectReportsModal(
                    modals,
                    project,
                    "pdf",
                  ),
              },
              {
                label: uiText("Bauwochenberichte Excel (alle)"),
                renderIcon: Icons.Excel,
                hideIf:
                  !isDailyReportsTab ||
                  !sessionInfo.canDo("view:dailyProjectReports"),
                onClick: () =>
                  showExportWeeklyDailyProjectReportsModal(
                    modals,
                    project,
                    "excel",
                  ),
              },
              {
                label: uiText("Löschen"),
                renderIcon: Icons.Delete,
                hideIf: !sessionInfo.canDo("delete:projects"),
                onClick: () => showDeleteProjectModal(modals, project),
              },
            ]}
          />
        }
      />

      {!!project.finishedAt && (
        <MyCallout icon={Icons.Finish} color="grey">
          {uiText(
            `Projekt ist seit ${formatDate(project.finishedAt)} abgeschlossen.`,
            `Project has been completed since ${formatDate(project.finishedAt)}.`,
          )}
        </MyCallout>
      )}

      {!!archivedAt && (
        <MyCallout icon={Icons.Archive} color="grey">
          {uiText(
            `Projekt ist seit ${formatDate(archivedAt)} archiviert.`,
            `Project has been archived since ${formatDate(archivedAt)}.`,
          )}
        </MyCallout>
      )}

      <SectionRoutes scope="project.content" tabs={tabs} context={{ project }} />
    </>
  );
}
