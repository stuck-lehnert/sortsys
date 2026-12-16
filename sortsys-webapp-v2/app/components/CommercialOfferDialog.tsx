import {
  lazy,
  Suspense,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { Button, Checkbox, Loading, Modal } from "@sortsys/react-components";
import { EditorIconButton, type compareGaebPositions } from "@sortsys/gaeb";
import Calculator from "@carbon/icons-react/es/Calculator";
import Upload from "@carbon/icons-react/es/Upload";
import Document from "@carbon/icons-react/es/Document";
import DocumentAdd from "@carbon/icons-react/es/DocumentAdd";
import DocumentExport from "@carbon/icons-react/es/DocumentExport";
import DocumentSigned from "@carbon/icons-react/es/DocumentSigned";
import DocumentTasks from "@carbon/icons-react/es/DocumentTasks";
import Download from "@carbon/icons-react/es/Download";
import RecentlyViewed from "@carbon/icons-react/es/RecentlyViewed";
import Edit from "@carbon/icons-react/es/Edit";
import Checkmark from "@carbon/icons-react/es/Checkmark";
import Close from "@carbon/icons-react/es/Close";
import TrashCan from "@carbon/icons-react/es/TrashCan";
import WarningAlt from "@carbon/icons-react/es/WarningAlt";
import { useCommercialDialogFrame } from "./CommercialDialogFrame";
import { MyCallout } from "./MyCallout";
import { MyTable } from "./MyTable";
import type { GaebWorkspaceHandle } from "./GaebFileModal";
import type { InCaseDerivationKind } from "./CommercialDerivationDialog";
import { uiText } from "~/lib/i18n";
import { formatDate } from "~/lib/format";
import {
  documentHeading,
  editableDocument,
  money,
  purposeLabel,
  statusLabel,
  type CommercialDetail,
  type CommercialDocument,
} from "~/lib/commercial";

const GaebWorkspace = lazy(() => import("./GaebFileModal"));
type Actions = {
  deleteOffer: () => Promise<boolean>;
  startPricing: () => void;
  openDocument: (id: string) => void;
  importInquiry: () => void;
  importOrder: () => void;
  submit: () => void;
  accept: () => void;
  revise: () => void;
  reject: () => void;
  withdraw: () => void;
  createProject: () => void;
  deriveInCase: (kind: InCaseDerivationKind, sourceId: string, version: bigint) => Promise<void>;
  finalizeConfirmation: () => void;
  createOffer: () => void;
  download: (doc: CommercialDocument) => void;
};
export function CommercialOfferDialog({
  detail,
  active,
  busy,
  error,
  sourceStale,
  workspace,
  onClose,
  onSaved,
  onCaseChange,
  actions,
  review,
  children,
}: {
  detail: CommercialDetail;
  active?: CommercialDocument;
  busy: boolean;
  error: string;
  sourceStale: boolean;
  workspace: RefObject<GaebWorkspaceHandle | null>;
  onClose: () => void;
  onSaved: (revision: import("./GaebFileModal").GaebSavedRevision) => void;
  onCaseChange: (detail: CommercialDetail) => void;
  actions: Actions;
  review: {
    pending: boolean;
    differences: ReturnType<typeof compareGaebPositions>;
    reviewed: boolean;
    onReviewed: (value: boolean) => void;
  };
  children: ReactNode;
}) {
  const frame = useCommercialDialogFrame();
  const [reviewOpen, setReviewOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const current = detail.case;
  const inquiry = detail.documents
    .filter((doc) => doc.purpose === "inquiry")
    .at(-1);
  const offer = detail.documents.find(
    (doc) =>
      doc.purpose ===
      (current.kind === "alternative" ? "alternative" : "offer"),
  );
  const order = detail.documents.find((doc) => doc.purpose === "order");
  const confirmation = detail.documents.find(
    (doc) => doc.purpose === "confirmation",
  );
  const draft = current.status === "draft";
  const visibleDocuments = detail.documents.filter(
    (doc) => doc.purpose !== "inquiry" || doc.id === inquiry?.id,
  );
  const earlierScopes = detail.documents.filter(
    (doc) => doc.purpose === "inquiry" && doc.id !== inquiry?.id,
  );
  const canManage = detail.canManage;
  const awaitingReview =
    review.pending || (review.differences.length > 0 && !review.reviewed);
  const notice = (
    <>
      {error && (
        <MyCallout
          kind="error"
          title={uiText("Schritt nicht abgeschlossen", "Step did not complete")}
        >
          {error}
        </MyCallout>
      )}
      {sourceStale && (
        <div className="commercial-scope-notice" role="status">
          <WarningAlt size={16} aria-hidden />
          <span>
            <strong>{uiText("Leistungsumfang geändert.", "Scope changed.")}</strong>{" "}
            {uiText(
              "Mit „Kalkulation aktualisieren“ übernehmen. Bestehende Preise bleiben erhalten.",
              "Apply the changes with ‘Update pricing’. Existing prices are retained.",
            )}
          </span>
        </div>
      )}
    </>
  );
  const offerOpen = !!active && active.id === offer?.id;
  const inquiryOpen = active?.phase === "83";
  const orderOpen = !!active && active.id === order?.id;
  const confirmationOpen = !!active && active.id === confirmation?.id;
  const offerOrOrder = offerOpen || orderOpen;
  const canDeleteOffer = canManage && !current.projectId &&
    ["offer", "alternative"].includes(current.kind) && (offerOpen || !active);
  const canReviseOffer = canManage && offerOpen && current.status === "sent";
  const canWithdrawOffer = canManage && offerOpen && ["draft", "sent"].includes(current.status);
  const primaryActions = [
    canManage && current.kind !== "alternative" && draft && !offer && (inquiryOpen || !active) && (
      <EditorIconButton
        key="import-inquiry"
        showLabel
        icon={Upload}
        label={uiText("Leistungsanfrage einlesen", "Read work inquiry")}
        disabled={busy}
        onClick={actions.importInquiry}
      />
    ),
    canManage &&
      current.kind !== "alternative" &&
      draft &&
      ((!offer && !active) || (inquiryOpen && (!offer || sourceStale)) || (offerOpen && sourceStale)) && (
        <EditorIconButton
          key="pricing"
          showLabel
          icon={Calculator}
          label={
            !offer
              ? uiText("Kalkulation beginnen", "Start pricing")
              : uiText("Kalkulation aktualisieren", "Update pricing")
          }
          disabled={busy || !inquiry}
          onClick={actions.startPricing}
        />
      ),
    canManage &&
      draft &&
      offer &&
      !sourceStale &&
      offerOpen && (
        <EditorIconButton
          key="submit"
          showLabel
          icon={DocumentExport}
          label={uiText("Abgabe erfassen", "Record submission")}
          disabled={busy}
          onClick={actions.submit}
        />
      ),
    canManage && offerOrOrder && current.status === "sent" && (
      <EditorIconButton
        key="accept"
        showLabel
        icon={DocumentSigned}
        label={uiText("Annahme erfassen", "Record acceptance")}
        disabled={busy || awaitingReview}
        onClick={actions.accept}
      />
    ),
    canManage &&
      current.status === "accepted" &&
      (offerOrOrder || confirmationOpen) &&
      !current.projectId &&
      ["offer", "alternative"].includes(current.kind) && (
        <EditorIconButton
          key="create-project"
          showLabel
          icon={DocumentAdd}
          label={uiText(
            "Projekt aus Angebot anlegen",
            "Create project from offer",
          )}
          disabled={busy}
          onClick={actions.createProject}
        />
      ),
    canManage && offerOpen && ["sent", "accepted"].includes(current.status) && !order && (
      <EditorIconButton
        key="open-order"
        showLabel
        icon={Upload}
        label={uiText("Auftrag des Kunden öffnen", "Open customer order")}
        disabled={busy}
        onClick={actions.importOrder}
      />
    ),
    canManage && current.status === "accepted" && confirmationOpen && confirmation && !confirmation.readOnly && (
      <EditorIconButton
        key="finalize-confirmation"
        showLabel
        icon={Checkmark}
        label={uiText("Bestätigung abschließen", "Finalize confirmation")}
        disabled={busy}
        onClick={actions.finalizeConfirmation}
      />
    ),
    offerOrOrder && order && offer && (
    <EditorIconButton
      key="review-order"
      showLabel
      icon={Checkmark}
      label={uiText("Auftrag prüfen", "Review customer order")}
      disabled={busy || review.pending}
      onClick={() => setReviewOpen(true)}
    />
    ),
  ].filter(Boolean);
  const relatedDocuments = visibleDocuments
    .filter((doc) => doc.id !== active?.id)
    .map((doc) => (
      <EditorIconButton
        key={doc.id}
        showLabel
        icon={
          doc.purpose === "offer"
            ? Calculator
            : doc.purpose === "inquiry"
              ? DocumentTasks
              : Document
        }
        label={
          doc.purpose === "offer"
            ? doc.independentScope
              ? uiText("Angebot (X84) öffnen", "Open offer (X84)")
              : uiText("Kalkulation öffnen", "Open pricing")
            : doc.purpose === "inquiry"
              ? offer?.independentScope
                ? uiText("Leistungsverzeichnis (X83) öffnen", "Open bill of quantities (X83)")
                : canManage && draft && !doc.readOnly
                ? uiText("Leistungsumfang bearbeiten", "Edit scope of work")
                : uiText("Leistungsumfang ansehen", "View scope of work")
              : doc.purpose === "order"
                ? uiText("Kundenauftrag ansehen", "View customer order")
                : doc.purpose === "confirmation"
                  ? uiText(
                      "Auftragsbestätigung öffnen",
                      "Open order confirmation",
                    )
                  : purposeLabel(doc, current.kind)
        }
        disabled={busy}
        onClick={() => actions.openDocument(doc.id)}
      />
    ));
  const administration = (canReviseOffer || canWithdrawOffer || canDeleteOffer) ? (
    <>
      {canReviseOffer && (
        <>
          <EditorIconButton
            showLabel
            icon={Edit}
            label={uiText("Angebot überarbeiten", "Revise offer")}
            disabled={busy}
            onClick={actions.revise}
          />
          <EditorIconButton
            showLabel
            icon={Close}
            label={uiText("Ablehnung erfassen", "Record rejection")}
            disabled={busy}
            onClick={actions.reject}
          />
        </>
      )}
      {canWithdrawOffer && (
        <EditorIconButton
          showLabel
          icon={Close}
          label={uiText("Zurückziehen", "Withdraw")}
          disabled={busy}
          onClick={actions.withdraw}
        />
      )}
      {canDeleteOffer && (
        <EditorIconButton
          showLabel
          icon={TrashCan}
          label={current.kind === "alternative"
            ? uiText("Nebenangebot löschen", "Delete alternative offer")
            : uiText("Angebot löschen", "Delete offer")}
          disabled={busy}
          onClick={() => setDeleteOpen(true)}
        />
      )}
    </>
  ) : undefined;
  const workflowHistory = (
    <EditorIconButton
      showLabel
      icon={RecentlyViewed}
      label={uiText("Vorgangsverlauf", "Workflow history")}
      onClick={() => setHistoryOpen(true)}
    />
  );
  return (
    <>
      <Modal
        open={deleteOpen}
        danger
        modalHeading={current.kind === "alternative"
          ? uiText("Nebenangebot löschen?", "Delete alternative offer?")
          : uiText("Angebot löschen?", "Delete offer?")}
        primaryButtonText={uiText("Endgültig löschen", "Delete permanently")}
        secondaryButtonText={uiText("Abbrechen", "Cancel")}
        primaryButtonDisabled={busy || !!current.projectId}
        primaryButtonLoading={busy}
        secondaryButtonDisabled={busy}
        shouldSubmitOnEnter={false}
        onRequestClose={() => { if (!busy) setDeleteOpen(false); }}
        onRequestSubmit={async () => {
          await actions.deleteOffer();
          setDeleteOpen(false);
        }}
      >
        <p>{current.reference} · {current.title}</p>
        <p>{uiText(
          "Das Angebot einschließlich seiner Dokumente und Versionen wird unwiderruflich gelöscht. Die Angebotsnummer wird nicht erneut vergeben. Nicht gespeicherte Änderungen werden verworfen.",
          "The offer, including its documents and revisions, will be permanently deleted. Its number will not be reused. Unsaved changes will be discarded.",
        )}</p>
        <p>{uiText(
          "Angebote mit einem verknüpften Projekt oder abhängigen Vorgängen und Dokumenten können nicht gelöscht werden. Entferne gegebenenfalls zuerst die abhängigen Nebenangebote.",
          "Offers linked to a project or dependent workflows and documents cannot be deleted. Delete dependent alternative offers first if needed.",
        )}</p>
      </Modal>
      {active ? (
        <Suspense
          fallback={
            <Loading
              className="commercial-editor-loading"
              active
              description={uiText("Editor wird geöffnet …", "Opening editor …")}
            />
          }
        >
          <GaebWorkspace
            key={active.id}
            caseId={current.id}
            documentId={active.id}
            fileName={active.fileName}
            dialogLabel={`${current.reference} · ${active.fileName}`}
            dialogTitle={documentHeading(active, current.kind)}
            editable={
              canManage &&
              editableDocument(current, active) &&
              !(sourceStale && active.purpose === "offer")
            }
            workspaceRef={workspace}
            onClose={onClose}
            onSaved={onSaved}
            documentTitle={active.purpose === "offer" || active.purpose === "alternative" ? current.title : undefined}
            projectTitle={current.projectTitle ?? undefined}
            documentKind={current.kind}
            derivationContext={detail}
            onDeriveInCase={actions.deriveInCase}
            onCaseChange={onCaseChange}
            fileActions={
              <EditorIconButton
                showLabel
                icon={Download}
                label={uiText("Herunterladen", "Download")}
                disabled={busy}
                onClick={() => actions.download(active)}
              />
            }
            confirmationBlocked={busy || awaitingReview}
            workflowTools={{
              actions: primaryActions.length ? primaryActions : undefined,
              documents: relatedDocuments.length ? relatedDocuments : undefined,
              administration,
              history: workflowHistory,
            }}
            workflowNotice={notice}
          />
        </Suspense>
      ) : frame ? (
        <>
          {busy ? (
            <Loading
              className="commercial-editor-loading"
              active
              description={uiText(
                "Dokument wird geöffnet …",
                "Opening document …",
              )}
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
                {primaryActions}
                {relatedDocuments}
                {workflowHistory}
                {administration}
              </div>
              {notice}
              {canManage && draft && current.kind !== "alternative" && (
                <div className="p-6">
                  <Button disabled={busy} onClick={actions.createOffer}>
                    {uiText(
                      "Angebotsentwurf öffnen",
                      "Open the draft offer",
                    )}
                  </Button>
                </div>
              )}
            </>
          )}
        </>
      ) : (
        <Modal
          open
          passiveModal
          edgeToEdge
          data-fullheight="true"
          data-fullwidth="true"
          modalHeading={uiText("Angebot", "Offer")}
          modalLabel={`${current.reference} · ${current.title}`}
          onRequestClose={onClose}
          closeButtonLabel={uiText("Schließen", "Close")}
        >
          <div className="flex flex-wrap items-center gap-2 border-b border-border p-3">
            {primaryActions}
            {relatedDocuments}
            {workflowHistory}
            {administration}
          </div>
          {notice}
          {canManage && draft && current.kind !== "alternative" && (
            <div className="p-6">
              <Button disabled={busy} onClick={actions.createOffer}>
                {uiText("Angebotsentwurf öffnen", "Open the draft offer")}
              </Button>
            </div>
          )}
        </Modal>
      )}
      <Modal
        open={reviewOpen}
        passiveModal
        modalHeading={uiText("Auftrag prüfen", "Review customer order")}
        onRequestClose={() => setReviewOpen(false)}
        closeButtonLabel={uiText("Schließen", "Close")}
      >
        {review.differences.length ? (
          <>
            <MyTable
              rows={review.differences.map((row, index) => ({
                ...row,
                id: String(index),
              }))}
              columns={[
                { label: uiText("OZ", "Item no."), render: (row) => row.oz },
                {
                  label: uiText("Änderung", "Change"),
                  render: (row) =>
                    ({
                      added: uiText("Zusätzliche Position", "Added item"),
                      removed: uiText("Entfallene Position", "Removed item"),
                      title: uiText("Kurztext", "Short text"),
                      description: uiText("Langtext", "Description"),
                      unit: uiText("Einheit", "Unit"),
                      quantity: uiText("Menge", "Quantity"),
                      price: uiText("Einheitspreis", "Unit price"),
                    })[row.change],
                },
                {
                  label: uiText("Angebot", "Offer"),
                  render: (row) => row.before || "—",
                },
                {
                  label: uiText("Auftrag", "Order"),
                  render: (row) => row.after || "—",
                },
              ]}
            />
            <Checkbox
              id="offer-review-order"
              checked={review.reviewed}
              labelText={uiText(
                "Ich habe die Abweichungen geprüft und erforderliche Nachträge berücksichtigt.",
                "I have reviewed the differences and accounted for any required variations.",
              )}
              onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
                review.onReviewed(event.target.checked)
              }
            />
          </>
        ) : (
          <p>
            {uiText(
              "Angebot und Auftrag stimmen in Positionen, Mengen und Preisen überein.",
              "Offer and order agree on items, quantities and prices.",
            )}
          </p>
        )}
      </Modal>
      <Modal
        open={historyOpen}
        passiveModal
        modalHeading={uiText("Vorgangsverlauf", "Workflow history")}
        onRequestClose={() => setHistoryOpen(false)}
        closeButtonLabel={uiText("Schließen", "Close")}
      >
        <p className="mb-4 text-sm">
          {current.reference} · {current.customerName} ·{" "}
          {money(current.netAmount, current.currency)}
        </p>
        <ol className="space-y-2 text-sm">
          {detail.events.map((event) => (
            <li key={event.id}>
              <time>{formatDate(new Date(event.createdAt), "long")}</time> ·{" "}
              {event.action === "created"
                ? uiText("Angelegt", "Created")
                : event.action === "document_created"
                  ? uiText("Dokument angelegt", "Document created")
                  : event.action === "project_created"
                    ? uiText("Projekt angelegt", "Project created")
                    : statusLabel(event.status)}{" "}
              · {event.actor}
            </li>
          ))}
        </ol>
        {earlierScopes.length > 0 && (
          <details className="mt-4">
            <summary className="cursor-pointer py-2 text-sm">
              {uiText("Frühere Leistungsumfänge", "Earlier scopes of work")}
            </summary>
            <ul>
              {earlierScopes.map((doc) => (
                <li
                  key={doc.id}
                  className="flex min-w-0 items-center justify-between gap-3 py-1 text-sm"
                >
                  <span className="min-w-0 break-all">{doc.fileName}</span>
                  <Button
                    kind="ghost"
                    size="sm"
                    disabled={busy}
                    onClick={() => actions.download(doc)}
                  >
                    {uiText("Herunterladen", "Download")}
                  </Button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </Modal>
      {children}
    </>
  );
}
