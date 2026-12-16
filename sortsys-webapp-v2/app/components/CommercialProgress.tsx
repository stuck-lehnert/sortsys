import { useState } from "react";
import TaskView from "@carbon/icons-react/es/TaskView";
import {
  EditorIconButton,
  GaebDocument,
  decimal,
  decimalString,
} from "@sortsys/gaeb";
import { Button, Modal } from "@sortsys/react-components";
import { useSessionInfo } from "~/hooks/useSessionInfo";
import { useMyModals } from "~/hooks/useMyModals";
import { showCommercialWorkspace } from "~/modals/commercial";
import {
  commercialError,
  loadCommercialDocument,
  statusLabel,
  type CommercialCase,
} from "~/lib/commercial";
import { client } from "~/lib/client";
import { uiText } from "~/lib/i18n";
import { CommercialCreateForm } from "./CommercialCreateForm";

async function progress(contract: CommercialCase, xml: string) {
  const cases: CommercialCase[] = [];
  for (let offset = 0; ; offset += 100) {
    const [page, error] = await client.query(
      "commercial.cases.list",
      { projectId: contract.projectId, limit: 100n, offset: BigInt(offset) },
      { strategy: "network-only" },
    );
    if (error || !page) throw error ?? new Error("load-failed");
    cases.push(...page.filter((c) => c.parentCaseId === contract.id));
    if (page.length < 100) break;
  }
  const doc = new GaebDocument(xml, "contract.xml");
  const rows = doc.items
    .filter((r) => doc.isBillableItem(r.element))
    .map((item) => ({
      key: item.key,
      oz: item.oz,
      title: item.title,
      unit: doc.value(item.element, "QU"),
      agreed: doc.quantity(item) ? decimal(doc.quantity(item), 3) : null,
      measured: 0n,
      billed: 0n,
    }));
  const items = new Map(rows.map((row) => [row.key, row]));
  const issued = cases.filter(
    (c) =>
      c.kind.endsWith("invoice") &&
      ["sent", "partially_paid", "paid"].includes(c.status),
  );
  // Final accounts contain the cumulative work. Their deductions are monetary.
  const final = issued.find((c) => c.kind === "final_invoice");
  const measurements = cases.filter(
    (c) => c.kind === "measurement" && c.status === "approved",
  );
  const skipped = new Set<string>();
  for (const child of [...measurements, ...(final ? [final] : issued)]) {
    const [detail, failure] = await client.query(
      "commercial.cases.get",
      { id: child.id },
      { strategy: "network-only" },
    );
    if (!detail || failure) throw failure ?? new Error("load-failed");
    const measured = child.kind === "measurement";
    const file = detail.documents.find(
      (d) => d.purpose === (measured ? "measurement" : "invoice"),
    );
    if (!file || detail.invoice?.basis === "lump_sum") {
      skipped.add(child.reference);
      continue;
    }
    const source = await loadCommercialDocument(child.id, file.id);
    const model = new GaebDocument(source.xml, source.fileName);
    for (const entry of model.items) {
      const row = items.get(entry.key);
      const unit = model.value(entry.element, "QU");
      if (
        !row ||
        !entry.element.hasAttribute("ID") ||
        (unit && row.unit && row.unit !== unit)
      ) {
        skipped.add(child.reference);
        continue;
      }
      row[measured ? "measured" : "billed"] += decimal(
        model.quantity(entry),
        3,
      );
    }
  }
  return {
    rows,
    skipped: [...skipped],
    variations: cases.filter((c) => c.kind === "variation"),
  };
}

export function CommercialProgress({
  contract,
  xml,
}: {
  contract: CommercialCase;
  xml: string;
}) {
  const modals = useMyModals();
  const manage = useSessionInfo().canDo("manage:projects");
  const [data, setData] = useState<Awaited<ReturnType<typeof progress>>>();
  const [open, show] = useState(false);
  const [variation, create] = useState(false);
  const [remaining, filter] = useState(false);
  const [error, setError] = useState("");
  const load = async () => {
    show(true);
    setError("");
    setData(undefined);
    try {
      setData(await progress(contract, xml));
    } catch (e) {
      setError(commercialError(e));
    }
  };
  const format = (n: bigint) =>
    uiText(decimalString(n, 3).replace(".", ","), decimalString(n, 3));
  const label = uiText("Ausführungsstand", "Work progress");
  const visible = data?.rows.filter(
    (r) =>
      !remaining ||
      r.agreed === null ||
      r.measured < r.agreed ||
      r.billed < r.agreed,
  );
  const view = (id: string) => {
    show(false);
    create(false);
    showCommercialWorkspace(modals, id);
  };
  return (
    <>
      <EditorIconButton
        showLabel
        icon={TaskView}
        label={label}
        onClick={() => void load()}
      />
      {open && (
        <Modal
          open
          passiveModal
          modalHeading={variation ? uiText("Nachtrag", "Variation") : label}
          modalLabel={contract.reference}
          closeButtonLabel={uiText("Schließen", "Close")}
          onRequestClose={() => {
            show(false);
            create(false);
          }}
        >
          {variation ? (
            <CommercialCreateForm
              kind="variation"
              projectId={contract.projectId!}
              parentCaseId={contract.id}
              projectTitle={contract.projectTitle ?? undefined}
              hideHeading
              onCreated={view}
            />
          ) : (
            <div className="flex flex-col gap-3">
              {error ? (
                <p role="alert">
                  {error}{" "}
                  <Button size="sm" onClick={() => void load()}>
                    {uiText("Erneut versuchen", "Retry")}
                  </Button>
                </p>
              ) : !data ? (
                <p role="status">
                  {uiText("Belege werden geladen …", "Loading documents…")}
                </p>
              ) : (
                <>
                  <p className="text-sm">
                    {uiText(
                      "Die Mengen stammen aus freigegebenen Aufmaßen und ausgestellten Rechnungen. Eine Schlussrechnung ersetzt die Abschläge im Mengenvergleich.",
                      "Quantities use approved measurements and issued invoices. A final invoice supersedes progress invoices for this comparison.",
                    )}
                  </p>
                  {!!data.skipped.length && (
                    <p role="status">
                      {uiText(
                        "Pauschalen oder nicht zuordenbare Positionen fehlen in der Auswertung.",
                        "Lump sums or unmatched items are excluded.",
                      )}{" "}
                      {data.skipped.join(", ")}
                    </p>
                  )}
                  <label>
                    <input
                      type="checkbox"
                      checked={remaining}
                      onChange={(event) => filter(event.target.checked)}
                    />{" "}
                    {uiText("Nur offene Leistungen", "Only outstanding work")}
                  </label>
                  <div
                    className="max-h-[45vh] overflow-auto"
                    role="region"
                    aria-label={label}
                    tabIndex={0}
                  >
                    <table className="w-full text-right text-sm tabular-nums">
                      <thead>
                        <tr>
                          {[
                            uiText("Position", "Item"),
                            uiText("Auftrag", "Ordered"),
                            uiText("Aufmaß", "Measured"),
                            uiText("Abgerechnet", "Billed"),
                            uiText(
                              "Auftrag minus Aufmaß",
                              "Ordered minus measured",
                            ),
                            uiText(
                              "Aufmaß minus Rechnung",
                              "Measured minus billed",
                            ),
                          ].map((s) => (
                            <th key={s} className="p-2">
                              {s}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {visible?.map((r) => (
                          <tr key={r.key} className="border-t border-default">
                            <th className="p-2 text-left">
                              {r.oz} {r.title} {r.unit}
                            </th>
                            {[
                              r.agreed,
                              r.measured,
                              r.billed,
                              r.agreed === null ? null : r.agreed - r.measured,
                              r.measured - r.billed,
                            ].map((n, i) => (
                              <td key={i} className="p-2">
                                {n === null ? "—" : format(n)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {!visible?.length && (
                      <p>
                        {uiText(
                          "Keine passenden Positionen",
                          "No matching items",
                        )}
                      </p>
                    )}
                  </div>
                  {data.variations.map((row) => (
                    <Button
                      key={row.id}
                      kind="ghost"
                      onClick={() => view(row.id)}
                    >
                      {row.reference} · {row.title} · {statusLabel(row.status)}
                    </Button>
                  ))}
                  {manage && contract.status === "accepted" && (
                    <Button onClick={() => create(true)}>
                      {uiText("Nachtrag anlegen", "New variation")}
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
        </Modal>
      )}
    </>
  );
}
