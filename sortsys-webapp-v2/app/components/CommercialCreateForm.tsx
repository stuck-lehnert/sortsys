import { useRef, useState } from "react";
import { Button } from "@sortsys/react-components";
import { createGaebXml, GaebDocument } from "@sortsys/gaeb";
import { client } from "~/lib/client";
import { uiText } from "~/lib/i18n";
import { useSessionInfo } from "~/hooks/useSessionInfo";
import { useCreateEntityAction } from "~/hooks/useCreateEntityAction";
import { useMyModals } from "~/hooks/useMyModals";
import { MyForm } from "~/components/MyForm";
import { customerName } from "~/lib/format";
import { SmallCustomerTile } from "~/lib/tiles";
import type { Customer } from "~/type-helpers";
import {
  commercialError,
  deriveChecked,
  documentAmount,
  loadCommercialDocument,
  readGaebFile,
  storeCommercialDocument,
  type CommercialKind,
  type GaebDerivationSource,
} from "~/lib/commercial";
import { MyCallout } from "~/components/MyCallout";

export function CommercialCreateForm({
  kind = "offer",
  parentCaseId,
  projectId,
  projectTitle,
  source,
  onCreated,
  hideHeading = false,
}: {
  kind?: CommercialKind;
  parentCaseId?:string;
  projectId?: string;
  projectTitle?: string;
  source?: GaebDerivationSource;
  onCreated: (id: string) => void;
  hideHeading?: boolean;
}) {
  const session = useSessionInfo();
  const createAction = useCreateEntityAction(useMyModals());
  const [title, setTitle] = useState("");
  const [customer, setCustomer] = useState<Customer>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [createdId, setCreatedId] = useState<string>();
  const [imported, setImported] = useState<GaebDerivationSource>();
  const inputRef = useRef<HTMLInputElement>(null);
  const selectedSource = source ?? imported;
  const importInquiry = async (file: File) => {
    setBusy(true);
    setError("");
    try {
      setImported(await readGaebFile(file, "83"));
    } catch (error) {
      setError(commercialError(error));
    } finally {
      setBusy(false);
    }
  };
  const create = async () => {
    if (busy || (kind === "offer" && !customer)) return;
    setBusy(true);
    setError("");
    let id = createdId;
    try {
      if (!session.canDo("manage:projects")) throw new Error("forbidden");
      const documentTitle = title.trim();
      const fileStem = documentTitle.replace(/[\\/]/g, "_");
      const sourceModel = selectedSource
        ? new GaebDocument(selectedSource.xml, selectedSource.fileName)
        : undefined;
      const inquiry = sourceModel?.phase === "83" && !selectedSource?.documentId
        ? selectedSource
        : undefined;
      const [organization, organizationError] = await client.query(
        "settings.organization.get",
        undefined,
        { strategy: "network-first" },
      );
      if (organizationError || !organization) throw organizationError ?? new Error("load-failed");
      const deriveOffer = (xml: string) => deriveChecked(xml, "84", {
        editableOffer: true,
        referenceXml: selectedSource?.referenceXml ?? undefined,
        documentKind: kind,
        ownCompany: organization.companyName ?? session.tenant.companyName ?? undefined,
        ownAddress: organization.address,
        partnerName: customer ? customerName(customer) : undefined,
        partnerAddress: customer?.address,
        title: documentTitle,
        projectTitle,
      });
      const basis = selectedSource?.xml ?? createGaebXml("83", documentTitle);
      let offerXml = await deriveOffer(basis);
      if (!id) {
        const [value, error] = await client.mutate("commercial.cases.create", {
          kind,
          title: title.trim(),
          projectId: projectId ?? null,
          parentCaseId:parentCaseId??null,
          customerId: customer?.id ?? null,
          scopeItemIds: [],
        });
        if (error || !value) throw error ?? new Error("create-failed");
        id = value.id;
        setCreatedId(id);
      }
      const [existing, failure] = await client.query(
        "commercial.cases.get",
        { id },
        { strategy: "network-only" },
      );
      if (failure || !existing) throw failure ?? new Error("load-failed");
      if (!existing.documents.some((doc) => doc.purpose === "offer")) {
        let sourceDocumentId = selectedSource?.documentId;
        let sourceVersion = selectedSource?.version;
        let sourceProjectFileId = selectedSource?.sourceProjectFileId;
        if (inquiry) {
          const savedInquiry = existing.documents.find((doc) => doc.purpose === "inquiry");
          if (savedInquiry) {
            const saved = await loadCommercialDocument(id, savedInquiry.id);
            sourceDocumentId = savedInquiry.id;
            sourceVersion = saved.version;
            if (saved.xml !== basis) offerXml = await deriveOffer(saved.xml);
          } else {
            const original = await storeCommercialDocument({
              caseId: id,
              purpose: "inquiry",
              fileName: `${inquiry.fileName.replace(/[\\/]/g, "_").replace(/\.[^.]+$/, "")}.x83`,
              xml: inquiry.xml,
              readOnly: sourceModel?.signed === true,
              sourceProjectFileId,
              sourceVersion,
            });
            sourceDocumentId = original.id;
            sourceVersion = 1n;
          }
          sourceProjectFileId = undefined;
        }
        await storeCommercialDocument({
          caseId: id,
          purpose: "offer",
          fileName: `${fileStem}.x84`,
          xml: offerXml,
          readOnly: false,
          netAmount: documentAmount(offerXml),
          sourceDocumentId,
          sourceProjectFileId,
          sourceVersion,
        });
      }
      onCreated(id);
    } catch (error) {
      setError(commercialError(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <MyForm onSubmit={create} className="flex min-w-0 flex-col gap-5">
      {!hideHeading && (
        <h2 className="text-lg font-semibold">
          {kind === "variation"
            ? uiText("Nachtragsangebot erstellen", "Create a variation offer")
            : uiText("Angebot erstellen", "Create an offer")}
        </h2>
      )}
      {error && (
        <MyCallout
          kind="error"
          title={uiText(
            "Erstellen nicht abgeschlossen",
            "Creation did not complete",
          )}
        >
          {error}
        </MyCallout>
      )}
      {!source && kind === "offer" && (
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={inputRef}
            type="file"
            accept=".x83,.d83,.p83,.xml"
            hidden
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file) void importInquiry(file);
            }}
          />
          <Button type="button" disabled={busy || !!createdId} onClick={() => inputRef.current?.click()}>
            {uiText("Leistungsverzeichnis (X83) übernehmen", "Use a bill of quantities (X83)")}
          </Button>
          {imported && (
            <Button type="button" disabled={busy || !!createdId} onClick={() => setImported(undefined)}>
              {uiText("Auswahl entfernen", "Remove selected file")}
            </Button>
          )}
        </div>
      )}
      {selectedSource && (
        <p className="break-all text-sm text-muted">
          {uiText("Grundlage", "Source document")} · {selectedSource.fileName}
        </p>
      )}
      <MyForm.Input
        name="title"
        labelText={uiText("Bezeichnung", "Title")}
        required
        maxLength={127}
        onValueChange={setTitle}
        disabled={busy || !!createdId}
      />
      {session.canDo("view:customers") ? (
        <MyForm.MultiSelect<Customer>
          name="customer"
          labelText={uiText("Kunde", "Customer")}
          minSelectedItems={kind === "offer" ? 1 : 0}
          maxSelectedItems={1}
          disabled={busy || !!createdId}
          getOptions={async ({ query }) => {
            const [data, error] = await client.query("customers.list", {
              search: query,
            });
            if (error) throw error;
            return data ?? [];
          }}
          renderItem={({ item }) => customerName(item)}
          renderTile={(item) => <SmallCustomerTile data={item} noLink />}
          createAction={createAction.customer}
          onValueChange={(items) => setCustomer(items[0])}
        />
      ) : kind === "offer" && (
        <p className="light">
          {uiText("Für die Kundenauswahl im Angebot ist Lesezugriff auf Kunden erforderlich.", "Selecting a customer for an offer requires customer read access.")}
        </p>
      )}
      <div className="flex justify-end">
        <Button
          type="submit"
          loading={busy}
          disabled={!title.trim() || (kind === "offer" && !customer)}
        >
          {createdId
            ? uiText("Erstellung fortsetzen", "Continue creation")
            : uiText("Angebot erstellen", "Create an offer")}
        </Button>
      </div>
    </MyForm>
  );
}
