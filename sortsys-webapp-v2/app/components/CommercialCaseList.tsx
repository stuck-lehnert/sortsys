import { CommercialPlanningDialog } from "./CommercialPlanningDialog";
import { useEffect, useRef, useState } from "react";
import { useMyModals } from "~/hooks/useMyModals";
import { showCommercialWorkspace } from "~/modals/commercial";
import {
  Button,
  Select,
  SelectItem,
  TextInput,
} from "@sortsys/react-components";
import { client } from "~/lib/client";
import { uiText } from "~/lib/i18n";
import {
  commercialError,
  kindLabel,
  money,
  statusLabel,
  type CommercialCase,
  type CommercialKind,
} from "~/lib/commercial";
import { MyTable } from "~/components/MyTable";
import { MyCallout } from "~/components/MyCallout";

function nextStep(row: CommercialCase) {
  if (row.status === "sent")
    return uiText("Entscheidung erfassen", "Record decision");
  if (row.status === "accepted")
    return uiText("Auftrag öffnen", "Open contract");
  if (row.status === "draft")
    return uiText("Weiter bearbeiten", "Continue editing");
  return uiText("Ansehen", "View");
}

function projectTree(rows: CommercialCase[], closed: Set<string>) {
  const ids = new Set(rows.map((r) => r.id));
  const groups = new Map<string, CommercialCase[]>();
  for (const row of rows) {
    const parent =
      row.parentCaseId && ids.has(row.parentCaseId) ? row.parentCaseId : "";
    if (!groups.has(parent)) groups.set(parent, []);
    groups.get(parent)!.push(row);
  }
  const tree: CommercialCase[] = [];
  const depth = new Map<string, number>();
  const visit = (parent: string, n: number, hidden: boolean) => {
    for (const row of groups.get(parent) ?? []) {
      if (depth.has(row.id)) continue;
      depth.set(row.id, n);
      if (!hidden) tree.push(row);
      visit(row.id, n + 1, hidden || closed.has(row.id));
    }
  };
  visit("", 0, false);
  return { tree, depth, groups };
}
export function CommercialCaseList({
  projectId,
  kind,
  refresh = 0,
}: {
  projectId?: string;
  kind?: CommercialKind;
  refresh?: number;
}) {
  const modals = useMyModals();
  const [planning, plan] = useState<CommercialCase>();
  const [closed, collapse] = useState(new Set<string>());
  const [revision, setRevision] = useState(0);
  const [rows, setRows] = useState<CommercialCase[]>([]);
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(true);
  const [more, setMore] = useState(false);
  const [error, setError] = useState("");
  const generation = useRef(0);
  const previousFilter = useRef<string | undefined>(undefined);
  const filterKey = JSON.stringify([projectId, kind, search, status]);
  const load = async (offset: number, epoch: number, count = 50) => {
    setBusy(true);
    setError("");
    const pages = await Promise.all(
      Array.from({ length: Math.ceil(count / 50) }, (_, index) =>
        client.query(
          "commercial.cases.list",
          {
            projectId: projectId ?? null,
            kind: kind === "offer" && !projectId ? "sales" : (kind ?? null),
            status: status || null,
            search: search.trim() || null,
            limit: 50n,
            offset: BigInt(offset + index * 50),
          },
          { strategy: "network-only" },
        ),
      ),
    );
    if (epoch !== generation.current) return;
    const error = pages.find(([, error]) => error)?.[1];
    if (error) setError(commercialError(error));
    else {
      const values = pages.flatMap(([values]) => values ?? []);
      setRows((previous) => (offset ? [...previous, ...values] : values));
      setMore(pages.at(-1)?.[0]?.length === 50);
    }
    setBusy(false);
  };
  useEffect(() => {
    const epoch = ++generation.current;
    setBusy(true);
    const sameFilter = previousFilter.current === filterKey;
    previousFilter.current = filterKey;
    if (!sameFilter) setRows([]);
    const timer = setTimeout(
      () => void load(0, epoch, sameFilter ? Math.max(50, rows.length) : 50),
      150,
    );
    return () => {
      clearTimeout(timer);
      generation.current++;
    };
  }, [projectId, kind, search, status, refresh, revision]);
  const { tree, depth, groups } = projectTree(rows, closed);
  const open = (row: CommercialCase) =>
    showCommercialWorkspace(modals, row.id, {
      onClosed: () => setRevision((value) => value + 1),
    });
  const today = new Date();
  const localDay = new Date(today.getTime() - today.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 10);
  return (
    <div
      className="flex min-w-0 flex-col gap-4"
      role="region"
      aria-label={
        kind === "offer"
          ? uiText("Angebotsübersicht", "Offers list")
          : uiText("Vorgangsübersicht", "Workflows list")
      }
      aria-busy={busy}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-48 flex-1">
          <TextInput
            labelText={uiText("Suchen", "Search")}
            value={search}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
              setSearch(event.target.value)
            }
          />
        </div>
        <div className="w-52">
          <Select
            labelText={uiText("Status", "Status")}
            value={status}
            onChange={(event: { target: { value: string } }) =>
              setStatus(event.target.value)
            }
          >
            <SelectItem value="" text={uiText("Alle Status", "All statuses")} />
            {(kind === "offer"
              ? ["draft", "sent", "accepted", "rejected", "cancelled"]
              : [
                  "draft",
                  "sent",
                  "accepted",
                  "requested",
                  "awarded",
                  "confirmed",
                  "submitted",
                  "approved",
                  "partially_paid",
                  "paid",
                  "rejected",
                  "cancelled",
                ]
            ).map((value) => (
              <SelectItem key={value} value={value} text={statusLabel(value)} />
            ))}
          </Select>
        </div>
      </div>
      {error && (
        <MyCallout
          kind="error"
          title={uiText(
            "Vorgänge nicht geladen",
            "Workflows could not be loaded",
          )}
        >
          {error}
          <Button
            kind="ghost"
            onClick={() => void load(rows.length, generation.current)}
          >
            {uiText("Erneut versuchen", "Try again")}
          </Button>
        </MyCallout>
      )}
      {planning && (
        <CommercialPlanningDialog
          row={planning}
          onClose={() => plan(undefined)}
          onSaved={() => setRevision((v) => v + 1)}
        />
      )}
      <MyTable
        rows={projectId ? tree : rows}
        loading={busy && !rows.length}
        emptyMessage={
          kind === "offer"
            ? uiText(
                "Noch keine Angebote. Beginne mit einer Leistungsanfrage oder einem eigenen Angebot.",
                "No offers yet. Start with a work inquiry or your own offer.",
              )
            : uiText(
                "Noch keine Vorgänge zu diesem Auftrag.",
                "No workflows for this contract yet.",
              )
        }
        onRowClick={open}
        columns={[
          ...(kind === "offer"
            ? [
                {
                  label: uiText("Angebotsnummer", "Offer number"),
                  render: (row: CommercialCase) => row.reference,
                  sortKey: (row: CommercialCase) => row.reference,
                },
              ]
            : []),
          {
            label: uiText("Vorgang", "Workflow"),
            render: (row) => (
              <div
                style={{
                  paddingInlineStart: projectId
                    ? Math.min(depth.get(row.id) ?? 0, 5) * 16
                    : 0,
                }}
              >
                {projectId && groups.has(row.id) && (
                  <button
                    type="button"
                    className="me-1 min-h-7 min-w-7"
                    aria-label={
                      uiText("Folgevorgänge", "Child cases") + " · " + row.title
                    }
                    aria-expanded={!closed.has(row.id)}
                    onClick={(e) => {
                      e.stopPropagation();
                      const next = new Set(closed);
                      if (!next.delete(row.id)) next.add(row.id);
                      collapse(next);
                    }}
                  >
                    {closed.has(row.id) ? "▸" : "▾"}
                  </button>
                )}
                <strong>{row.title}</strong>
                <p className="text-xs text-muted">
                  {kind !== "offer" && row.reference + " · "}
                  {kindLabel(row.kind)}
                </p>
              </div>
            ),
            sortKey: projectId ? undefined : (row) => row.title,
          },
          {
            label: uiText("Kunde / Partner", "Customer / partner"),
            render: (row) => row.customerName ?? row.counterpartyName ?? "—",
          },
          {
            label: uiText("Status", "Status"),
            render: (row) => (
              <span className="whitespace-nowrap text-sm">
                {statusLabel(row.status)}
              </span>
            ),
          },
          {
            label: uiText("Netto", "Net"),
            render: (row) => money(row.netAmount, row.currency),
            sortKey: projectId
              ? undefined
              : (row) => Number(row.netAmount ?? 0),
          },
          ...(!projectId
            ? [
                {
                  label: uiText("Projekt", "Project"),
                  render: (row: CommercialCase) =>
                    row.projectId
                      ? (row.projectTitle ?? uiText("Zugeordnet", "Linked"))
                      : uiText("Vor Projektbeginn", "Before project start"),
                },
              ]
            : []),
          {
            label: uiText("Fristen", "Deadlines"),
            render: (row) => {
              const dates = [
                [
                  uiText("Wiedervorlage", "Follow-up"),
                  row.planning?.followUpOn,
                ],
                [uiText("Gültig bis", "Valid until"), row.validUntil],
                row.planning?.receivedOn
                  ? [
                      uiText("Wareneingang", "Received"),
                      row.planning.receivedOn,
                    ]
                  : [uiText("Lieferung", "Delivery"), row.planning?.deliveryOn],
              ].filter((entry): entry is string[] => !!entry[1]);
              return (
                <div
                  onClick={(event) => event.stopPropagation()}
                  onKeyDown={(event) => event.stopPropagation()}
                >
                  <Button size="sm" kind="ghost" onClick={() => plan(row)}>
                    {dates.length ? (
                      <span className="grid text-left text-xs">
                        {dates.map(([label, day]) => (
                          <span
                            key={label}
                            className={
                              day <= localDay &&
                              day !== row.planning?.receivedOn
                                ? "font-semibold text-danger"
                                : ""
                            }
                          >
                            {label} · {uiText(day.split("-").reverse().join("."), day)}
                          </span>
                        ))}
                      </span>
                    ) : (
                      uiText("Termine", "Dates")
                    )}
                  </Button>
                </div>
              );
            },
          },
          ...(kind === "offer"
            ? [
                {
                  label: uiText("Nächster Schritt", "Next step"),
                  render: (row: CommercialCase) => (
                    <div
                      onClick={(event) => event.stopPropagation()}
                      onKeyDown={(event) => event.stopPropagation()}
                    >
                      <Button
                        size="sm"
                        kind="secondary"
                        onClick={() => open(row)}
                      >
                        {nextStep(row)}
                      </Button>
                    </div>
                  ),
                },
              ]
            : []),
        ]}
        autoConvertSmallViewport
      />
      {more && (
        <div className="flex justify-center">
          <Button
            kind="secondary"
            loading={busy}
            onClick={() => void load(rows.length, generation.current)}
          >
            {uiText("Mehr anzeigen", "Show more")}
          </Button>
        </div>
      )}
    </div>
  );
}
