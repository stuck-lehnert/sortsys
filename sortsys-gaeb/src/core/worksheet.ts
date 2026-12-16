import { decimal, decimalString, itemAmount, roundedDivide } from "./decimal";
import type { GaebDocument, GaebEntry, ItemValueName } from "./document";
import { isTradePhase, phaseHasPrices } from "./types";
import { normalizeGaebUnit } from "./units";

export type ValueColumn = Exclude<ItemValueName, "DiscountPcnt">;
export type CellChange = { key: string; name: ValueColumn; value: string };
export type SheetRow = ReturnType<typeof sheetRows>[number];

type EntryIdentity = Pick<GaebEntry, "key" | "kind" | "oz">;
function uniqueIndex<T extends EntryIdentity>(
  entries: T[],
  key: (entry: T) => string,
) {
  const index = new Map<string, T | undefined>();
  for (const row of entries) {
    const id = key(row);
    if (id) index.set(id, index.has(id) ? undefined : row);
  }
  return index;
}

// An OZ can be reused after inserting or moving an item. Never match an
// existing item's price to a second row, or guess between duplicate numbers.
export function indexEntries<T extends EntryIdentity>(
  entries: T[],
  targets: EntryIdentity[],
) {
  const byKey = (entry: EntryIdentity) => entry.key;
  const byNumber = (entry: EntryIdentity) => entry.oz && entry.kind + entry.oz;
  const keys = uniqueIndex(entries, byKey);
  const targetKeys = uniqueIndex(targets, byKey);
  const numbers = uniqueIndex(entries, byNumber);
  const targetNumbers = uniqueIndex(targets, byNumber);
  return (entry: EntryIdentity) => {
    if (!targetKeys.get(entry.key)) return;
    if (keys.has(entry.key)) return keys.get(entry.key);
    const number = byNumber(entry);
    const candidate = numbers.get(number);
    if (
      targetNumbers.get(number) &&
      candidate &&
      keys.get(candidate.key) &&
      !targetKeys.has(candidate.key)
    )
      return candidate;
  };
}

export function sheetRows(doc: GaebDocument, reference?: GaebDocument) {
  const match = indexEntries(reference?.entries ?? [], doc.entries);
  const priced = phaseHasPrices(doc.phase);
  const complex = doc.hasComplexPricing() || !!reference?.hasComplexPricing();
  return doc.outlineEntries.map((entry) => {
    const source = match(entry);
    const item = entry.kind === "item";
    const context =
      source && reference && !entry.title
        ? reference.positionText(source)
        : undefined;
    const data = item ? doc.positionText(entry) : undefined;
    const title =
      data?.shortText ||
      entry.title ||
      context?.shortText ||
      source?.title ||
      "";
    const description = data?.description || context?.description || "";
    const quantity = item
      ? doc.quantity(entry) ||
        (doc.phase === "84" &&
        !doc.hasOwnOfferScope &&
        source &&
        !doc.child(entry.element, "Qty")
          ? reference?.quantity(source)
          : "") ||
        ""
      : "";
    const unit = item
      ? normalizeGaebUnit(
          doc.value(entry.element, "QU") ||
            (source ? reference?.value(source.element, "QU") : "") ||
            "",
        )
      : "";
    const price =
      item && priced && !doc.pendingPrice(entry) ? doc.unitPrice(entry) : "";
    const measured =
      doc.phase === "31" && item && doc.takeoff(entry).rows.length > 0;
    const billable = item && doc.isBillableItem(entry.element);
    const values = { Qty: quantity, QU: unit, UP: price };
    const locked = {
      Qty: measured || (complex && !["83", "31"].includes(doc.phase)),
      QU: !doc.hasEditableScopeFields,
      UP: complex || !priced,
    };
    const invalid =
      item &&
      (["Qty", "QU", "UP"] as const).some(
        (name) => !locked[name] && !!doc.itemFieldError(entry, name),
      );
    const missingPrice =
      priced && billable && (!price || !!doc.itemFieldError(entry, "UP"));
    const missingQty =
      item && (!quantity || !!doc.itemFieldError(entry, "Qty"));
    let amount: bigint | null = null;
    if (priced && item && !missingPrice && !missingQty && !invalid) {
      try {
        const raw =
          complex || isTradePhase(doc.phase)
            ? doc.amount(entry)
            : itemAmount(
                doc.value(entry.element, "LumpSumItem") === "Yes"
                  ? "1"
                  : quantity,
                price,
                doc.value(entry.element, "DiscountPcnt") || "0",
              );
        if (raw) amount = decimal(raw, 2);
      } catch {
        /* An incomplete draft has no reliable line total. */
      }
    }
    return {
      entry,
      title,
      description,
      item,
      values,
      locked,
      billable,
      amount,
      missingPrice,
      missingQty,
      incomplete:
        item &&
        (invalid ||
          missingPrice ||
          missingQty ||
          !unit ||
          !title ||
          title === "…"),
    };
  });
}

// TSV as copied by Excel, including quoted cells, embedded tabs and CRLF.
export function readCells(text: string): string[][] {
  if (!text || text.length > 2_000_000) throw new Error("paste-range");
  const rows: string[][] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  const source = text.replace(/\r\n?/g, "\n").replace(/\n$/, "");
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '"' && (quoted || !cell)) {
      if (quoted && source[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (ch === "\t" || ch === "\n")) {
      row.push(cell);
      cell = "";
      if (ch === "\n") {
        rows.push(row);
        row = [];
      }
    } else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  if (quoted || rows.some((cells) => cells.length !== rows[0].length))
    throw new Error("paste-range");
  return rows;
}

export function pasteCells(
  text: string,
  rows: SheetRow[],
  columns: ValueColumn[],
  start: number,
  column: number,
): CellChange[] {
  return readCells(text).flatMap((cells, i) =>
    cells.map((raw, j) => {
      const row = rows[start + i],
        name = columns[column + j];
      if (!row?.item || !name || row.locked[name])
        throw new Error("paste-range");
      let value = raw.trim();
      if (name !== "QU") {
        value = value.replace(/\s*€$/, "").replace(/[\u00a0\u202f]/g, "");
        if (/^[+-]?\d{1,3}(\.\d{3})+,\d+$/.test(value))
          value = value.replace(/\./g, "");
      }
      return { key: row.entry.key, name, value };
    }),
  );
}

export type PriceOperation = "markup" | "discount" | "margin" | "round" | "set";
export function adjustPrice(
  price: string,
  operation: PriceOperation,
  input: string,
  scale: number,
) {
  if (operation === "set") return decimalString(decimal(input, scale), scale);
  const base = decimal(price, scale);
  if (operation === "round") {
    const step = decimal(input, scale);
    if (step <= 0n) throw new Error("invalid-decimal");
    return decimalString(roundedDivide(base, step) * step, scale);
  }
  const rate = decimal(input, 2);
  if (
    rate < 0n ||
    (operation === "margin" && rate >= 10000n) ||
    (operation === "discount" && rate > 10000n)
  )
    throw new Error("price-range");
  return decimalString(
    operation === "margin"
      ? roundedDivide(base * 10000n, 10000n - rate)
      : roundedDivide(
          base * (10000n + (operation === "discount" ? -rate : rate)),
          10000n,
        ),
    scale,
  );
}
