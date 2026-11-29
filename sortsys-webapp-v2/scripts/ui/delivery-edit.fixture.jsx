import React from "react";
import { Observable } from "rxjs";
import { MemoryRouter } from "react-router";
import { MyModalsProvider, useMyModals } from "../../app/hooks/useMyModals";
import { SessionInfoProvider } from "../../app/hooks/useSessionInfo";
import { client, contentAccess } from "../../app/lib/client";
import { deliveryCollection } from "../../app/lib/data/deliveryNoteData";
import { createContentAccess } from "../../app/lib/data/menuAccess";
import { protectedTenant } from "../../app/lib/data/testing/protectedTenant.mjs";
import { I18nProvider } from "../../app/lib/i18n";
import { showModifyDeliveryNoteModal } from "../../app/modals/deliveryNotes";

export async function showDeliveryEdit(root) {
  const unavailableProduct = new URLSearchParams(location.search).has("unavailableProduct");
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

  const tenant = await protectedTenant([deliveryCollection(note.projectId)], () => ["read", "update"]);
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
    if (path !== "products.get") throw new Error(`Unexpected read: ${path}`);
    return new Promise((resolve) => {
      window.cryptoFixture.releaseDeliveryProduct = () => resolve([
        unavailableProduct ? null : product,
        unavailableProduct ? { code: "FORBIDDEN" } : null,
      ]);
    });
  };

  function Launcher() {
    const modals = useMyModals();
    return <button onClick={() => showModifyDeliveryNoteModal(modals, note)}>Lieferschein öffnen</button>;
  }

  root.render(
    <I18nProvider>
      <MemoryRouter>
        <SessionInfoProvider sessionClient={sessionClient} access={access}>
          <MyModalsProvider><Launcher /></MyModalsProvider>
        </SessionInfoProvider>
      </MemoryRouter>
    </I18nProvider>,
  );
}
