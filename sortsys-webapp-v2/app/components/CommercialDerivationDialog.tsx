import { useState } from "react";
import { Button, Modal } from "@sortsys/react-components";
import { useMyModals } from "~/hooks/useMyModals";
import { uiText } from "~/lib/i18n";
import { showCommercialWorkspace } from "~/modals/commercial";
import {
  commercialError,
  contractDocument,
  deriveConfirmation,
  type CommercialDerivationSource,
  type GaebDerivationSource,
} from "~/lib/commercial";
import { client } from "~/lib/client";
import { MyCallout } from "./MyCallout";
import {
  CommercialAdoptForm,
  type ExistingContractSource,
} from "./CommercialAdoptForm";
import { CommercialBillingForm } from "./CommercialBillingForm";
import { CommercialCreateForm } from "./CommercialCreateForm";
import { CommercialProjectForm, projectDerivationTargets } from "./CommercialProjectForm";

type ProjectDerivationKind = keyof typeof projectDerivationTargets;
export type InCaseDerivationKind = "confirmation" | "alternative" | "purchaseOrder";
export type DerivationKind = "offer" | "invoice" | ProjectDerivationKind | InCaseDerivationKind;
export type Derivation =
  | {
      kind: "offer";
      source: GaebDerivationSource;
    }
  | {
      kind: ProjectDerivationKind;
      projectId?: string;
      projectTitle?: string;
      parent?: CommercialDerivationSource;
      source: GaebDerivationSource;
    }
  | {
      kind: "invoice";
      projectId?: string;
      source: CommercialDerivationSource;
      measurement?: CommercialDerivationSource;
      pendingContract?: boolean;
    }
  | { kind: "adopt"; target: "invoice" | "confirmation"; projectId: string; source: ExistingContractSource };

export const derivationLabel = (kind: DerivationKind) =>
  ({
    offer: uiText("Neues Angebot erstellen", "Create a new offer"),
    inquiry: uiText("Leistungsverzeichnis erstellen", "Create bill of quantities"),
    confirmation: uiText("Auftragsbestätigung erstellen", "Create order confirmation"),
    alternative: uiText("Nebenangebot erstellen", "Create alternative offer"),
    purchaseOrder: uiText("Bestellung erstellen", "Create purchase order"),
    invoice: uiText("Rechnung erstellen", "Create invoice"),
    measurement: uiText("Aufmaß erstellen", "Create measurement"),
    procurement: uiText("Preisanfrage erstellen", "Create price inquiry"),
    subcontract: uiText("Weitervergabe erstellen", "Create subcontract package"),
    calculation: uiText("Kalkulation erstellen", "Create calculation"),
  })[kind];

export function CommercialDerivationDialog({
  derivation,
  onClose,
  onCreated,
}: {
  derivation: Derivation;
  onClose: () => void;
  onCreated: () => void;
}) {
  const modals = useMyModals();
  const [adoptedSource, setAdoptedSource] = useState<CommercialDerivationSource>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const created = (id: string, initialDocumentId?: string) => {
    onCreated();
    onClose();
    showCommercialWorkspace(modals, id, { initialDocumentId });
  };
  const confirmAdoptedOrder = async () => {
    if (!adoptedSource || busy) return;
    setBusy(true);
    setError("");
    try {
      const [detail, failure] = await client.query("commercial.cases.get", { id: adoptedSource.caseId }, {
        strategy: "network-only",
      });
      if (failure || !detail) throw failure ?? new Error("load-failed");
      const doc = contractDocument(detail.documents, adoptedSource);
      if (!doc) throw new Error("workflow-reference-required");
      const [organization, orgError] = await client.query("settings.organization.get", undefined);
      if (orgError || !organization) throw orgError ?? new Error("load-failed");
      const result = await deriveConfirmation(detail.case, doc.id, doc.version, {
        ownCompany: organization.companyName ?? undefined,
        ownAddress: organization.address,
      });
      created(detail.case.id, result.id);
    } catch (failure) {
      setError(commercialError(failure));
    } finally {
      setBusy(false);
    }
  };
  const adopting = derivation.kind === "adopt" && !adoptedSource;
  return (
    <Modal
      open
      passiveModal
      modalHeading={
        adopting
          ? uiText("Vertragsgrundlage übernehmen", "Adopt contract basis")
          : derivationLabel(derivation.kind === "adopt" ? derivation.target : derivation.kind)
      }
      onRequestClose={onClose}
      closeButtonLabel={uiText("Schließen", "Close")}
    >
      {derivation.kind === "offer" ? (
        <CommercialCreateForm
          hideHeading
          source={derivation.source}
          onCreated={created}
        />
      ) : derivation.kind === "adopt" ? (
        adoptedSource ? (
          derivation.target === "confirmation" ? (
            <div className="flex flex-col gap-4">
              <p>{uiText("Grundlage", "Source document")} · {adoptedSource.fileName}</p>
              {error && <MyCallout kind="error">{error}</MyCallout>}
              <Button loading={busy} onClick={() => void confirmAdoptedOrder()}>
                {derivationLabel("confirmation")}
              </Button>
            </div>
          ) : (
            <CommercialBillingForm
              projectId={derivation.projectId}
              source={adoptedSource}
              onCreated={created}
            />
          )
        ) : (
          <CommercialAdoptForm
            projectId={derivation.projectId}
            title={derivation.source.name.replace(/\.[^.]+$/, "").slice(0, 127)}
            initialSource={derivation.source}
            onCreated={(caseId) =>
              setAdoptedSource({
                caseId,
                adoptedPhase: derivation.source.phase,
                fileName: derivation.source.name,
              })
            }
          />
        )
      ) : derivation.kind === "invoice" ? (
        <CommercialBillingForm
          projectId={derivation.projectId}
          source={derivation.source}
          measuredSource={derivation.measurement}
          pendingContract={derivation.pendingContract}
          onCreated={created}
        />
      ) : (
        <CommercialProjectForm
          key={derivation.kind}
          kind={derivation.kind}
          projectId={derivation.projectId}
          projectTitle={derivation.projectTitle}
          documentSource={derivation.parent}
          editorSource={derivation.source}
          onCreated={created}
        />
      )}
    </Modal>
  );
}
