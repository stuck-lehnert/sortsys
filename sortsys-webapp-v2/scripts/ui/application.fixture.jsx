import React, { useEffect, useState } from "react";
import { Button, Content } from "@sortsys/react-components";
import { NotificationProvider } from "@sortsys/react-components/notifications";
import { Outlet, Route, Routes, useLocation } from "react-router";
import { SessionInfoProvider } from "../../app/hooks/useSessionInfo";
import { MyModalsProvider, useMyModals } from "../../app/hooks/useMyModals";
import { CommercialLinkHandler } from "../../app/modals/commercial";
import { client } from "../../app/lib/client";
import { adminClient } from "../../app/lib/adminClient";
import { installPresentationClient } from "./presentation-client.fixture.mjs";
import GlobalAdminErrorsPage from "../../app/routes/(admin)/__admin.errors";
import GlobalAdminDatabasesPage from "../../app/routes/(admin)/__admin.databases";
import GlobalAdminLlmPage from "../../app/routes/(admin)/__admin.llm";
import GlobalAdminTenantsPage from "../../app/routes/(admin)/__admin.tenants";
import ClientScriptsPage from "../../app/routes/(shell)/scripts";
import ContactPage from "../../app/routes/(shell)/contacts.$id";
import CustomerPage from "../../app/routes/(shell)/customers.$id";
import ProductDetailPage from "../../app/routes/(shell)/products.$id";
import DeliveryNoteDetailPage from "../../app/routes/(shell)/products.deliveryNotes.$id";
import InventoryOverviewPage from "../../app/routes/(shell)/inventories";
import ToolDetailPage from "../../app/routes/(shell)/tools.$id";
import ToolTransferRequestsPage from "../../app/routes/(shell)/tools.transferRequests";
import {
  showCreateUserModal,
  showModifyUserModal,
  showChangeOwnPasswordModal,
  showSetUserSupervisorModal,
} from "../../app/modals/users";
import {
  showCreateDailyProjectReportModal,
  showModifyDailyProjectReportModal,
} from "../../app/modals/dailyProjectReport";
import { showCreateRegieReportModal, showModifyRegieReportModal } from "../../app/modals/regieReports";
import { showCreateProductModal, showModifyProductModal } from "../../app/modals/products";
import { showModifyProjectModal } from "../../app/modals/projects";
import { showCreateDeliveryNoteModal, showModifyDeliveryNoteModal } from "../../app/modals/deliveryNotes";
import { showCommandPaletteModal } from "../../app/modals/commandPalette";
import { showPriceImportModal } from "../../app/modals/priceImports";
import { showCreateAbsenceModal } from "../../app/modals/absences";
import { showTrackToolsModal } from "../../app/modals/tools";

const bookedTool = {
  id: "j",
  customId: 11,
  brand: "Hilti",
  category: "Bohrhammer",
  label: "TE 60 ATC AVR",
  status: null,
  available: false,
  activeTrackingId: "l",
};
import DashboardPage from "../../app/routes/(shell)/dashboard";
import ImportPage from "../../app/routes/(shell)/products.deliveryNotes.import";
import DocumentsPage from "../../app/routes/(shell)/documents";
import LlmPage from "../../app/routes/(shell)/llm";
import LlmChatsPage from "../../app/routes/(shell)/llm.chats";
import SettingsShell from "../../app/routes/(shell)/settings.shell";
import OrganizationSettingsPage from "../../app/routes/(shell)/settings.organization";
import AdminPage from "../../app/routes/(shell)/admin";
import DeploymentsPage from "../../app/routes/(shell)/deployments";
import DailyReportPage from "../../app/routes/(shell)/projects.dailyReports.$day";
import ProjectFilesPage from "../../app/routes/(shell)/projects.$id.files";
import ProjectDetailPage from "../../app/routes/(shell)/projects.$id.index";
import ProjectRegieReportsPage from "../../app/routes/(shell)/projects.$id.regieReports";
import ProjectDetailShell from "../../app/routes/(shell)/projects.$id.shell";
import ProjectsPage from "../../app/routes/(shell)/projects.index";
import RegieReportDetailPage from "../../app/routes/(shell)/regieReports.$id";

import OffersPage from "../../app/routes/(shell)/offers.index";
import NewOfferPage from "../../app/routes/(shell)/offers.new";
import GaebPage from "../../app/routes/(shell)/gaeb.$caseId";
import ContractPage from "../../app/routes/(shell)/projects.$id.contract";

const priceImport = {
  supplier: "Fixture Vendor",
  effectiveDate: "2026-10-27",
  warnings: [],
  rows: Array.from({ length: 23 }, (_, index) => ({
    productId: null,
    customId: null,
    productName: `Fixture material ${index + 1}`,
    sourceText: `Material ${index + 1} · 1 kg`,
    sourceUnit: "kg",
    baseUnit: "kg",
    otherUnits: {},
    brand: null,
    description: null,
    pricePerBaseUnit: index + 1,
    comment: null,
  })),
};

if (
  new URLSearchParams(window.location.search).get("screen") === "application" ||
  /^\/(?:admin|settings|projects|gaeb)(?:\/|$)/.test(location.pathname)
) {
  // Only synthetic, intercepted HTTP requests use this opaque fixture session.
  client.setToken("sortsys-ui-synthetic-session");
  adminClient.setToken("sortsys-ui-synthetic-admin-session");
}

function FormEntrypoints() {
  const modals = useMyModals();
  const user = {
    id: "d",
    username: "fixture.user",
    firstName: "Fixture",
    lastName: "User",
  };

  return (
    <section
      className="flex flex-wrap gap-3"
      aria-label="Business form entrypoints"
    >
      <Button
        onClick={() =>
          showCreateAbsenceModal(modals, {
            users: [user],
            currentUser: user,
            canManage: true,
            initialDay: new Date(2026, 9, 30),
          })
        }
      >
        Add absence
      </Button>
      <Button
        onClick={() =>
          showTrackToolsModal(modals, {
            tools: [bookedTool],
            responsibleUser: user,
          })
        }
      >
        Book tools
      </Button>
      <Button onClick={() => showChangeOwnPasswordModal(modals, user)}>
        Set password
      </Button>
      <Button onClick={() => showCreateUserModal(modals)}>Create user</Button>
      <Button onClick={() => showModifyUserModal(modals, user)}>
        Edit user
      </Button>
      <Button onClick={() => showSetUserSupervisorModal(modals, user)}>
        Set supervisor
      </Button>
      <Button onClick={() => showCreateDailyProjectReportModal(modals)}>
        Create daily report
      </Button>
      <Button
        onClick={() => showModifyDailyProjectReportModal(modals, {
          projectId: "c",
          day: new Date(2024, 5, 17),
          revision: "3",
          costRevision: "2",
          summary: "Montage",
          weather: { summary: null, temperatureC: 0, precipitationMm: 0, windKph: 4 },
          workHours: [],
        })}
      >
        Edit daily report
      </Button>
      <Button onClick={() => showCreateRegieReportModal(modals)}>
        Create regie report
      </Button>
      <Button
        onClick={() => showModifyRegieReportModal(modals, {
          id: "r",
          projectId: "c",
          revision: "3",
          hoursRevision: "2",
          workHoursAvailable: true,
          day: new Date(2024, 5, 17),
          summary: "Montage",
          products: [],
          specialRecords: [],
          workHours: [
            { id: "h", userId: "8", day: new Date(2024, 5, 19), hours: 4 },
          ],
        })}
      >
        Edit regie report
      </Button>
      <Button
        onClick={() => showModifyProjectModal(modals, {
          id: "c",
          title: "Baustelle Nord",
          address: {
            streetAddress: "Teststraße 14",
            city: "Berlin",
            zip: "10115",
            country: "DE",
          },
          customerId: "f",
          responsibleProjectLeaderUserId: user.id,
          orderReceivedAt: null,
        })}
      >
        Edit project
      </Button>
      <Button onClick={() => showCreateProductModal(modals)}>
        Create product
      </Button>
      <Button onClick={() => showModifyProductModal(modals, {
        id: "7",
        customId: 123,
        name: "Schraube",
        brand: "Fixture",
        description: "Verzinkt",
        regieReportName: "Befestigungsmaterial",
        baseUnit: "Stk",
        otherUnits: { Packung: 20, Karton: 120 },
      })}>
        Edit product
      </Button>
      <Button onClick={() => showCreateDeliveryNoteModal(modals)}>
        Create delivery note
      </Button>
      <Button onClick={() => showModifyDeliveryNoteModal(modals, {
        id: "e",
        autoId: 12,
        projectId: "c",
        revision: "3",
        comment: "Lieferung vor Ort",
        records: new URLSearchParams(location.search).has("deliveryLineItems")
          ? [
              { id: "a", noteId: "e", productId: "p", quantity: 20, unit: "Packung", comment: null },
              { id: "b", noteId: "e", productId: "q", quantity: 5, unit: "Stk", comment: null },
              { id: "c", noteId: "e", productId: "p", quantity: 10, unit: "Packung", comment: null },
            ]
          : [],
        specialRecords: [],
      })}>
        Edit delivery note
      </Button>
      <Button onClick={() => showCommandPaletteModal(modals)}>
        Global search
      </Button>
      <Button
        onClick={() => showPriceImportModal(modals, priceImport, "priceList")}
      >
        Import price list
      </Button>
    </section>
  );
}

function ProjectFixture() {
  const { search } = useLocation();
  const modals = useMyModals();
  const params = new URLSearchParams(search);
  const project = {
    id: "c",
    title: "Fixture project",
    customerId: params.get("customerId"),
  };

  if (params.has("editAssignments")) {
    const assignmentFixture = {
      ...project,
      responsibleProjectLeaderUserId: "d",
    };
    return (
      <Button onClick={() => showModifyProjectModal(modals, assignmentFixture)}>
        Edit project assignments
      </Button>
    );
  }

  return (
    <>
      <h1 className="mb-3 text-xl font-semibold">{project.title}</h1>
      <Outlet context={{ project }} />
    </>
  );
}

function ApplicationFrame({ children }) {
  const { pathname } = useLocation();

  if (pathname === "/deployments") {
    return (
      <Content className="main-container main-container--deployments">
        {children}
      </Content>
    );
  }

  return (
    <main data-fixture-path={pathname} className="p-3 sm:p-5">
      {children}
    </main>
  );
}

export function ApplicationFixture() {
  const [access, setAccess] = useState(null);
  useEffect(() => {
    let active = true;
    void installPresentationClient().then((value) => {
      if (active) setAccess(value);
    });
    return () => {
      active = false;
    };
  }, []);
  if (!access) return null;
  return (
    <SessionInfoProvider access={access}>
      <NotificationProvider
        closeLabel="Close notification"
        regionLabel="Notifications"
      >
        <MyModalsProvider>
          <CommercialLinkHandler />
          <ApplicationFrame>
            <Routes>
              <Route path="/contacts/:id" element={<ContactPage />} />
              <Route path="/customers/:id" element={<CustomerPage />} />
              <Route path="/products/:id" element={<ProductDetailPage />} />
              <Route path="/products/deliveryNotes/:id" element={<DeliveryNoteDetailPage />} />
              <Route path="/inventories" element={<InventoryOverviewPage />} />
              <Route path="/tools/:id" element={<ToolDetailPage />} />
              <Route path="/tools/transferRequests" element={<ToolTransferRequestsPage />} />
              <Route path="/fixtures/forms" element={<FormEntrypoints />} />
              <Route path="/dashboard" element={<DashboardPage />} />
              <Route path="/deployments" element={<DeploymentsPage />} />
              <Route path="/projects" element={<ProjectsPage />} />
              <Route path="/projects/:id" element={<ProjectFixture />}>
                <Route index element={<ProjectDetailPage />} />
                <Route path="dailyReports/:day" element={<DailyReportPage />} />
                <Route path="files/:fileId?" element={<ProjectFilesPage />} />
                <Route path="contract" element={<ContractPage />} />
              </Route>
              <Route path="/projects/:id/regieReports" element={<ProjectDetailShell />}>
                <Route index element={<ProjectRegieReportsPage />} />
              </Route>
              <Route path="/regieReports/:id" element={<RegieReportDetailPage />} />
              <Route path="/projects/:id/costs" element={<ProjectDetailShell />} />
              <Route path="/offers" element={<OffersPage />} />
              <Route path="/offers/new" element={<NewOfferPage />} />
              <Route path="/gaeb/:caseId" element={<GaebPage />} />
              <Route path="/documents" element={<DocumentsPage />} />
              <Route path="/import" element={<ImportPage />} />
              <Route path="/llm" element={<LlmPage />} />
              <Route path="/llm/chats" element={<LlmChatsPage />} />
              <Route path="/llm/:chatId" element={<LlmPage />} />
              <Route path="/settings" element={<SettingsShell />}>
                <Route path="passkeys" element={<p>Passkey settings</p>} />
                <Route path="language" element={<p>Language settings</p>} />
                <Route
                  path="organization"
                  element={<OrganizationSettingsPage />}
                />
              </Route>
              <Route path="/admin" element={<AdminPage />} />
              <Route
                path="/__admin/errors"
                element={<GlobalAdminErrorsPage />}
              />
              <Route
                path="/__admin/databases"
                element={<GlobalAdminDatabasesPage />}
              />
              <Route
                path="/__admin/tenants"
                element={<GlobalAdminTenantsPage />}
              />
              <Route path="/__admin/llm" element={<GlobalAdminLlmPage />} />
              <Route path="/scripts" element={<ClientScriptsPage />} />
            </Routes>
          </ApplicationFrame>
        </MyModalsProvider>
      </NotificationProvider>
    </SessionInfoProvider>
  );
}
