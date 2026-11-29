import { uiText } from "~/lib/i18n";
import type { QueryResult } from "@sortsys/v2-client";
import { useParams } from "react-router";
import { useClientStream } from "~/hooks/useClientStream";
import { useMyModals } from "~/hooks/useMyModals";
import { useSessionInfo } from "~/hooks/useSessionInfo";
import { client } from "~/lib/client";
import { NotFound } from "./_404";
import { MyHeader } from "~/components/MyHeader";
import { AttrList } from "~/components/AttrList";
import { Awaited } from "~/components/Awaited";
import { MyCallout } from "~/components/MyCallout";
import { memberLink, productLink, projectLink } from "~/lib/recordLinks";
import { productQuantityColumns } from "~/lib/productQuantityColumns";
import {
  formatBaseQuantity,
  formatCurrency,
  formatDate,
  formatNumber,
  formatProductAmount,
  productTitle,
} from "~/lib/format";
import { MyDivider } from "~/components/MyDivider";
import { useTitle } from "~/hooks/useTitle";
import { MyTable } from "~/components/MyTable";
import { useMemo, useState } from "react";
import { useShortcut } from "~/hooks/useShortcut";
import { MyExpandable } from "~/components/MyExpandable";
import { MyDropdown } from "~/components/MyDropdown";
import { Icons } from "~/lib/icons";
import {
  renderStructuredPdf,
  buildPdfProductSection,
  type PdfTableSection,
} from "~/lib/pdf";
import {
  showDeleteDeliveryNoteModal,
  showModifyDeliveryNoteModal,
} from "~/modals/deliveryNotes";
import { deliverBlob, type BlobTarget, upmatchUnit } from "~/lib/utils";
import { prepareExcelExport } from "~/lib/officeExports";
import { workbookSections } from "~/lib/workbookSections";
import { readExportReferences } from "~/lib/exportReferences";
import { deliveryCollection } from "~/lib/data/deliveryNoteData";

function quantityInUnit(
  product: NonNullable<QueryResult<"products.get">>,
  baseQuantity: number,
  unit: string | null | undefined,
): [number, string] {
  if (!unit) return upmatchUnit(product, baseQuantity);
  if (unit === product.baseUnit) return [baseQuantity, unit];
  const factor = product.otherUnits?.[unit];
  if (!factor) return upmatchUnit(product, baseQuantity);
  return [baseQuantity / factor, unit];
}

function indexProductCosts(costs: QueryResult<"deliveryNotes.costs.get"> | null | undefined) {
  const byRecord = new Map<string, number | null>();
  for (const { recordId, quantity, priceRecord } of costs?.records ?? []) {
    if (!byRecord.has(recordId)) {
      byRecord.set(recordId, priceRecord ? Number(quantity * priceRecord.price) : null);
    }
  }
  return byRecord;
}

type SpecialItem = NonNullable<QueryResult<"deliveryNotes.get">>["specialRecords"][number];

function specialItemCost({ amount, pricePerUnit }: SpecialItem) {
  return pricePerUnit == null ? null : Number(amount * pricePerUnit);
}

export default function DeliveryNoteDetailPage() {
  const { id } = useParams();

  const modals = useMyModals();
  const sessionInfo = useSessionInfo();

  const [note, err] = useClientStream(() => client.streamQuery('deliveryNotes.get', { id: id! }), [id]);
  const [costs] = useClientStream(() => client.streamQuery('deliveryNotes.costs.get', { id: id! }), [id]);
  const [isPdfExporting, setIsPdfExporting] = useState(false);
  const [pdfExportErr, setPdfExportErr] = useState<string | null>(null);

  const deliveryArea = note ? deliveryCollection(note.projectId) : null;

  function canChangeNote(action: "update" | "delete") {
    if (!deliveryArea) return false;

    const { scope, facet } = deliveryArea;
    return sessionInfo.canAccess(scope, facet, action);
  }

  const costByRecord = useMemo(() => indexProductCosts(costs), [costs]);

  useTitle(() => note ? uiText(`Lieferschein #${note.autoId}`, `Delivery note #${note.autoId}`) : null, [note?.autoId]);

  async function exportDeliveryNoteToPdf(target: BlobTarget = 'open') {
    const currentNote = note;
    if (!currentNote) return;
    const pdfWindow = target === 'open' ? window.open('', '_blank') : null;

    setPdfExportErr(null);
    setIsPdfExporting(true);

    try {
      const [project] = await client.query('projects.get', { id: currentNote.projectId }, { strategy: 'cache-first' });
      const [customer] = project?.customerId
        ? await client.query('customers.get', { id: project.customerId }, { strategy: 'cache-first' })
        : [null];

      const productMap = await readExportReferences(
        client,
        "products.get",
        currentNote.records.map(({ productId }) => productId),
      );

      const sortedRecords = [...currentNote.records].sort((left, right) => {
        const leftProduct = productMap.get(left.productId);
        const rightProduct = productMap.get(right.productId);

        const leftLabel = leftProduct ? `${leftProduct.customId} ${productTitle(leftProduct)}` : left.productId;
        const rightLabel = rightProduct ? `${rightProduct.customId} ${productTitle(rightProduct)}` : right.productId;
        return leftLabel.localeCompare(rightLabel, 'de', { sensitivity: 'base' });
      });

      const productRows = sortedRecords.map((record) => {
        const product = productMap.get(record.productId);
        const baseQuantity = Number(record.quantity ?? 0);
        const [amount, unit] = product ? quantityInUnit(product, baseQuantity, record.unit) : [baseQuantity, ''];
        const baseUnit = product?.baseUnit ?? '';
        const totalCost = costByRecord.get(record.id) ?? null;
        const avgUnitPrice = baseQuantity > 0 && totalCost != null
          ? `${formatCurrency(totalCost / baseQuantity)}${baseUnit ? `/${baseUnit}` : ''}`
          : '-';

        return {
          number: product ? `${product.customId}` : '-',
          name: product ? productTitle(product) : uiText(`Unbekanntes Produkt (${record.productId})`, `Unknown product (${record.productId})`),
          quantity: formatProductAmount(amount, unit),
          baseQuantity: formatBaseQuantity(baseQuantity, baseUnit, unit),
          price: avgUnitPrice,
          cost: totalCost != null ? formatCurrency(totalCost) : '-',
        };
      });

      const sortedSpecialRecords = [...currentNote.specialRecords].sort((left, right) => {
        return `${left.name ?? ''}`.localeCompare(`${right.name ?? ''}`, 'de', { sensitivity: 'base' });
      });

      const specialRows = sortedSpecialRecords.map((record) => {
        const totalCost = specialItemCost(record);
        return [
          record.name,
          `${formatNumber(record.amount)} ${record.unit}`,
          record.pricePerUnit != null ? formatCurrency(record.pricePerUnit) : '-',
          totalCost != null ? formatCurrency(totalCost) : '-',
        ];
      });

      const summaryRows: PdfTableSection['rows'] = [
        [uiText('Projekt'), project?.title ?? 'Unbekannt'],
        [uiText('Datum'), formatDate(currentNote.effectiveTimestamp, 'long')],
        [uiText('Nummer'), `#${currentNote.autoId}`],
      ];
      if (costs) {
        summaryRows.push([uiText('Gesamtkosten', 'Total cost'), { value: formatCurrency(costs.totalCost), bold: true }]);
      }

      const sections: PdfTableSection[] = [
        {
          title: uiText("Zusammenfassung"),
          columns: [uiText('Kennzahl'), uiText('Wert')],
          rows: summaryRows,
          presentation: 'summary',
          withHeader: false,
          align: ['left', 'left'],
          columnWidths: ['1fr', '2fr'],
        },
      ];

      if (currentNote.comment?.trim()) {
        sections.push({ title: uiText('Kommentar'), columns: [''], rows: [[currentNote.comment]], withHeader: false });
      }

      if (productRows.length > 0) {
        sections.push(buildPdfProductSection(productRows));
      }

      if (specialRows.length > 0) {
        sections.push({
          title: uiText("Sonderposten"),
          columns: ['Bezeichnung', 'Menge', 'Preis pro Einheit', uiText('Kosten')],
          rows: specialRows,
          align: ['left', 'right', 'right', 'right'],
          columnWidths: ['2.5fr', '1.1fr', '1.2fr', '1.1fr'],
        });
      }

      const pdfData = await renderStructuredPdf({
        title: uiText(`Lieferschein #${currentNote.autoId}`, `Delivery note #${currentNote.autoId}`),
        reportLabel: uiText("Lieferschein"),
        showReportLabel: false,
        layout: customer?.address ? {
          kind: 'letter',
          form: 'B',
          date: new Date(currentNote.effectiveTimestamp),
          recipient: {
            name: [customer.salutation, customer.name].filter(Boolean).join(' '),
            lines: [
              customer.address.streetAddress,
              [customer.address.zip, customer.address.city].filter(Boolean).join(' '),
              customer.address.country ?? '',
            ],
          },
          information: [{ label: uiText('Nummer'), value: `#${currentNote.autoId}` }],
        } : undefined,
        sections,
        emptyMessage: uiText("Keine Daten zum Lieferschein verfügbar."),
      });

      const blob = new Blob([pdfData] as any, { type: 'application/pdf' });
      deliverBlob(blob, uiText(`Lieferschein-${currentNote.autoId}.pdf`, `Delivery note-${currentNote.autoId}.pdf`), target, pdfWindow);
    } catch (err) {
      if (pdfWindow && !pdfWindow.closed) pdfWindow.close();
      setPdfExportErr((err as Error)?.message || uiText('Unbekannter Fehler beim PDF-Export.'));
    } finally {
      setIsPdfExporting(false);
    }
  }

  useShortcut('Control+e', e => {
    if (!note || !canChangeNote("update")) return;
    e.preventDefault();
    showModifyDeliveryNoteModal(modals, note);
  });

  useShortcut('Control+p', e => {
    if (!note || !sessionInfo.canDo('view:deliveryNotes')) return;
    e.preventDefault();
    if (isPdfExporting) return;
    void exportDeliveryNoteToPdf('open');
  });

  if (err) return <NotFound reason="resourceNotFound" />;
  if (!note) return;

  async function exportDeliveryNoteToExcel() {
    const currentNote = note;
    if (!currentNote) return;

    const openExcel = prepareExcelExport(modals);
    const ExcelJS = await import('exceljs');

    const CURRENCY_NUM_FMT = '#,##0.00 [$€-407]';
    const DECIMAL_NUM_FMT = '#,##0.00';

    const [project] = await client.query('projects.get', { id: currentNote.projectId }, { strategy: 'cache-first' });

    const productMap = await readExportReferences(
      client,
      "products.get",
      currentNote.records.map(({ productId }) => productId),
    );

    const wb = new ExcelJS.Workbook();
    wb.creator = 'exceljs';
    wb.created = new Date();

    const ws = wb.addWorksheet(uiText('Lieferschein'));
    ws.getCell(1, 1).value = uiText(`Lieferschein #${currentNote.autoId}`, `Delivery note #${currentNote.autoId}`);
    ws.getCell(1, 1).font = { size: 18, bold: true };
    ws.getCell(2, 1).value = uiText(`${formatDate(currentNote.effectiveTimestamp)} — ${project?.title ?? 'Unbekanntes Projekt'}`, `${formatDate(currentNote.effectiveTimestamp)} — ${project?.title ?? 'Unknown project'}`);
    ws.getCell(2, 1).font = { size: 12, italic: true };
    ws.mergeCells(1, 1, 1, 6);
    ws.mergeCells(2, 1, 2, 6);

    let cursor = 4;

    if (currentNote.comment) {
      ws.getCell(cursor, 1).value = uiText('Kommentar');
      ws.getCell(cursor, 1).font = { bold: true, size: 14 };
      cursor += 1;

      ws.mergeCells(cursor, 1, cursor + 1, 6);
      ws.getCell(cursor, 1).value = currentNote.comment;
      ws.getCell(cursor, 1).alignment = { wrapText: true, vertical: 'top' };
      cursor += 3;
    }

    const { addSectionTitle, addTable } = workbookSections(ws, cursor, {
      tablePrefix: "DeliveryNote",
    });

    const productRows = currentNote.records.map(record => {
      const product = productMap.get(record.productId);
      const baseQuantity = Number(record.quantity ?? 0);
      const [amount, unit] = product ? quantityInUnit(product, baseQuantity, record.unit) : [baseQuantity, ''];
      const totalCost = costByRecord.get(record.id) ?? null;
      const baseUnit = product?.baseUnit ?? '';
      const avgUnitPrice = baseQuantity > 0 && totalCost != null
        ? totalCost / baseQuantity
        : null;

      return [
        product ? `${product.customId} ${productTitle(product)}` : 'Unbekannt',
        formatProductAmount(amount, unit),
        formatBaseQuantity(baseQuantity, baseUnit, unit),
        avgUnitPrice,
        totalCost,
      ] as Array<string | number | Date | null>;
    });
    let productsTable: { firstDataRow: number; rowCount: number; } | null = null;
    if (productRows.length) {
      addSectionTitle('Produkte');
      productsTable = addTable(
        ['Bezeichnung', 'Menge', 'Basismenge', 'mittlerer EP', uiText('Kosten')],
        productRows,
      );
    }
    if (productsTable) {
      for (let i = 0; i < productsTable.rowCount; i++) {
        const row = productsTable.firstDataRow + i;
        ws.getCell(row, 4).numFmt = CURRENCY_NUM_FMT;
        ws.getCell(row, 5).numFmt = CURRENCY_NUM_FMT;
      }
    }

    const specialRows = currentNote.specialRecords.map(record => {
      const totalCost = specialItemCost(record);
      return [
        record.name,
        Number(record.amount ?? 0),
        record.unit,
        record.pricePerUnit != null ? Number(record.pricePerUnit) : null,
        totalCost,
      ] as Array<string | number | Date | null>;
    });
    let specialTable: { firstDataRow: number; rowCount: number; } | null = null;
    if (specialRows.length) {
      addSectionTitle('Sonderposten');
      specialTable = addTable(
        ['Bezeichnung', 'Menge', 'Einheit', 'Preis pro Einheit', 'Gesamt'],
        specialRows,
      );
    }
    if (specialTable) {
      for (let i = 0; i < specialTable.rowCount; i++) {
        const row = specialTable.firstDataRow + i;
        ws.getCell(row, 2).numFmt = DECIMAL_NUM_FMT;
        ws.getCell(row, 4).numFmt = CURRENCY_NUM_FMT;
        ws.getCell(row, 5).numFmt = CURRENCY_NUM_FMT;
      }
    }

    if (costs) {
      addSectionTitle('Gesamt');
      const totalsTable = addTable(
        ['Bereich', uiText('Kosten')],
        [[uiText('Lieferschein gesamt'), Number(costs.totalCost ?? 0)]],
      );
      if (totalsTable) {
        ws.getCell(totalsTable.firstDataRow, 2).numFmt = CURRENCY_NUM_FMT;
      }
    }

    ws.columns = [
      { width: 40 },
      { width: 14 },
      { width: 14 },
      { width: 18 },
      { width: 14 },
      { width: 24 },
    ];

    await openExcel(wb, uiText(
      `Lieferschein-${currentNote.autoId}.xlsx`,
      `Delivery note-${currentNote.autoId}.xlsx`,
    ));
  }

  return (
    <>
      <MyHeader
        title={uiText(
          `Lieferschein #${note.autoId}`,
          `Delivery note #${note.autoId}`,
        )}
        actions={
          <MyDropdown
            items={[
              {
                label: isPdfExporting
                  ? uiText("PDF wird erstellt...")
                  : uiText("PDF"),
                renderIcon: Icons.Download,
                hideIf: !sessionInfo.canDo("view:deliveryNotes"),
                disabled: isPdfExporting,
                onClick: () => exportDeliveryNoteToPdf(),
              },
              {
                label: uiText("Excel"),
                renderIcon: Icons.Excel,
                hideIf: !sessionInfo.canDo("view:deliveryNotes"),
                onClick: exportDeliveryNoteToExcel,
              },
              {
                label: uiText("Bearbeiten"),
                renderIcon: Icons.Edit,
                hideIf: !canChangeNote("update"),
                onClick: () => {
                  if (canChangeNote("update")) {
                    showModifyDeliveryNoteModal(modals, note);
                  }
                },
              },
              {
                label: uiText("Löschen"),
                renderIcon: Icons.Delete,
                hideIf: !canChangeNote("delete"),
                onClick: () => {
                  if (canChangeNote("delete")) {
                    showDeleteDeliveryNoteModal(modals, note);
                  }
                },
              },
            ]}
          />
        }
      />

      {!!pdfExportErr && (
        <MyCallout icon={Icons.Deny} color="red">
          {uiText("PDF-Export fehlgeschlagen:")} {pdfExportErr}
        </MyCallout>
      )}

      <AttrList>
        <AttrList.Attr
          name={uiText("Projekt")}
          value={<Awaited promise={() => projectLink(note.projectId)} />}
        />

        {!!note.comment && (
          <AttrList.Attr name={uiText("Kommentar")} value={note.comment} />
        )}
        <AttrList.Attr
          name={uiText("Erstellt am")}
          value={formatDate(note.createdAt)}
        />
        {!!note.createdByUserId && (
          <AttrList.Attr
            name={uiText("Erstellt von")}
            value={<Awaited promise={() => memberLink(note.createdByUserId)} />}
          />
        )}

        {!!costs && (
          <AttrList.Attr
            name={uiText("Kosten")}
            value={formatCurrency(costs.totalCost)}
          />
        )}
      </AttrList>

      <MyDivider />

      {!!note.records.length && (
        <MyExpandable title={uiText("Produkte")} initiallyExpanded>
          <MyTable
            className="th-25rem"
            persistentId="Products"
            rows={note.records}
            columns={[
              {
                label: uiText("Bezeichnung"),
                render: (row) => productLink(row.productId),
              },
              ...productQuantityColumns(client, (product, row) =>
                quantityInUnit(product, row.quantity, row.unit),
              ),
              {
                label: uiText("mittlerer EP"),
                render: async (row) => {
                  const recordCost = costByRecord.get(row.id);
                  const baseQuantity = Number(row.quantity ?? 0);
                  if (!baseQuantity || typeof recordCost !== "number")
                    return "-";

                  const [product] = await client.query(
                    "products.get",
                    { id: row.productId },
                    { strategy: "cache-first" },
                  );
                  return `${formatCurrency(recordCost / baseQuantity)}${product?.baseUnit ? `/${product.baseUnit}` : ""}`;
                },
                sortKey: (row) => {
                  const recordCost = costByRecord.get(row.id);
                  const baseQuantity = Number(row.quantity ?? 0);
                  if (!baseQuantity || typeof recordCost !== "number") return 0;
                  return recordCost / baseQuantity;
                },
              },
              {
                label: uiText("Kosten"),
                render: (row) => {
                  const recordCost = costByRecord.get(row.id);
                  if (typeof recordCost !== "number") return "";
                  return formatCurrency(recordCost);
                },
                sortKey: (row) => costByRecord.get(row.id) ?? 0,
              },
            ]}
            loadMore={{}}
            autoConvertSmallViewport
          />
        </MyExpandable>
      )}

      {!!note.specialRecords?.length && (
        <MyExpandable title={uiText("Sonderposten")} initiallyExpanded>
          <MyTable
            className="th-25rem"
            rows={note.specialRecords}
            columns={[
              {
                label: uiText("Bezeichnung"),
                render: (row) => row.name,
                sortKey: (row) => row.name,
              },
              {
                label: uiText("Menge"),
                render: (row) => `${formatNumber(row.amount)} ${row.unit}`,
                sortKey: (row) => row.amount,
              },
              {
                label: uiText("Preis pro Einheit"),
                render: (row) =>
                  row.pricePerUnit != null
                    ? formatCurrency(row.pricePerUnit)
                    : "",
                sortKey: (row) => row.pricePerUnit ?? 0,
              },
              {
                label: uiText("Gesamt"),
                render: (row) => {
                  const cost = specialItemCost(row);
                  return cost == null ? "" : formatCurrency(cost);
                },
                sortKey: (row) => specialItemCost(row) ?? 0,
              },
            ]}
            loadMore={{}}
            autoConvertSmallViewport
          />
        </MyExpandable>
      )}
    </>
  );
}
