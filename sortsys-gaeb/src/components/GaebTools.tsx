import { useEffect, useMemo, useRef, useState } from "react";
import { Input } from "@heroui/react";
import { Button, Modal } from "@sortsys/react-components";
import Pin from "@carbon/icons-react/es/Pin";
import PinFilled from "@carbon/icons-react/es/PinFilled";
import { GaebDocument } from "../core/document";
import { decimal, decimalString, roundedDivide } from "../core/decimal";
import { MAX_GAEB_BYTES, isTradePhase, phaseHasPrices } from "../core/types";
import {
  adjustPrice,
  indexEntries,
  sheetRows,
  type CellChange,
  type PriceOperation,
  type SheetRow,
} from "../core/worksheet";
import { compareGaebPositions } from "../core/workflows";
import { text, errorText, type GaebLocale } from "../messages";
import { EditorIconButton } from "./EditorIconButton";

export type GaebCommand = {
  id: string;
  label: string;
  icon: React.ComponentProps<typeof EditorIconButton>["icon"];
  disabled?: boolean;
  run: () => void;
};
export type ComparisonSource = { label: string; load: () => Promise<string> };
export type ToolMode =
  | "prices"
  | "compare"
  | "commands"
  | "costs"
  | "plans"
  | "number";
export function GaebTools(props: {
  locale: GaebLocale;
  model: GaebDocument;
  rows: SheetRow[];
  mode: ToolMode;
  onClose: () => void;
  checked: Set<string>;
  selected: string;
  editable: boolean;
  onApply: (operation: (model: GaebDocument) => string) => boolean;
  commands: GaebCommand[];
  pinned: string[];
  onPin: (ids: string[]) => void;
  saveRevision?: () => Promise<void>;
  sources?: () => Promise<ComparisonSource[]>;
  referenceXml?: string;
  actualCosts?: () => Promise<string>;
  addAttachment: () => void;
  download: (e: Element) => void;
}) {
  const { mode, locale, model, checked, selected, editable, onClose, pinned } =
    props;
  const t = (de: string, en: string) => text(locale, de, en);
  const priceLabel = (
    price: string | undefined,
    unit: string | undefined,
    currency: string,
  ) => {
    if (!price) return "—";
    return (
      (locale === "de" ? price.replace(".", ",") : price) +
      " " +
      currency +
      (unit ? " / " + unit : "")
    );
  };
  const applyLabel = (count: number) =>
    count === 1
      ? t("1 Preis übernehmen", "Apply 1 price")
      : count
        ? t(`${count} Preise übernehmen`, `Apply ${count} prices`)
        : t("Preise übernehmen", "Apply prices");
  const [search, query] = useState("");
  const [input, update] = useState("5");
  const [operation, choose] = useState<PriceOperation>("markup");
  const [other, compare] = useState<GaebDocument>();
  const [chosen, select] = useState(new Set<string>());
  const [error, report] = useState("");
  const [loading, busy] = useState(false);
  const [changesOnly, toggleChanges] = useState(true);
  const [sources, load] = useState<ComparisonSource[]>([]);
  const [actual, setActual] = useState("");
  const [overhead, setOverhead] = useState("0");
  const [retry, reload] = useState(0);
  const [snapshot, saved] = useState<GaebDocument>();
  const request = useRef(0);
  const headings = {
    prices: t("Preise bearbeiten", "Adjust prices"),
    compare: t("Dokumente vergleichen", "Compare documents"),
    costs: t("Soll-Ist-Vergleich", "Estimated and actual costs"),
    commands: t("Befehle und Schnellzugriff", "Commands and quick access"),
    plans: t("Fotos und Pläne", "Photos and drawings"),
    number: t("Positionen neu nummerieren", "Renumber items"),
  };
  useEffect(() => {
    let active = true;
    const pending =
      mode === "compare" && props.sources
        ? props.sources().then((result) => {
            if (active) load(result);
          })
        : mode === "costs" && props.actualCosts
          ? props.actualCosts().then((result) => {
              if (active) setActual(result);
            })
          : undefined;
    if (pending) {
      busy(true);
      report("");
      pending
        .catch(() => {
          if (active)
            report(
              t("Daten konnten nicht geladen werden.", "Could not load data."),
            );
        })
        .finally(() => {
          if (active) busy(false);
        });
    }
    return () => {
      active = false;
    };
  }, [retry]);
  const read = async (source: ComparisonSource) => {
    const stamp = ++request.current;
    busy(true);
    report("");
    compare(undefined);
    select(new Set());
    try {
      const xml = await source.load();
      if (stamp === request.current)
        compare(new GaebDocument(xml, source.label));
    } catch (e) {
      if (stamp === request.current) report(errorText(locale, e));
    } finally {
      if (stamp === request.current) busy(false);
    }
  };
  const items = props.rows.filter(
    (row) => row.item && (!checked.size || checked.has(row.entry.key)),
  );
  const priceScale = isTradePhase(model.phase) ? 2 : 3;
  const preview = useMemo(() => {
    if (mode !== "prices") return;
    try {
      return {
        edits: items
          .filter(
            (row) =>
              row.billable &&
              !row.locked.UP &&
              (operation === "set" || !row.missingPrice),
          )
          .map((row) => {
            const value = adjustPrice(
              row.values.UP,
              operation,
              input,
              priceScale,
            );
            const issue = model.itemValueError("UP", value);
            if (issue) throw new Error(issue);
            return { key: row.entry.key, name: "UP" as const, value, row };
          }),
      };
    } catch (e) {
      return { error: errorText(locale, e) };
    }
  }, [model, checked, input, operation]);
  const comparison = useMemo(() => {
    if (!other) return;
    const changes = compareGaebPositions(other.source, model.source);
    const match = indexEntries(other.items, model.items);
    const lines = sheetRows(other).filter((r) => r.item);
    const lookup = new Map(lines.map((row) => [row.entry.key, row]));
    const compatible =
      editable &&
      other.currency === model.currency &&
      !other.hasComplexPricing() &&
      phaseHasPrices(other.phase) &&
      phaseHasPrices(model.phase) &&
      !model.hasComplexPricing();
    const pairs = items.map((row) => {
      const found = match(row.entry),
        source = found && lookup.get(found.key);
      const transferable =
        compatible &&
        source &&
        !source.missingPrice &&
        source.billable &&
        row.billable &&
        !!source.values.UP &&
        !!source.values.QU &&
        source.values.QU === row.values.QU &&
        (!row.title || !source.title || row.title === source.title) &&
        (model.value(row.entry.element, "PriceBasis") || "1") ===
          (other.value(source.entry.element, "PriceBasis") || "1") &&
        !model.itemValueError("UP", source.values.UP);
      return { row, source, transferable };
    });
    return { changes, pairs, compatible };
  }, [model, other, checked, editable]);
  const transfer: CellChange[] =
    comparison?.pairs.flatMap(({ row, source, transferable }) =>
      transferable && source && chosen.has(row.entry.key)
        ? [{ key: row.entry.key, name: "UP", value: source.values.UP }]
        : [],
    ) ?? [];
  const apply = (operation: (doc: GaebDocument) => string) => {
    try {
      if (
        props.onApply((doc) => {
          if (doc.source !== model.source) throw new Error("hierarchy-stale");
          return operation(doc);
        })
      )
        onClose();
      else
        report(
          t(
            "Änderung nicht übernommen. Bitte die Eingaben prüfen.",
            "Could not apply. Check the input.",
          ),
        );
    } catch (error) {
      report(errorText(locale, error));
    }
  };
  const results = props.commands.filter((cmd) =>
    cmd.label.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  const execute = (cmd?: GaebCommand) => {
    if (cmd && !cmd.disabled) {
      onClose();
      requestAnimationFrame(cmd.run);
    }
  };
  const money = (n: bigint) =>
    (locale === "de"
      ? decimalString(n, 2).replace(".", ",")
      : decimalString(n, 2)) +
    " " +
    model.currency;
  const costs = () => {
    try {
      let revenue = 0n,
        direct = 0n;
      for (const row of props.rows.filter((r) => r.item && r.billable)) {
        if (row.amount === null) throw new Error("invalid-decimal");
        revenue += row.amount;
        const qty = decimal(row.values.Qty, 3);
        for (const entry of model.costApproaches(row.entry)) {
          if (model.value(entry, "Performance"))
            return (
              <p>
                {t(
                  "Ansätze mit Leistungsfaktor erfordern eine Einzelprüfung.",
                  "Review components with performance factors separately.",
                )}
              </p>
            );
          direct += roundedDivide(
            qty *
              decimal(model.value(entry, "CostApproachQty") || "1", 3) *
              decimal(model.value(entry, "Value"), 3),
            10000000n,
          );
        }
      }
      const rate = decimal(overhead, 2);
      if (rate < 0n) throw new Error("invalid-decimal");
      const indirect = roundedDivide(direct * rate, 10000n);
      return (
        <dl>
          {[
            [t("Positionssumme", "Item subtotal"), revenue],
            [
              t("Einzelkosten aus Ansätzen", "Direct costs from components"),
              direct,
            ],
            [t("Deckungsbeitrag", "Contribution margin"), revenue - direct],
            [t("Gemeinkosten", "Overheads"), indirect],
            [t("Sollkosten", "Planned costs"), direct + indirect],
            ...(actual
              ? [
                  [
                    t("Ist minus Soll", "Actual minus planned"),
                    decimal(actual, 2) - direct - indirect,
                  ],
                ]
              : []),
          ].map(([label, n]) => (
            <div key={String(label)}>
              <dt>{label}</dt>
              <dd>{money(n as bigint)}</dd>
            </div>
          ))}
        </dl>
      );
    } catch {
      return (
        <p role="alert">
          {t(
            "Bitte Mengen, Preise, Kostenansätze und Eingaben prüfen.",
            "Check quantities, prices, cost components and input.",
          )}
        </p>
      );
    }
  };
  return (
    <Modal
      open
      passiveModal
      modalHeading={headings[mode]}
      closeButtonLabel={t("Schließen", "Close")}
      onRequestClose={onClose}
    >
      <div className="gaeb-tools">
        {loading && (
          <p role="status">{t("Daten werden geladen …", "Loading…")}</p>
        )}
        {error && (
          <p role="alert">
            {error}{" "}
            <Button size="sm" kind="ghost" onClick={() => reload((v) => v + 1)}>
              {t("Erneut laden", "Reload")}
            </Button>
          </p>
        )}
        {mode === "commands" && (
          <>
            <Input
              autoFocus
              aria-label={t("Befehl suchen", "Find command")}
              placeholder={t("Befehl suchen", "Find command")}
              value={search}
              onChange={(e) => query(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter")
                  execute(results.find((c) => !c.disabled));
              }}
            />
            {!results.length && (
              <p>{t("Kein passender Befehl", "No matching command")}</p>
            )}
            {results.map((cmd) => {
              const saved = pinned.includes(cmd.id);
              return (
                <div key={cmd.id} className="gaeb-command">
                  <Button
                    size="sm"
                    kind="ghost"
                    disabled={cmd.disabled}
                    onClick={() => execute(cmd)}
                  >
                    <cmd.icon size={16} aria-hidden />
                    {cmd.label}
                  </Button>
                  <EditorIconButton
                    label={
                      (saved ? t("Lösen", "Unpin") : t("Anheften", "Pin")) +
                      " · " +
                      cmd.label
                    }
                    icon={saved ? PinFilled : Pin}
                    aria-pressed={saved}
                    disabled={!saved && pinned.length >= 8}
                    onClick={() =>
                      props.onPin(
                        saved
                          ? pinned.filter((id) => id !== cmd.id)
                          : [...pinned, cmd.id],
                      )
                    }
                  />
                </div>
              );
            })}
          </>
        )}
        {mode === "number" && (
          <>
            <p>
              {t(
                "Die Positionen und Titel werden je Gliederungsebene in ihrer aktuellen Reihenfolge neu nummeriert. Verknüpfte Dateien behalten ihre Nummern.",
                "Renumber items and headings in their current order at each level. Linked files keep their numbers.",
              )}
            </p>
            <Button onClick={() => apply((doc) => doc.renumberItems())}>
              {headings.number}
            </Button>
          </>
        )}
        {mode === "prices" && (
          <>
            <p>
              {checked.size
                ? t("Für die ausgewählten Positionen", "For selected items")
                : t(
                    "Für alle abrechenbaren Positionen",
                    "For all billable items",
                  )}
            </p>
            <label>
              {t("Berechnung", "Calculation")}
              <select
                value={operation}
                onChange={(e) => choose(e.target.value as PriceOperation)}
              >
                <option value="markup">{t("Zuschlag", "Markup")}</option>
                <option value="discount">{t("Nachlass", "Discount")}</option>
                <option value="margin">
                  {t(
                    "Zielmarge auf Basis des bisherigen EP",
                    "Target margin based on current unit price",
                  )}
                </option>
                <option value="round">
                  {t("Runden auf ein Vielfaches", "Round to multiple")}
                </option>
                <option value="set">
                  {t("Einheitspreis festlegen", "Set unit price")}
                </option>
              </select>
            </label>
            <label>
              {operation === "set" || operation === "round"
                ? model.currency
                : t("Prozent", "Percent")}
              <Input
                inputMode="decimal"
                value={input}
                onChange={(e) => update(e.target.value)}
                aria-invalid={!!preview?.error}
              />
            </label>
            {preview?.error && <p role="alert">{preview.error}</p>}
            {preview?.edits && (
              <>
                <div className="gaeb-tool-scroll">
                  <table>
                    <thead>
                      <tr>
                        <th>{t("Pos.", "No.")}</th>
                        <th>{t("Bisher", "Current")}</th>
                        <th>{t("Neuer EP", "New unit price")}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.edits.map((edit) => (
                        <tr key={edit.key}>
                          <td>
                            {edit.row.entry.oz} {edit.row.title}
                          </td>
                          <td>
                            {priceLabel(
                              edit.row.values.UP,
                              edit.row.values.QU,
                              model.currency,
                            )}
                          </td>
                          <td>
                            {priceLabel(
                              edit.value,
                              edit.row.values.QU,
                              model.currency,
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <Button
                  disabled={!preview.edits.length}
                  onClick={() =>
                    apply((doc) => doc.setItemValues(preview.edits!))
                  }
                >
                  {applyLabel(preview.edits.length)}
                </Button>
              </>
            )}
          </>
        )}
        {mode === "compare" && (
          <>
            {props.saveRevision && (
              <Button
                size="sm"
                kind="secondary"
                aria-disabled={loading || snapshot === model}
                onClick={async () => {
                  // Keep focus inside the modal while saving. A disabled button
                  // would send focus to the body and break Escape navigation.
                  if (loading || snapshot === model) return;
                  busy(true);
                  report("");
                  try {
                    await props.saveRevision?.();
                    saved(model);
                    reload((v) => v + 1);
                  } catch {
                    report(
                      t(
                        "Der Stand konnte nicht gesichert werden.",
                        "Could not save this revision.",
                      ),
                    );
                    busy(false);
                  }
                }}
              >
                {snapshot === model
                  ? t("Stand gesichert", "Revision saved")
                  : t(
                      "Aktuellen Stand für Vergleich sichern",
                      "Save revision for comparison",
                    )}
              </Button>
            )}
            <label>
              {t("GAEB-Datei zum Vergleich", "GAEB file to compare")}
              <input
                type="file"
                accept=".xml,.x80,.x81,.x82,.x83,.x84,.x85,.x86,.x87,.x89,.x31,.x52,.x93,.x94,.x96,.x97"
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  e.target.value = "";
                  if (file)
                    void read({
                      label: file.name,
                      load: async () => {
                        if (file.size > MAX_GAEB_BYTES)
                          throw new Error("document-too-large");
                        return file.text();
                      },
                    });
                }}
              />
            </label>
            {(props.referenceXml || !!sources.length) && (
              <label>
                {t("Verknüpfung oder Version", "Linked file or revision")}
                <select
                  value=""
                  disabled={loading}
                  onChange={(e) => {
                    if (e.target.value)
                      void read(
                        e.target.value === "ref"
                          ? {
                              label: t("Grundlage", "Source"),
                              load: async () => props.referenceXml!,
                            }
                          : sources[Number(e.target.value)],
                      );
                  }}
                >
                  <option value="">
                    {t("Stand auswählen …", "Select revision…")}
                  </option>
                  {props.referenceXml && (
                    <option value="ref">{t("Grundlage", "Source")}</option>
                  )}
                  {sources.map((s, i) => (
                    <option key={i} value={i}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {other && comparison && (
              <>
                <div>
                  <p>
                    {t("Vergleich", "Reference")} · <b>{other.fileName}</b> (
                    {other.currency})
                  </p>
                  <p>
                    {t("Aktuell", "Current")} · <b>{model.fileName}</b> (
                    {model.currency})
                  </p>
                </div>
                <div className="gaeb-command">
                  {[
                    t("Änderungen", "Differences"),
                    t("Preisspiegel", "Price comparison"),
                  ].map((s, i) => (
                    <Button
                      size="sm"
                      key={s}
                      aria-pressed={changesOnly === (i === 0)}
                      kind={changesOnly === (i === 0) ? "primary" : "ghost"}
                      onClick={() => toggleChanges(i === 0)}
                    >
                      {s}
                    </Button>
                  ))}
                </div>
                {changesOnly ? (
                  comparison.changes.length ? (
                    <div className="gaeb-tool-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>{t("Pos.", "No.")}</th>
                            <th>{t("Vergleich", "Reference")}</th>
                            <th>{t("Aktuell", "Current")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {comparison.changes.map((d, i) => (
                            <tr key={i}>
                              <th>
                                {d.oz} ·{" "}
                                {
                                  {
                                    quantity: t("Menge", "Qty"),
                                    price: t("EP", "Price"),
                                    title: t("Kurztext", "Short text"),
                                    description: t("Langtext", "Description"),
                                    unit: t("Einheit", "Unit"),
                                    added: t("Neu", "Added"),
                                    removed: t("Entfallen", "Removed"),
                                  }[d.change]
                                }
                              </th>
                              <td>{d.before || "—"}</td>
                              <td>{d.after || "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p>
                      {t("Keine Positionsunterschiede", "No item differences")}
                    </p>
                  )
                ) : (
                  <>
                    <p>
                      {t(
                        "Zuordnung über Positions-ID, sonst über die Ordnungszahl. Preise bitte vor der Übernahme prüfen.",
                        "Items match by ID, then by item number. Review prices before applying.",
                      )}
                    </p>
                    <div className="gaeb-tool-scroll">
                      <table>
                        <thead>
                          <tr>
                            <th>{t("Pos.", "No.")}</th>
                            <th>{t("Vergleich", "Reference")}</th>
                            <th>{t("Aktuell", "Current")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {comparison.pairs.map(
                            ({ row, source, transferable }) => (
                              <tr key={row.entry.key}>
                                <th>
                                  {transferable && (
                                    <input
                                      type="checkbox"
                                      aria-label={
                                        t("Preis übernehmen", "Copy price") +
                                        " " +
                                        row.entry.oz
                                      }
                                      checked={chosen.has(row.entry.key)}
                                      onChange={() => {
                                        const next = new Set(chosen);
                                        if (!next.delete(row.entry.key))
                                          next.add(row.entry.key);
                                        select(next);
                                      }}
                                    />
                                  )}
                                  {row.entry.oz} {row.title}
                                </th>
                                <td>
                                  {priceLabel(
                                    source?.values.UP,
                                    source?.values.QU,
                                    other.currency,
                                  )}
                                </td>
                                <td>
                                  {priceLabel(
                                    row.values.UP,
                                    row.values.QU,
                                    model.currency,
                                  )}
                                </td>
                              </tr>
                            ),
                          )}
                        </tbody>
                      </table>
                    </div>
                    {comparison.compatible && (
                      <Button
                        disabled={!transfer.length}
                        onClick={() =>
                          apply((doc) => doc.setItemValues(transfer))
                        }
                      >
                        {applyLabel(transfer.length)}
                      </Button>
                    )}
                  </>
                )}
              </>
            )}
          </>
        )}
        {mode === "costs" && (
          <>
            <p>
              {t(
                "Rechenvorschau für das gesamte Dokument. Je Position gilt Menge × Ansatzmenge × Kosten je Einheit.",
                "Preview for the document. Each item uses quantity × component quantity × unit cost.",
              )}
            </p>
            <label>
              {t("Gemeinkostenzuschlag (%)", "Overheads (%)")}
              <Input
                inputMode="decimal"
                value={overhead}
                onChange={(e) => setOverhead(e.target.value)}
              />
            </label>
            <label>
              {t("Ist-Kosten des Projekts", "Actual project costs")} (
              {model.currency})
              <Input
                inputMode="decimal"
                value={actual}
                onChange={(e) => setActual(e.target.value)}
              />
            </label>
            {costs()}
          </>
        )}
        {mode === "plans" && (
          <>
            {editable && (
              <Button onClick={props.addAttachment}>
                {t("Foto oder Plan hinzufügen", "Add photo or drawing")}
              </Button>
            )}
            {!model.attachmentElements().length && (
              <p>{t("Keine Anlagen vorhanden", "No attachments")}</p>
            )}
            {model.attachmentElements().map((a, i) => {
              const name = model.value(a, "Name");
              const key = model.attachmentPosition(name);
              return (
                <div key={i}>
                  <Button
                    size="sm"
                    kind="ghost"
                    onClick={() => props.download(a)}
                  >
                    {name}
                  </Button>
                  <label>
                    {t("Position", "Item")}
                    <select
                      disabled={!editable}
                      value={key ?? ""}
                      onChange={(e) => {
                        const next = e.target.value;
                        props.onApply((doc) => doc.linkAttachment(name, next));
                      }}
                    >
                      <option value="">
                        {t("Gesamtes Aufmaß", "Entire measurement")}
                      </option>
                      {model.items.map((r) => (
                        <option key={r.key} value={r.key}>
                          {r.oz} {r.title}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              );
            })}
          </>
        )}
      </div>
    </Modal>
  );
}
