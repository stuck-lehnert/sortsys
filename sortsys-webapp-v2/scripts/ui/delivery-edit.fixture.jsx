import React from "react";
import { Observable, of } from "rxjs";
import { Link, MemoryRouter, Route, Routes } from "react-router";
import { MyModalsProvider, useMyModals } from "../../app/hooks/useMyModals";
import { SessionInfoProvider } from "../../app/hooks/useSessionInfo";
import { client, contentAccess } from "../../app/lib/client";
import { deliveryCollection } from "../../app/lib/data/deliveryNoteData";
import { createContentAccess } from "../../app/lib/data/menuAccess";
import { protectedTenant } from "../../app/lib/data/testing/protectedTenant.mjs";
import { I18nProvider } from "../../app/lib/i18n";
import { showModifyDeliveryNoteModal } from "../../app/modals/deliveryNotes";
import DeliveryNoteDetailPage from "../../app/routes/(shell)/products.deliveryNotes.$id";

export async function showDeliveryEdit(root) {
  const options = new URLSearchParams(location.search);
  const unavailableProduct = options.has("unavailableProduct");
  const scopedDetails = options.has("scopedDetails");
  const note = {
    id: "1", autoId: 1, projectId: "2", comment: "Vorhandener Lieferschein",
    revision: "1", priceRevision: null,
    records: [{ id: "3", productId: "4", quantity: 24, unit: "Paket" }],
    specialRecords: [],
  };
  const product = {
    id: "4", customId: 4, name: "Befestigung", baseUnit: "Stück",
    otherUnits: { Paket: 12 }, categories: [],
  };

  const writableProject = deliveryCollection(note.projectId);
  const readOnlyProject = deliveryCollection("5");
  const tenant = await protectedTenant(
    scopedDetails ? [writableProject, readOnlyProject] : [writableProject],
    (area) => {
      if (area.scope === readOnlyProject.scope) return ["read"];
      if (scopedDetails) return ["read", "update", "delete"];
      return ["read", "update"];
    },
  );
  const [session] = await tenant.client.query("auth.sessionInfo");
  const sessionClient = {
    loggedIn: () => true,
    streamQuery: () => new Observable((subscriber) => subscriber.next([session, null])),
  };
  const signal = new AbortController().signal;
  const access = createContentAccess(tenant.client, () => signal);
  contentAccess.read = access.read;

  const saves = [];
  window.cryptoFixture.deliverySaves = () => saves;
  client.mutate = async (path, input) => {
    if (path !== "deliveryNotes.update") throw new Error(`Unexpected write: ${path}`);
    saves.push(structuredClone(input));
    return [{ id: note.id }, null];
  };
  client.query = async (path) => {
    if (scopedDetails && path === "projects.get") return [null, { code: "FORBIDDEN" }];
    if (path !== "products.get") throw new Error(`Unexpected read: ${path}`);
    return new Promise((resolve) => {
      window.cryptoFixture.releaseDeliveryProduct = () => resolve([
        unavailableProduct ? null : product,
        unavailableProduct ? { code: "FORBIDDEN" } : null,
      ]);
    });
  };

  if (scopedDetails) {
    const editable = {
      ...note,
      records: [],
      createdAt: "2026-09-01T09:00:00Z",
      effectiveTimestamp: "2026-09-01T09:00:00Z",
    };
    const readOnly = { ...editable, id: "6", autoId: 2, projectId: "5" };

    client.streamQuery = (path, { id }) => {
      if (path === "deliveryNotes.get") return of([id === editable.id ? editable : readOnly, null]);
      if (path === "deliveryNotes.costs.get") return of([null, { code: "FORBIDDEN" }]);
      throw new Error(`Unexpected stream: ${path}`);
    };
  }

  function Launcher() {
    const modals = useMyModals();
    return <button onClick={() => showModifyDeliveryNoteModal(modals, note)}>Lieferschein öffnen</button>;
  }

  root.render(
    <I18nProvider>
      <MemoryRouter initialEntries={[scopedDetails ? "/notes/6" : "/"]}>
        <SessionInfoProvider sessionClient={sessionClient} access={access}>
          <MyModalsProvider>
            {scopedDetails ? (
              <>
                <Link to="/notes/1">Zum bearbeitbaren Lieferschein</Link>
                <Routes>
                  <Route path="/notes/:id" element={<DeliveryNoteDetailPage />} />
                </Routes>
              </>
            ) : <Launcher />}
          </MyModalsProvider>
        </SessionInfoProvider>
      </MemoryRouter>
    </I18nProvider>,
  );
}
