import { useState } from "react";
import { Modal } from "@sortsys/react-components";
import { useMyModals } from "~/hooks/useMyModals";
import { uiText } from "~/lib/i18n";
import { showCommercialWorkspace } from "~/modals/commercial";
import type { CommercialDerivationSource } from "~/lib/commercial";
import {
  CommercialAdoptForm,
  type ExistingContractSource,
} from "./CommercialAdoptForm";
import { CommercialBillingForm } from "./CommercialBillingForm";
import { CommercialCreateForm } from "./CommercialCreateForm";
import { CommercialProjectForm } from "./CommercialProjectForm";

export type DerivationKind =
  | "offer"
  | "invoice"
  | "measurement"
  | "procurement"
  | "subcontract"
  | "calculation";
export type Derivation =
  | {
      kind: "offer";
      source: { xml: string; fileName: string; referenceXml?: string | null };
    }
  | {
      kind: Exclude<DerivationKind, "offer">;
      projectId: string;
      projectTitle?: string;
      source: CommercialDerivationSource;
    }
  | { kind: "adopt"; projectId: string; source: ExistingContractSource };

export const derivationLabel = (kind: DerivationKind) =>
  ({
    offer: uiText("Neues Angebot erstellen", "Create a new offer"),
    invoice: uiText("Rechnung erstellen", "Create invoice"),
    measurement: uiText("Aufmaß erstellen", "Create measurement"),
    procurement: uiText("Preisanfrage erstellen", "Create price inquiry"),
    subcontract: uiText("Weitervergabe erstellen", "Create subcontract package"),
    calculation: uiText("Kalkulation erstellen", "Create calculation"),
  })[kind];

export function CommercialDerivationDialog({
  derivation,
  onClose,
}: {
  derivation: Derivation;
  onClose: () => void;
}) {
  const modals = useMyModals();
  const [adoptedSource, setAdoptedSource] = useState<CommercialDerivationSource>();
  const created = (id: string) => {
    onClose();
    showCommercialWorkspace(modals, id);
  };
  const adopting = derivation.kind === "adopt" && !adoptedSource;
  return (
    <Modal
      open
      passiveModal
      modalHeading={
        adopting
          ? uiText("Vertragsgrundlage übernehmen", "Adopt contract basis")
          : derivationLabel(derivation.kind === "adopt" ? "invoice" : derivation.kind)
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
          <CommercialBillingForm
            projectId={derivation.projectId}
            source={adoptedSource}
            onCreated={created}
          />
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
          onCreated={created}
        />
      ) : (
        <CommercialProjectForm
          key={derivation.kind}
          kind={derivation.kind}
          projectId={derivation.projectId}
          projectTitle={derivation.projectTitle}
          documentSource={derivation.source}
          onCreated={created}
        />
      )}
    </Modal>
  );
}
