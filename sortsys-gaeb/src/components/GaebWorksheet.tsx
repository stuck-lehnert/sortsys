import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@sortsys/react-components";
import ChevronDown from "@carbon/icons-react/es/ChevronDown";
import ChevronRight from "@carbon/icons-react/es/ChevronRight";
import { text, errorText, type GaebLocale } from "../messages";
import { decimalString } from "../core/decimal";
import {
  pasteCells,
  type SheetRow,
  type CellChange,
  type ValueColumn,
} from "../core/worksheet";
import type { CanvasFocus, SheetBindings } from "./GaebDocumentCanvas";
import type { EditorField } from "../canvas/types";

export type SheetFilter =
  | "all"
  | "price"
  | "qty"
  | "incomplete"
  | "zero"
  | "selected";
type Point = { row: number; col: number };
export function GaebWorksheet(
  props: SheetBindings & {
    rows: SheetRow[];
    locale: GaebLocale;
    currency: string;
    priced: boolean;
    title: string;
    filter: SheetFilter;
    onFilter: (filter: SheetFilter) => void;
    selected: string;
    onSelect: (key: string) => void;
    search: string;
    focus: CanvasFocus | null;
    checked: Set<string>;
    onCheck: (keys: Set<string>) => void;
    onPaste: (values: CellChange[]) => boolean;
    nextPrice: () => void;
    mobile: boolean;
    editable: boolean;
  },
) {
  const {
    rows,
    locale,
    fields,
    values,
    filter,
    selected,
    checked,
    priced,
    mobile,
  } = props;
  const t = (de: string, en: string) => text(locale, de, en);
  const scroll = useRef<HTMLDivElement>(null);
  const [expanded, expand] = useState(new Set<string>());
  const [collapsed, collapse] = useState<string>();
  const [range, setRange] = useState<{ start: Point; end: Point }>();
  const [warning, warn] = useState("");
  const columns: ValueColumn[] = priced ? ["Qty", "QU", "UP"] : ["Qty", "QU"];
  const labels = {
    Qty: t("Menge", "Qty"),
    QU: t("Einh.", "Unit"),
    UP: t("EP", "Price"),
  };
  const items = useMemo(() => rows.filter((r) => r.item), [rows]);
  const missing = items.filter((r) => r.missingPrice);
  const search = props.search.trim().toLocaleLowerCase();
  const shown = useMemo(
    () =>
      rows.filter((r) => {
        if (
          search &&
          !(r.entry.oz + " " + r.title + " " + r.description)
            .toLocaleLowerCase()
            .includes(search)
        )
          return false;
        switch (filter) {
          case "price":
            return r.missingPrice;
          case "qty":
            return r.missingQty;
          case "zero":
            return r.billable && !r.missingPrice && Number(r.values.UP) === 0;
          case "selected":
            return checked.has(r.entry.key);
          case "incomplete":
            return r.incomplete;
          default:
            return true;
        }
      }),
    [rows, filter, search, checked],
  );
  const visible = useMemo(() => shown.filter((r) => r.item), [shown]);
  const indices = new Map(visible.map((row, i) => [row.entry.key, i]));
  const details = useMemo(() => {
    const groups = new Map<string, EditorField[]>();
    for (const field of fields.values()) {
      if (!field.entryKey || /:(Qty|QU|UP)$/.test(field.key)) continue;
      if (!groups.has(field.entryKey)) groups.set(field.entryKey, []);
      groups.get(field.entryKey)!.push(field);
    }
    return groups;
  }, [fields]);
  const display = (value: string) =>
    locale === "de" ? value.replace(".", ",") : value;
  const amount = (n: bigint) => {
    const [whole, cents] = decimalString(n, 2).split(".");
    const grouped = whole!.replace(
      /\B(?=(\d{3})+(?!\d))/g,
      locale === "de" ? "." : ",",
    );
    return grouped + (locale === "de" ? "," : ".") + cents;
  };
  const sumRows = visible.filter(
    (r) => r.billable && (!checked.size || checked.has(r.entry.key)),
  );
  const total = sumRows.reduce((n, r) => n + (r.amount ?? 0n), 0n);
  const cell = (key: string) =>
    scroll.current?.querySelector<HTMLInputElement>(
      '[data-cell="' + CSS.escape(key) + '"]',
    );
  const focusCell = (key: string, onlyScroll = false) => {
    const node =
      cell(key) ??
      scroll.current?.querySelector<HTMLElement>(
        '[data-entry="' + CSS.escape(selected) + '"]',
      );
    node?.scrollIntoView({ block: "nearest", inline: "nearest" });
    if (!onlyScroll) {
      node?.focus({ preventScroll: true });
      if (node instanceof HTMLInputElement) node.select();
    }
  };
  useEffect(() => {
    const focus = props.focus;
    if (!focus?.key) return;
    const field = fields.get(focus.key);
    if (
      field?.entryKey &&
      !focus.revealOnly &&
      !/:(Qty|QU|UP)$/.test(focus.key)
    )
      expand((prev) => new Set(prev).add(field.entryKey!));
    const frame = requestAnimationFrame(() =>
      focusCell(focus.key, focus.revealOnly),
    );
    return () => cancelAnimationFrame(frame);
  }, [props.focus?.sequence]);
  useEffect(() => {
    setRange(undefined);
    warn("");
  }, [shown]);
  const navigate = (p: Point, extend: boolean, from?: Point) => {
    if (!visible[p.row] || !columns[p.col]) return false;
    const key = visible[p.row].entry.key;
    props.onSelect(key);
    setRange((prev) => ({
      start: extend ? (prev?.start ?? from ?? p) : p,
      end: p,
    }));
    // On phones only the active item shows inputs. Wait for the new row.
    const focus = () => focusCell(key + ":" + columns[p.col]);
    if (mobile && selected !== key) requestAnimationFrame(focus);
    else focus();
    return true;
  };
  const inRange = (p: Point) =>
    range &&
    (["row", "col"] as const).every(
      (k) =>
        p[k] >= Math.min(range.start[k], range.end[k]) &&
        p[k] <= Math.max(range.start[k], range.end[k]),
    );
  const toggle = (key: string) => {
    const next = new Set(checked);
    if (!next.delete(key)) next.add(key);
    props.onCheck(next);
  };
  function renderCell(row: SheetRow, name: ValueColumn, col: number) {
    const key = row.entry.key + ":" + name,
      field = fields.get(key);
    const p = { row: indices.get(row.entry.key)!, col };
    const value =
      values.get(key) ??
      (name === "QU" ? row.values[name] : display(row.values[name]));
    const open =
      (name === "UP" && row.missingPrice) || (name === "Qty" && row.missingQty);
    return (
      <td
        key={name}
        data-label={labels[name]}
        data-selected={inRange(p) || undefined}
      >
        <input
          data-cell={key}
          aria-label={row.entry.oz + " " + (field?.label || labels[name])}
          inputMode={name === "QU" ? "text" : "decimal"}
          readOnly={!field?.editable}
          value={value}
          aria-invalid={!!field?.error}
          title={field?.error}
          placeholder={open ? t("Offen", "Missing") : "—"}
          onChange={(event) =>
            field && props.updateDraft(field, event.target.value)
          }
          onFocus={(event) => {
            props.onSelect(row.entry.key);
            props.onActiveField?.(key);
            event.target.select();
            setRange((prev) =>
              prev?.end.row === p.row && prev.end.col === col
                ? prev
                : { start: p, end: p },
            );
          }}
          onMouseDown={(event) => {
            if (event.shiftKey && range) {
              event.preventDefault();
              navigate(p, true);
            } else setRange({ start: p, end: p });
          }}
          onBlur={() => {
            props.commit(key);
            props.onActiveField?.(null);
          }}
          onCopy={(event) => {
            if (
              !range ||
              (range.start.row === range.end.row &&
                range.start.col === range.end.col)
            )
              return;
            const data = visible.flatMap((r, i) => {
              const data = columns
                .filter((_, j) => inRange({ row: i, col: j }))
                .map((n) => {
                  const v =
                    values.get(r.entry.key + ":" + n) ??
                    (n === "QU" ? r.values[n] : display(r.values[n]));
                  return /["\t\n]/.test(v)
                    ? '"' + v.replace(/"/g, '""') + '"'
                    : v;
                });
              return data.length ? [data.join("\t")] : [];
            });
            event.preventDefault();
            event.clipboardData.setData("text/plain", data.join("\n"));
          }}
          onPaste={(event) => {
            const raw = event.clipboardData.getData("text/plain");
            if (!props.editable || !raw) return;
            if (!/[\t\n\r]/.test(raw) && !/[€]/.test(raw)) return;
            event.preventDefault();
            try {
              const edits = pasteCells(raw, visible, columns, p.row, col);
              if (
                edits.some(
                  (edit) => !fields.get(edit.key + ":" + edit.name)?.editable,
                )
              )
                throw new Error("paste-range");
              if (props.onPaste(edits)) warn("");
            } catch (error) {
              warn(errorText(locale, error));
            }
          }}
          onKeyDown={(event) => {
            if (
              event.ctrlKey ||
              event.metaKey ||
              event.altKey ||
              event.nativeEvent.isComposing
            )
              return;
            const next = { ...p };
            switch (event.key) {
              case "Enter":
                next.row += event.shiftKey ? -1 : 1;
                break;
              case "ArrowUp":
                next.row--;
                break;
              case "ArrowDown":
                next.row++;
                break;
              case "ArrowLeft":
                next.col--;
                break;
              case "ArrowRight":
                next.col++;
                break;
              case "Tab":
                next.col += event.shiftKey ? -1 : 1;
                if (next.col < 0) {
                  next.col = columns.length - 1;
                  next.row--;
                }
                if (next.col >= columns.length) {
                  next.col = 0;
                  next.row++;
                }
                break;
              default:
                return;
            }
            if (
              navigate(next, event.shiftKey && event.key.startsWith("Arrow"), p)
            ) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
        />
      </td>
    );
  }
  return (
    <section
      className="gaeb-sheet"
      aria-label={t("Positionstabelle", "Item table")}
    >
      <div className="gaeb-sheet-bar">
        <strong title={props.title}>{props.title}</strong>
        <span>
          {visible.length}{" "}
          {visible.length === 1
            ? t("Position", "item")
            : t("Positionen", "items")}
        </span>
        {!!checked.size && (
          <Button
            kind="ghost"
            size="sm"
            onClick={() => props.onCheck(new Set())}
          >
            {checked.size} × {t("Auswahl aufheben", "Clear selection")}
          </Button>
        )}
        <select
          aria-label={t("Positionen filtern", "Filter items")}
          value={filter}
          onChange={(e) => props.onFilter(e.target.value as SheetFilter)}
        >
          <option value="all">{t("Alle Positionen", "All items")}</option>
          {priced && (
            <option value="price">
              {missing.length} {t("ohne Preis", "missing prices")}
            </option>
          )}
          {priced && (
            <option value="zero">{t("Nullpreise", "Zero prices")}</option>
          )}
          <option value="qty">{t("Ohne Menge", "Missing quantity")}</option>
          <option value="incomplete">
            {t("Offene Angaben", "Incomplete")}
          </option>
          <option value="selected">{t("Auswahl", "Selected")}</option>
        </select>
      </div>
      {warning && (
        <div role="alert" className="gaeb-error">
          {warning}
        </div>
      )}
      <div
        ref={scroll}
        className="gaeb-sheet-scroll"
        role="region"
        aria-label={t("Positionen", "Items")}
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th>
                <input
                  type="checkbox"
                  aria-label={t(
                    "Sichtbare Positionen auswählen",
                    "Select visible items",
                  )}
                  checked={
                    !!visible.length &&
                    visible.every((r) => checked.has(r.entry.key))
                  }
                  onChange={(ev) => {
                    const next = new Set(checked);
                    for (const r of visible)
                      if (ev.target.checked) next.add(r.entry.key);
                      else next.delete(r.entry.key);
                    props.onCheck(next);
                  }}
                />
              </th>
              <th>{t("Pos.", "No.")}</th>
              <th>{t("Beschreibung", "Description")}</th>
              {columns.map((n) => (
                <th key={n}>{labels[n]}</th>
              ))}
              {priced && (
                <th>
                  {t("Summe", "Amount")} ({props.currency})
                </th>
              )}
            </tr>
          </thead>
          <tbody>
            {shown.map((row) => {
              const { entry, item } = row,
                key = entry.key,
                active = selected === key;
              const extra = (details.get(key) ?? []).filter(
                (field) =>
                  field.editable ||
                  (field.value.trim() &&
                    field.value.trim() !== row.title.trim()),
              );
              const description =
                row.description !== row.title && !extra.some((f) => f.multiline)
                  ? row.description
                  : "";
              const hasDetail = !!(
                description ||
                extra.length ||
                (mobile && item && missing.length)
              );
              const open =
                hasDetail &&
                (mobile ? active && collapsed !== key : expanded.has(key));
              return (
                <SheetRecord
                  key={key}
                  main={
                    <tr
                      data-active={active || undefined}
                      data-heading={!item || undefined}
                      onClick={() => props.onSelect(key)}
                    >
                      <td>
                        {item && (
                          <input
                            type="checkbox"
                            aria-label={
                              t("Auswählen", "Select") + " " + entry.oz
                            }
                            checked={checked.has(key)}
                            onChange={() => toggle(key)}
                          />
                        )}
                      </td>
                      <td>{entry.oz}</td>
                      <td colSpan={item ? 1 : priced ? 5 : 3}>
                        <button
                          type="button"
                          aria-expanded={hasDetail ? open : undefined}
                          data-entry={key}
                          onClick={() => {
                            if (mobile) {
                              collapse(open ? key : undefined);
                              return;
                            }
                            const next = new Set(expanded);
                            if (!next.delete(key)) next.add(key);
                            expand(next);
                          }}
                        >
                          {!hasDetail ? null : open ? (
                            <ChevronDown size={16} aria-hidden />
                          ) : (
                            <ChevronRight size={16} aria-hidden />
                          )}{" "}
                          {row.title || entry.title || "—"}
                        </button>
                      </td>
                      {item && columns.map((n, j) => renderCell(row, n, j))}
                      {item && priced && (
                        <td>
                          {row.amount === null
                            ? "—"
                            : amount(row.amount) +
                              (mobile ? " " + props.currency : "")}
                        </td>
                      )}
                    </tr>
                  }
                  detail={
                    open ? (
                      <tr className="gaeb-sheet-detail">
                        <td colSpan={priced ? 7 : 5}>
                          {description && <p>{description}</p>}
                          {extra.map((field) =>
                            !field.editable && field.multiline ? (
                              <p key={field.key}>{field.value}</p>
                            ) : (
                              <label key={field.key}>
                                {field.richIndex === 0
                                  ? t("Beschreibung", "Description")
                                  : field.label}
                                <textarea
                                  rows={field.multiline ? 2 : 1}
                                  data-cell={field.key}
                                  aria-invalid={!!field.error}
                                  title={field.error}
                                  value={values.get(field.key) ?? field.value}
                                  readOnly={!field.editable}
                                  onFocus={() => {
                                    props.onSelect(key);
                                    props.onActiveField?.(field.key);
                                  }}
                                  onChange={(e) =>
                                    props.updateDraft(field, e.target.value)
                                  }
                                  onBlur={() => {
                                    props.commit(field.key);
                                    props.onActiveField?.(null);
                                  }}
                                />
                              </label>
                            ),
                          )}

                          {mobile && item && !!missing.length && (
                            <Button size="sm" onClick={props.nextPrice}>
                              {t(
                                "Zum nächsten offenen Preis",
                                "Next missing price",
                              )}
                            </Button>
                          )}
                        </td>
                      </tr>
                    ) : null
                  }
                />
              );
            })}
          </tbody>
        </table>
        {!shown.length && (
          <p className="gaeb-message">
            {t("Keine passenden Positionen", "No matching items")}
          </p>
        )}
      </div>
      <div className="gaeb-sheet-bar" role="status">
        <span>
          {priced
            ? items.filter((r) => r.billable).length -
              missing.length +
              " / " +
              items.filter((r) => r.billable).length +
              " " +
              t("bepreist", "priced")
            : items.filter((r) => !r.incomplete).length +
              " / " +
              items.length +
              " " +
              t("vollständig", "complete")}
        </span>
        {priced && (
          <b>
            {checked.size
              ? t("Auswahl", "Selected")
              : t("Positionssumme", "Item subtotal")}{" "}
            {amount(total)} {props.currency}
          </b>
        )}
      </div>
    </section>
  );
}
function SheetRecord({
  main,
  detail,
}: {
  main: React.ReactNode;
  detail: React.ReactNode;
}) {
  return (
    <>
      {main}
      {detail}
    </>
  );
}
