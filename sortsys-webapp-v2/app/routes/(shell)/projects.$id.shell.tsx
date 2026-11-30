import { uiText } from "~/lib/i18n";
import { Loading } from "@sortsys/react-components";
import { Outlet, useLocation, useNavigate, useParams } from "react-router";
import { from } from "rxjs";
import { MyCallout } from "~/components/MyCallout";
import { MyDropdown } from "~/components/MyDropdown";
import { ScopedErrorBoundary } from "~/components/ScopedErrorBoundary";
import { TabbedOutlet } from "~/components/TabbedOutlet";
import { MyHeader } from "~/components/MyHeader";
import { showRemarkFormModal } from "~/components/Remarks";
import { useClientStream } from "~/hooks/useClientStream";
import { useMyModals } from "~/hooks/useMyModals";
import { useSessionInfo } from "~/hooks/useSessionInfo";
import { useShortcut } from "~/hooks/useShortcut";
import { useTitle } from "~/hooks/useTitle";
import { client } from "~/lib/client";
import { projectModuleArea } from "~/lib/data/projectScope";
import { formatAddress, formatDate } from "~/lib/format";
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

  return id ? (
    <ProjectDetail key={id} id={id} />
  ) : (
    <NotFound reason="resourceNotFound" />
  );
}

function ProjectLoading() {
  return (
    <div className="flex min-h-40 items-center justify-center">
      <Loading
        active
        description={uiText("Projekt wird geladen …", "Loading project…")}
      />
    </div>
  );
}

function ProjectDetail({ id }: { id: string }) {
  const sessionInfo = useSessionInfo();
  const modals = useMyModals();
  const supportsProjectFiles = sessionInfo.supportsProjectFiles();

  const path = useLocation().pathname;
  const navigate = useNavigate();
  const isOverviewTab = path === `/projects/${id}`;
  const filesPath = `/projects/${id}/files`;
  const isFilesTab = path === filesPath || path.startsWith(`${filesPath}/`);
  const isCostsTab = path.startsWith(`/projects/${id}/costs`);
  const isRegieReportsTab = path.startsWith(`/projects/${id}/regieReports`);
  const isDailyReportsTab = path.startsWith(`/projects/${id}/dailyReports`);
  const canReadProject = sessionInfo.canAccess(
    `project:${id}`,
    "master-data",
    "read",
  );
  const canReadFiles =
    supportsProjectFiles &&
    sessionInfo.canAccess(`project:${id}`, "attachment", "read");
  const regieReportsArea = canReadProject
    ? projectModuleArea(id, "regie-reports", "master-data")
    : null;
  const canReadRegieReports =
    regieReportsArea !== null &&
    sessionInfo.canAccess(regieReportsArea.scope, regieReportsArea.facet, "read");
  const deliveryNotesArea =
    canReadProject && isCostsTab
      ? projectModuleArea(id, "delivery-notes", "master-data")
      : null;
  const canReadDeliveryNotes =
    deliveryNotesArea !== null &&
    sessionInfo.canAccess(
      deliveryNotesArea.scope,
      deliveryNotesArea.facet,
      "read",
    );

  const [project, err] = useClientStream(
    () =>
      canReadProject
        ? client.streamQuery("projects.get", { id })
        : from([[null, null] as [null, null]]),
    [id, canReadProject],
  );
  const readCosts = isCostsTab && canReadProject && !err && project?.id === id;
  const [costs, costsError] = useClientStream(
    () =>
      readCosts
        ? client.streamQuery("projects.costs.get", { projectId: id })
        : from([[null, null] as [null, null]]),
    [id, readCosts],
  );

  // The export is also available when the full cost calculation is not.
  const readExportNotes = readCosts && canReadDeliveryNotes && costsError !== null;
  const [exportNotes] = useClientStream(
    () =>
      readExportNotes
        ? client.streamQuery("deliveryNotes.list", { projectId: id })
        : from([[null, null] as [null, null]]),
    [id, readExportNotes],
  );
  const [regieReports, regieReportsError] = useClientStream(
    () =>
      canReadRegieReports && isRegieReportsTab
        ? client.streamQuery("regieReports.list", { projectId: id })
        : from([[null, null] as [null, null]]),
    [id, canReadRegieReports, isRegieReportsTab],
  );

  useTitle(
    () =>
      canReadProject && project?.title ? project.title : visitLabel({ path }),
    [canReadProject, project?.title, path],
  );

  useShortcut("Control+e", (e) => {
    if (
      !project ||
      !sessionInfo.canAccess(`project:${id}`, "master-data", "update")
    )
      return;
    e.preventDefault();
    showModifyProjectModal(modals, project);
  });

  if (sessionInfo.contentAccessState() === "loading") return <ProjectLoading />;
  if (!canReadProject && isFilesTab && canReadFiles) {
    return (
      <>
        <MyHeader title={uiText("Projektanhänge", "Project attachments")} />
        <ScopedErrorBoundary scope="project.content" resetKey={path}>
          <Outlet context={{ project: { id, title: "" } }} />
        </ScopedErrorBoundary>
      </>
    );
  }
  if (
    !canReadProject ||
    err ||
    (isFilesTab && !canReadFiles) ||
    (isRegieReportsTab && !canReadRegieReports)
  ) {
    return <NotFound reason="resourceNotFound" />;
  }
  if (!project) return <ProjectLoading />;

  const tabs = [
    {
      path: `/projects/${id}`,
      label: uiText("Übersicht"),
      hideIf: !sessionInfo.canAccess(`project:${id}`, "master-data", "read"),
    },
    {
      path: `/projects/${id}/contract`,
      label: uiText("Auftrag & Leistungen", "Contract & work"),
      hideIf: !sessionInfo.canDo("view:projects"),
    },
    {
      path: filesPath,
      label: uiText("Anhänge"),
      hideIf: !canReadFiles,
      matchChildren: true,
    },
    {
      path: `/projects/${id}/costs`,
      label: uiText("Kosten"),
      hideIf:
        !sessionInfo.canDo("view:deliveryNotes") ||
        !sessionInfo.canDo("view:dailyProjectReports"),
    },
    {
      path: `/projects/${id}/regieReports`,
      label: uiText("Regieberichte"),
      hideIf: !canReadRegieReports,
    },
    {
      path: `/projects/${id}/dailyReports`,
      label: uiText("Bautagesberichte"),
      hideIf: !sessionInfo.canDo("view:dailyProjectReports"),
    },
  ];

  const archivedAt =
    (project as any).archivedAt ?? (project as any).archivedSince ?? null;
  const hasRegieReports = (regieReports?.length ?? 0) > 0;
  const exportableNotes = costsError ? exportNotes : costs?.deliveryNotes;
  const hasDeliveryNotes = (exportableNotes?.length ?? 0) > 0;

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
                  !!project.finishedAt ||
                  !sessionInfo.canAccess(
                    `project:${id}`,
                    "master-data",
                    "update",
                  ),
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
                  !project.finishedAt ||
                  !sessionInfo.canAccess(
                    `project:${id}`,
                    "master-data",
                    "update",
                  ),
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
                hideIf: !sessionInfo.canAccess(
                  `project:${id}`,
                  "master-data",
                  "update",
                ),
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
                hideIf:
                  !isOverviewTab ||
                  !sessionInfo.canAccess(
                    `project:${id}`,
                    "master-data",
                    "create",
                  ),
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
                hideIf:
                  !isCostsTab ||
                  !sessionInfo.canAccess(
                    `project:${id}`,
                    "master-data",
                    "update",
                  ),
                onClick: () =>
                  navigate(`/projects/${id}/contract?new=variation`),
              },
              {
                label: uiText("Rechnungssumme"),
                renderIcon: Icons.DeliveryNote,
                hideIf:
                  !isCostsTab ||
                  !sessionInfo.canAccess(`project:${id}`, "billing", "create"),
                onClick: () => showCreateProjectInvoiceModal(modals, project),
              },
              {
                label: uiText("Lieferscheine Excel (Zeitraum)"),
                renderIcon: Icons.Excel,
                hideIf: !canReadDeliveryNotes || !hasDeliveryNotes,
                onClick: () =>
                  showExportProjectDeliveryNotesTimespanModal(modals, project),
              },
              {
                label: uiText("Regieberichte PDF"),
                renderIcon: Icons.Download,
                hideIf:
                  !isRegieReportsTab || !canReadRegieReports || !hasRegieReports,
                onClick: () =>
                  showExportProjectRegieReportsModal(modals, project, "pdf"),
              },
              {
                label: uiText("Regieberichte Excel"),
                renderIcon: Icons.Excel,
                hideIf:
                  !isRegieReportsTab || !canReadRegieReports || !hasRegieReports,
                onClick: () =>
                  showExportProjectRegieReportsModal(modals, project, "excel"),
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
                hideIf: !sessionInfo.canAccess(
                  `project:${id}`,
                  "master-data",
                  "delete",
                ),
                onClick: () => showDeleteProjectModal(modals, project, () => {
                  const current = window.location.pathname;
                  const projectPath = `/projects/${project.id}`;
                  if (current === projectPath || current.startsWith(`${projectPath}/`))
                    void navigate("/projects", { replace: true });
                }),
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

      <TabbedOutlet scope="project.content" tabs={tabs}>
        <Outlet context={{ project, costs, costsError, regieReports, regieReportsError }} />
      </TabbedOutlet>
    </>
  );
}
