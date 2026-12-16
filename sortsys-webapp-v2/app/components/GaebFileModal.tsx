import FlowBranch from "@carbon/icons-react/es/FlowBranch";
import Calendar from "@carbon/icons-react/es/Calendar";
import {
  CommercialPlanningDialog,
  paymentText,
  tradeCase,
} from "./CommercialPlanningDialog";
import { CommercialProgress } from "./CommercialProgress";
import { useGaebViewPreferences } from "~/hooks/useGaebViewPreferences";
import { useMyModals } from "~/hooks/useMyModals";
import { useSessionInfo } from "~/hooks/useSessionInfo";
import { showCommercialWorkspace } from "~/modals/commercial";
import { MyCallout } from "./MyCallout";
import { MyDropdown } from "./MyDropdown";
import { GaebPlannedActions } from "./GaebPlannedActions";
import { Icons } from "~/lib/icons";
import {
  CommercialDerivationDialog,
  type Derivation,
  type DerivationKind,
  type InCaseDerivationKind,
} from "./CommercialDerivationDialog";
import { projectDerivationTargets } from "./CommercialProjectForm";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { Button, Loading, Modal } from "@sortsys/react-components";
import {
  GaebEditor,
  EditorIconButton,
  GaebDocument,
  gaebDocumentName,
  gaebFilePhase,
  gaebPhaseAccent,
  gaebNetAmount,
  mergeGaebDocuments,
  validateGaebInBrowser,
  connectXmlLive,
  SharedFields,
  type Collaborator,
  type ConnectionStatus,
  type GaebPhase,
  type GaebEditorProps,
} from "@sortsys/gaeb";
import "@sortsys/gaeb/styles.css";
import { useCommercialDialogFrame } from "./CommercialDialogFrame";
import { client, API_ENDPOINT, reportClientError } from "~/lib/client";
import { uiText, useI18n } from "~/lib/i18n";
import type { QueryResult } from "@sortsys/v2-client";
import {
  loadCommercialDocument,
  statusLabel,
  commercialDocumentAccent,
  commercialError,
  type CommercialDetail,
  type CommercialKind,
} from "~/lib/commercial";

export type GaebSavedRevision = {
  id: string;
  version: bigint;
  netAmount: string | null;
  title?: string;
};

type Session = QueryResult<"projects.files.xmlContent"> & {
  referenceXml?: string | null;
};
export type GaebWorkspaceHandle = {
  save: () => Promise<boolean>;
  requestClose: () => Promise<void>;
};
const derivationMenuEntries = {
  offer: ["84", "Neues Angebot", "New offer"],
  inquiry: [
    projectDerivationTargets.inquiry.phase,
    "Leistungsverzeichnis",
    "Bill of quantities",
  ],
  confirmation: ["87", "Auftragsbestätigung", "Order confirmation"],
  alternative: ["85", "Nebenangebot", "Alternative offer"],
  purchaseOrder: ["96", "Bestellung", "Purchase order"],
  invoice: ["89", "Rechnung", "Invoice"],
  measurement: [
    projectDerivationTargets.measurement.phase,
    "Aufmaß",
    "Measurement",
  ],
  procurement: [
    projectDerivationTargets.procurement.phase,
    "Preisanfrage",
    "Price inquiry",
  ],
  subcontract: [
    projectDerivationTargets.subcontract.phase,
    "Weitervergabe",
    "Subcontract package",
  ],
  calculation: [
    projectDerivationTargets.calculation.phase,
    "Kalkulation",
    "Calculation",
  ],
} satisfies Record<DerivationKind, [GaebPhase, string, string]>;

type Props = (
  | { projectId: string; fileId: string; caseId?: never; documentId?: never }
  | { caseId: string; documentId: string; projectId?: never; fileId?: never }
) & {
  fileName: string;
  onClose?: () => void;
  dialogTitle?: string;
  dialogLabel?: string;
  documentTitle?: string;
  projectTitle?: string;
  documentKind?: CommercialKind;
  customerId?: string | null;
  invoiceDueDate?: string;
  derivationContext?: Pick<
    CommercialDetail,
    "case" | "documents" | "derivedDocuments"
  >;
  onDeriveInCase?: (
    kind: InCaseDerivationKind,
    sourceId: string,
    version: bigint,
  ) => Promise<void>;
  confirmationBlocked?: boolean;
  editable?: boolean;
  workspaceRef?: React.Ref<GaebWorkspaceHandle>;
  onSaved?: (revision: GaebSavedRevision) => void;
  onCaseChange?: (detail: CommercialDetail) => void;
  fileActions?: React.ReactNode;
  workflowTools?: GaebEditorProps["workflowTools"];
  workflowNotice?: React.ReactNode;
};
export default function GaebFileModal({
  projectId,
  fileId,
  caseId,
  documentId,
  fileName,
  onClose,
  dialogTitle,
  dialogLabel,
  documentTitle,
  projectTitle,
  documentKind,
  customerId,
  invoiceDueDate,
  derivationContext,
  onDeriveInCase,
  confirmationBlocked,
  editable,
  workspaceRef,
  onSaved,
  onCaseChange,
  fileActions,
  workflowTools,
  workflowNotice,
}: Props) {
  const { locale } = useI18n();
  const editorLocale = locale === "en" ? "en" : "de";
  const frame = useCommercialDialogFrame();
  const modals = useMyModals();
  const permissions = useSessionInfo();
  const [session, setSession] = useState<Session | null>(null);
  const [documentPhase, setDocumentPhase] = useState<GaebPhase | null>(null);
  const phase = documentPhase ?? gaebFilePhase(session?.fileName ?? fileName);
  const accent = documentKind
    ? commercialDocumentAccent(documentKind, phase)
    : gaebPhaseAccent(phase);
  const [failure, setFailure] = useState("");
  const [derivation, setDerivation] = useState<Derivation>();
  const [deriving, setDeriving] = useState(false);
  const [derivationError, setDerivationError] = useState("");
  const [retry, setRetry] = useState(0);
  const view = useGaebViewPreferences(retry);
  const [dirty, setDirty] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [referenceXml, setReferenceXml] = useState<string>();
  const latest = useRef<Session | null>(null);
  const editor = useRef<{ save: () => Promise<boolean> }>(null);
  const live = useRef<ReturnType<typeof connectXmlLive> | null>(null);
  const [remoteXml, setRemoteXml] = useState<string>();
  const [collaborators, setCollaborators] = useState<Collaborator[]>([]);
  const [connectionStatus, setConnectionStatus] =
    useState<ConnectionStatus>("connecting");
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const onCaseRef = useRef(onCaseChange);
  onCaseRef.current = onCaseChange;
  const [sharedFields] = useState(() => new SharedFields());
  useEffect(() => () => sharedFields.destroy(), [sharedFields]);
  const loadCurrent = useCallback(async (): Promise<Session> => {
    const [value, error] =
      caseId && documentId
        ? await client.query(
            "commercial.documents.get",
            { caseId, id: documentId },
            { strategy: "network-only" },
          )
        : await client.query(
            "projects.files.xmlContent",
            { projectId: projectId!, fileId: fileId! },
            { strategy: "network-only" },
          );
    if (error || !value) throw error ?? new Error("load-failed");
    if (!latest.current || value.version >= latest.current.version) {
      sharedFields.acknowledge(value.xml, value.fileName);
      latest.current = value;
    }
    return value;
  }, [projectId, fileId, caseId, documentId]);
  useEffect(() => {
    let active = true;
    setSession(null);
    setDocumentPhase(null);
    setFailure("");
    setRemoteXml(undefined);
    setDirty(false);
    latest.current = null;
    void loadCurrent()
      .then((value) => {
        if (active) {
          setSession(value);
          setCanEdit(value.canEdit);
          setReferenceXml(value.referenceXml ?? undefined);
        }
      })
      .catch(() => {
        if (active)
          setFailure(
            uiText(
              "Die Datei konnte nicht geöffnet werden.",
              "The file could not be opened.",
            ),
          );
      });
    return () => {
      active = false;
    };
  }, [loadCurrent, retry]);
  useEffect(() => {
    if (!session) return;
    const connection = connectXmlLive({
      initial: session,
      load: loadCurrent,
      url: (path) => {
        const url = new URL(`${API_ENDPOINT}${path}`, window.location.origin);
        url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
        return url.href;
      },
      onSnapshot: (value) => {
        if (value.version >= (latest.current?.version ?? 0n)) {
          sharedFields.acknowledge(value.xml, session.fileName);
          setRemoteXml(value.xml);
          setCanEdit(value.canEdit);
          const ref = (value as Session).referenceXml;
          setReferenceXml(ref ?? undefined);
        }
      },
      onParticipants: setCollaborators,
      onStatus: setConnectionStatus,
      sharedFields,
      onCaseChange: (value) => {
        const detail = value as CommercialDetail;
        if (
          !detail.case ||
          !Array.isArray(detail.documents) ||
          detail.case.id !== caseId
        )
          return;
        const documents = detail.documents.map((document) => ({
          ...document,
          version: BigInt(document.version),
          sourceVersion:
            document.sourceVersion == null
              ? null
              : BigInt(document.sourceVersion),
          sourceCurrentVersion:
            document.sourceCurrentVersion == null
              ? null
              : BigInt(document.sourceCurrentVersion),
        }));
        onCaseRef.current?.({ ...detail, documents });
      },
    });
    live.current = connection;
    return () => {
      connection.close();
      live.current = null;
    };
  }, [session, loadCurrent]);
  const save = useCallback(
    async (source: string, base: string) => {
      for (let attempt = 0; attempt < 5; attempt++) {
        const current = latest.current;
        if (!current) throw new Error("save-failed");
        const merged = mergeGaebDocuments(
          sharedFields.project(base, current.fileName),
          sharedFields.project(source, current.fileName),
          sharedFields.project(current.xml, current.fileName),
          current.fileName,
        );
        if (merged === current.xml) return merged;
        const document = new GaebDocument(merged, current.fileName);
        const amount =
          caseId &&
          documentId &&
          (document.phase !== "89" ||
            (await validateGaebInBrowser(merged, document.identity)).valid)
            ? gaebNetAmount(merged)
            : null;
        const [value, error] =
          caseId && documentId
            ? await client.mutate("commercial.documents.save", {
                caseId,
                id: documentId,
                version: current.version,
                xml: merged,
                netAmount: amount,
              })
            : await client.mutate("projects.files.xmlSave", {
                projectId: projectId!,
                fileId: fileId!,
                version: current.version,
                xml: merged,
              });
        if (value && !error) {
          const saved = { ...current, xml: merged, version: value.version };
          if (!latest.current || value.version >= latest.current.version)
            latest.current = saved;
          live.current?.saved(saved);
          sharedFields.acknowledge(merged, current.fileName);
          setRemoteXml(latest.current!.xml);
          onSavedRef.current?.({
            id: documentId ?? fileId!,
            version: value.version,
            netAmount: amount,
            title: document.explicitDocumentTitle,
          });
          return merged;
        }
        if (!error?.message.includes("changed in another editor"))
          throw error ?? new Error("save-failed");
        await loadCurrent();
      }
      throw new Error("save-conflict");
    },
    [projectId, fileId, caseId, documentId, loadCurrent],
  );
  useImperativeHandle(workspaceRef, () => ({
    save: async () => {
      await view.flush();
      return (await editor.current?.save()) ?? true;
    },
    requestClose: () => requestClose(),
  }));
  const close = () => {
    onClose?.();
    if (caseId) void client.invalidate("commercial.cases.list");
    void client.invalidate(
      caseId ? "commercial.cases.get" : "projects.files.list",
    );
  };
  const requestClose = async () => {
    await view.flush();
    if (!dirty || (await editor.current?.save())) close();
    else setDiscard(true);
  };
  const [planning, showPlanning] = useState(false);
  const workflow = derivationContext?.case;
  const terms =
    workflow && phase && ["84", "85", "87", "89"].includes(phase)
      ? paymentText(workflow)
      : undefined;
  const workflowProjectId = workflow?.projectId ?? projectId;
  const contract =
    workflow &&
    ["offer", "variation", "alternative"].includes(workflow.kind) &&
    ["draft", "sent", "accepted"].includes(workflow.status)
      ? workflow
      : undefined;
  const pricedScope =
    phase === "84" || phase === "85" || phase === "86" || phase === "87";
  const deriveKinds = (): DerivationKind[] => {
    if (!session || !permissions.canDo("manage:projects")) return [];
    if (phase === "31")
      return workflow?.kind === "measurement" && workflow.parentCaseId
        ? ["invoice"]
        : [];
    if (phase === "94")
      return workflow?.kind === "procurement" &&
        workflow.status === "requested" &&
        onDeriveInCase
        ? ["purchaseOrder"]
        : [];
    if (
      !pricedScope &&
      phase !== "80" &&
      phase !== "81" &&
      phase !== "82" &&
      phase !== "83" &&
      phase !== "52"
    )
      return [];
    const kinds: DerivationKind[] = ["offer"];
    if (phase !== "83") kinds.push("inquiry");
    if (pricedScope && (contract || projectId)) kinds.push("invoice");
    if (
      (projectId || (contract && onDeriveInCase)) &&
      (phase === "84" || phase === "85" || phase === "86") &&
      !derivationContext?.documents.some(
        (doc) => doc.purpose === "confirmation",
      )
    ) {
      kinds.push("confirmation");
    }
    if (
      contract &&
      contract.kind !== "alternative" &&
      onDeriveInCase &&
      (phase === "83" || phase === "84" || phase === "86")
    )
      kinds.push("alternative");
    const scopeWorkflow =
      contract ||
      !workflow ||
      (["inquiry", "calculation", "subcontract"].includes(workflow.kind) &&
        workflow.status !== "cancelled");
    if (scopeWorkflow && (workflowProjectId || workflow)) {
      kinds.push("measurement");
      if (phase !== "52") kinds.push("calculation");
      kinds.push("procurement");
      if (contract) kinds.push("subcontract");
    }
    return kinds;
  };
  const groups: { label: string; kinds: DerivationKind[] }[] = [
    {
      label: uiText("Auftrag und Abrechnung", "Contract and billing"),
      kinds: ["confirmation", "measurement", "invoice"],
    },
    {
      label: uiText("Angebotsvarianten und LV", "Offers and scope"),
      kinds: ["offer", "alternative", "inquiry"],
    },
    {
      label: uiText("Kalkulation und Einkauf", "Costing and purchasing"),
      kinds: ["calculation", "procurement", "subcontract", "purchaseOrder"],
    },
  ];
  const allowed = deriveKinds();
  const derivationKinds = groups.flatMap((group) =>
    group.kinds.filter((kind) => allowed.includes(kind)),
  );
  const hints: Record<DerivationKind, string> = {
    confirmation: uiText(
      "Übernimmt die beauftragten Leistungen und Vertragspreise.",
      "Uses the contracted items and prices.",
    ),
    invoice:
      phase === "31"
        ? uiText(
            "Die Rechnung verwendet die Mengen des freigegebenen Aufmaßes und die Vertragspreise.",
            "Uses approved measurements and contract prices.",
          )
        : uiText(
            "Mengen und Preise dienen als Grundlage für eine Rechnung, Abschlags- oder Schlussrechnung.",
            "Use quantities and prices for an invoice, progress invoice or final invoice.",
          ),
    measurement: uiText(
      "Übernimmt die Positionen zum Erfassen der ausgeführten Mengen.",
      "Uses the items to record measured quantities.",
    ),
    inquiry: uiText(
      "Übernimmt die Leistungsbeschreibung ohne Verkaufspreise.",
      "Copies the scope without sales prices.",
    ),
    alternative: uiText(
      "Erzeugt eine gesondert bearbeitbare Angebotsvariante.",
      "Creates an independently editable alternative.",
    ),
    offer: uiText(
      "Die Positionen werden in ein eigenständiges Angebot übernommen.",
      "Copies items into an independent offer.",
    ),
    calculation: uiText(
      "Übernimmt die Positionen für die Kostenansätze.",
      "Uses the items for cost components.",
    ),
    procurement: uiText(
      "Fragt Einkaufspreise ohne Offenlegung der Verkaufspreise an.",
      "Requests purchase prices without disclosing sales prices.",
    ),
    subcontract: uiText(
      "Übernimmt ausgewählte Leistungen zur Weitervergabe.",
      "Uses selected items for subcontracting.",
    ),
    purchaseOrder: uiText(
      "Übernimmt die Lieferantenpreise für die Bestellung.",
      "Uses supplier prices for the purchase order.",
    ),
  };
  const derivedDocuments =
    derivationContext?.derivedDocuments?.filter(
      (doc) => doc.sourceDocumentId === documentId,
    ) ?? [];
  const refreshDerivations = async () => {
    if (!caseId) return;
    const [detail] = await client.query(
      "commercial.cases.get",
      { id: caseId },
      { strategy: "network-only" },
    );
    if (detail) onCaseRef.current?.(detail);
  };
  const startDerivation = async (kind: DerivationKind) => {
    if (deriving) return;
    setDeriving(true);
    setDerivationError("");
    try {
      await view.flush();
      if (!(await editor.current?.save())) throw new Error("save-failed");
      const current = await loadCurrent();
      const source = {
        ...current,
        documentId,
        sourceProjectFileId: fileId,
      };
      const caseSource =
        caseId && documentId
          ? {
              caseId,
              documentId,
              version: current.version,
              fileName: current.fileName,
            }
          : undefined;
      if (kind === "offer") {
        setDerivation({ kind, source });
      } else if (projectId && (kind === "invoice" || kind === "confirmation")) {
        const sourcePhase = new GaebDocument(current.xml, current.fileName)
          .phase;
        if (
          sourcePhase !== "84" &&
          sourcePhase !== "85" &&
          sourcePhase !== "86" &&
          sourcePhase !== "87"
        )
          throw new Error("workflow-reference-required");
        setDerivation({
          kind: "adopt",
          target: kind,
          projectId,
          source: {
            xml: current.xml,
            name: current.fileName.replace(/\.[dp](84|85|86|87)$/i, ".x$1"),
            phase: sourcePhase,
            referenceXml: current.referenceXml ?? undefined,
            sourceProjectFileId: fileId,
            version: current.version,
          },
        });
      } else if (
        kind === "confirmation" ||
        kind === "alternative" ||
        kind === "purchaseOrder"
      ) {
        if (!documentId || !onDeriveInCase)
          throw new Error("workflow-reference-required");
        await onDeriveInCase(kind, documentId, current.version);
      } else if (kind !== "invoice") {
        setDerivation({
          kind,
          projectId: workflowProjectId,
          projectTitle: workflow?.projectTitle ?? undefined,
          parent: caseSource,
          source,
        });
      } else if (phase === "31" && workflow?.parentCaseId && caseSource) {
        const [parent, error] = await client.query(
          "commercial.cases.get",
          { id: workflow.parentCaseId },
          {
            strategy: "network-only",
          },
        );
        if (error || !parent) throw error ?? new Error("load-failed");
        if (
          workflow.status !== "approved" ||
          !["offer", "variation", "alternative"].includes(parent.case.kind)
        )
          throw new Error("workflow-measurement-approval");
        setDerivation({
          kind,
          projectId: parent.case.projectId ?? undefined,
          source: { caseId: parent.case.id, fileName: parent.case.title },
          measurement: caseSource,
          pendingContract:
            parent.case.status !== "accepted" || !parent.case.projectId,
        });
      } else if (contract && caseSource) {
        setDerivation({
          kind,
          projectId: workflowProjectId,
          source: caseSource,
          pendingContract: contract.status !== "accepted" || !workflowProjectId,
        });
      } else {
        throw new Error("workflow-reference-required");
      }
    } catch (error) {
      setDerivationError(commercialError(error));
    } finally {
      setDeriving(false);
    }
  };
  const content = failure ? (
    <div className="gaeb-empty" role="alert">
      <p>{failure}</p>
      <Button onClick={() => setRetry((value) => value + 1)}>
        {uiText("Erneut versuchen", "Try again")}
      </Button>
    </div>
  ) : session && view.preferences ? (
    <GaebEditor
      stage={workflow ? statusLabel(workflow.status) : undefined}
      saveRevision={
        caseId && documentId && permissions.canDo("manage:projects")
          ? async () => {
              if (!(await editor.current?.save()))
                throw new Error("save-failed");
              const version = latest.current?.version;
              if (!version) throw new Error("load-failed");
              const [, error] = await client.mutate(
                "commercial.documents.snapshot",
                { caseId, id: documentId, version },
              );
              if (error) throw error;
            }
          : undefined
      }
      comparisonSources={
        caseId && documentId
          ? async () => {
              const [versions, error] = await client.query(
                "commercial.documents.revisions",
                { caseId, id: documentId },
                { strategy: "network-only" },
              );
              if (error) throw error;
              return [
                ...(derivationContext?.documents ?? [])
                  .filter((doc) => doc.id !== documentId)
                  .map((doc) => ({
                    label: [doc.fileName, doc.partnerName]
                      .filter(Boolean)
                      .join(" · "),
                    load: async () =>
                      (await loadCommercialDocument(caseId, doc.id)).xml,
                  })),
                ...(versions ?? []).map((row) => ({
                  label:
                    uiText("Version", "Version") +
                    " " +
                    String(row.version) +
                    " · " +
                    new Date(row.createdAt).toLocaleString(editorLocale),
                  load: async () => {
                    const [xml, error] = await client.query(
                      "commercial.documents.revision",
                      { caseId, id: documentId, version: row.version },
                      { strategy: "network-only" },
                    );
                    if (!xml || error) throw error ?? new Error("load-failed");
                    return xml;
                  },
                })),
              ];
            }
          : undefined
      }
      actualCosts={
        workflowProjectId &&
        permissions.canDo("view:projects") &&
        (!workflow || workflow.currency === "EUR")
          ? async () => {
              const [data, error] = await client.query(
                "projects.costs.get",
                { projectId: workflowProjectId },
                { strategy: "network-only" },
              );
              if (!data || error) throw error ?? new Error("load-failed");
              return data.totalCosts.overall.toFixed(2);
            }
          : undefined
      }
      searchPositions={async (query) => {
        const [result, error] = await client.query(
          "gaeb.positions.search",
          { query },
          { strategy: "network-only" },
        );
        if (error || !result)
          throw error ?? new Error("position-search-failed");
        return result;
      }}
      key={`${caseId ?? projectId}:${documentId ?? fileId}`}
      xml={session.xml}
      viewPreferences={view.preferences}
      onViewPreferencesChange={view.change}
      onPrint={async (xml, reference) => {
        const { exportGaebPdf } = await import("~/lib/gaebPrint");
        await exportGaebPdf(
          xml,
          session.fileName,
          locale === "de" ? "de" : "en",
          reference,
          { projectTitle, documentKind, paymentTerms: terms },
        );
      }}
      loadEInvoiceRecipient={
        customerId && permissions.canDo("view:customers")
          ? async () => {
              const [customer, error] = await client.query("customers.get", {
                id: customerId,
              });
              if (error || !customer) throw error ?? new Error("load-failed");
              return {
                reference: customer.leitwegId ?? undefined,
                email:
                  customer.emailAddresses.length === 1
                    ? customer.emailAddresses[0]?.email
                    : undefined,
              };
            }
          : undefined
      }
      invoiceDueDate={invoiceDueDate}
      paymentTerms={terms}
      fileActions={fileActions}
      workflowTools={{
        ...workflowTools,
        additional:
          workflow &&
          phase &&
          ["84", "85", "86", "87", "89", "93", "94", "96", "97"].includes(
            phase,
          ) ? (
            <div className="gaeb-stack">
              <EditorIconButton
                showLabel
                icon={Calendar}
                label={
                  tradeCase(workflow)
                    ? uiText("Lieferung und Fristen", "Delivery and deadlines")
                    : uiText(
                        "Fristen und Zahlungsbedingungen",
                        "Deadlines and payment terms",
                      )
                }
                caption={
                  tradeCase(workflow)
                    ? uiText("Lieferung", "Delivery")
                    : uiText("Fristen und Zahlung", "Terms and dates")
                }
                onClick={() => showPlanning(true)}
              />
              {contract?.status === "accepted" &&
                contract.projectId &&
                ["86", "87", "84", "85"].includes(phase) && (
                  <CommercialProgress contract={contract} xml={session.xml} />
                )}
            </div>
          ) : undefined,
        documents: derivedDocuments.length ? (
          <>
            {workflowTools?.documents}
            <MyDropdown
              size="sm"
              icon={Icons.DocumentAdd}
              label={uiText("Abgeleitete Dateien", "Derived files")}
              items={derivedDocuments.map((doc) => ({
                label: doc.fileName,
                onClick: () =>
                  showCommercialWorkspace(modals, doc.caseId, {
                    initialDocumentId: doc.id,
                  }),
              }))}
            />
          </>
        ) : (
          workflowTools?.documents
        ),
      }}
      plannedActions={
        phase && permissions.canDo("manage:projects") ? (
          <GaebPlannedActions phase={phase} />
        ) : undefined
      }
      derivationActions={
        derivationKinds.length ? (
          <MyDropdown
            ribbon
            icon={FlowBranch}
            label={uiText("Ableiten", "Derive")}
            items={derivationKinds.map((kind) => {
              const [phase, de, en] = derivationMenuEntries[kind];
              const label = uiText(de, en);
              const extension = `x${phase}`;
              return {
                label,
                "aria-label": `${extension} ${label}`,
                group: groups.find((g) => g.kinds.includes(kind))?.label,
                hint:
                  (workflow?.reference ?? session.fileName) +
                  " · " +
                  hints[kind],
                leading: (
                  <code
                    className="gaeb-derivation-extension"
                    data-gaeb-accent={gaebPhaseAccent(phase)}
                    aria-hidden
                  >
                    {extension}
                  </code>
                ),
                disabled:
                  deriving || (kind === "confirmation" && confirmationBlocked),
                onClick: () => void startDerivation(kind),
              };
            })}
          />
        ) : undefined
      }
      workflowNotice={
        <>
          {workflowNotice}
          {derivationError && (
            <MyCallout
              kind="error"
              title={uiText("Ableiten fehlgeschlagen", "Derivation failed")}
            >
              {derivationError}
            </MyCallout>
          )}
          {view.error && (
            <MyCallout
              kind="warning"
              title={uiText("Ansichtseinstellungen", "View preferences")}
            >
              {view.error}
              <Button
                kind="ghost"
                size="sm"
                onClick={() => {
                  void view.flush();
                  view.reload();
                }}
              >
                {uiText("Erneut versuchen", "Try again")}
              </Button>
            </MyCallout>
          )}
        </>
      }
      referenceXml={referenceXml}
      documentTitle={documentTitle}
      projectTitle={projectTitle}
      headingLabel={
        documentKind === "variation" && phase === "84"
          ? uiText("Nachtragsangebot", "Variation offer")
          : undefined
      }
      onDocumentPhase={setDocumentPhase}
      fileName={session.fileName}
      accent={accent}
      canEdit={canEdit && editable !== false}
      locale={editorLocale}
      onSave={save}
      onSaveError={(error, stage) => {
        void reportClientError({
          level:
            stage === "drafts" || stage === "validation" ? "warning" : "error",
          source: "gaeb.autosave",
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
          metadata: {
            stage,
            caseId,
            documentId,
            projectId,
            fileId,
            version: String(latest.current?.version),
            versionType: typeof latest.current?.version,
          },
        });
      }}
      onDirtyChange={setDirty}
      editorRef={editor}
      remoteXml={remoteXml}
      collaborators={collaborators}
      sharedFields={sharedFields}
      onLiveSelection={(selection) => live.current?.selection(selection)}
      connectionStatus={connectionStatus}
      onActiveField={(field) => live.current?.field(field)}
      recoveryKey={
        session.recoveryScope
          ? `${session.recoveryScope}:${caseId ?? projectId}:${documentId ?? fileId}`
          : undefined
      }
    />
  ) : (
    <Loading
      className="commercial-editor-loading"
      active
      description={uiText("Dokument wird geöffnet …", "Opening document …")}
    />
  );
  return (
    <>
      {frame ? (
        content
      ) : (
        <Modal
          open
          passiveModal
          modalHeading={
            dialogTitle ??
            (phase
              ? gaebDocumentName(phase, editorLocale)
              : uiText("GAEB-Dokument", "GAEB document"))
          }
          modalLabel={dialogLabel ?? fileName}
          closeButtonLabel={uiText("Schließen", "Close")}
          onRequestClose={() => void requestClose()}
          edgeToEdge
          data-fullheight="true"
          data-fullwidth="true"
          data-gaeb-accent={accent}
          className="project-files-office-modal commercial-editor-modal"
        >
          {content}
        </Modal>
      )}
      {planning && workflow && (
        <CommercialPlanningDialog
          row={workflow}
          onClose={() => showPlanning(false)}
          onSaved={() => void refreshDerivations()}
        />
      )}
      {derivation && (
        <CommercialDerivationDialog
          derivation={derivation}
          onClose={() => setDerivation(undefined)}
          onCreated={() => void refreshDerivations()}
        />
      )}
      <Modal
        open={discard}
        passiveModal
        modalHeading={uiText(
          "Speichern noch nicht abgeschlossen",
          "Saving has not completed",
        )}
        onRequestClose={() => setDiscard(false)}
        closeButtonLabel={uiText("Schließen", "Close")}
      >
        <p>
          {uiText(
            "Deine Änderungen konnten noch nicht automatisch gespeichert werden. Du kannst weiterarbeiten und es wird erneut versucht.",
            "Your changes could not be saved automatically yet. You can continue editing while autosave retries.",
          )}
        </p>
        <div className="flex flex-wrap justify-end gap-2 pt-4">
          <Button kind="ghost" onClick={() => setDiscard(false)}>
            {uiText("Weiter bearbeiten", "Continue editing")}
          </Button>
          <Button kind="danger" onClick={close}>
            {uiText("Verwerfen", "Discard")}
          </Button>
        </div>
      </Modal>
    </>
  );
}
