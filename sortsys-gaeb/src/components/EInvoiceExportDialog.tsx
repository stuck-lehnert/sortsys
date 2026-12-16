import { useState, type ChangeEvent } from "react";
import {
  Button,
  Modal,
  Select,
  SelectItem,
  TextInput,
} from "@sortsys/react-components";
import type { GaebDocument } from "../core/document";
import {
  eInvoiceDefaults,
  prepareEInvoice,
  xRechnungXml,
  type EInvoiceDetails,
} from "../core/eInvoice";
import { text, type GaebLocale } from "../messages";

export type EInvoiceRecipientDefaults = { reference?: string; email?: string };

export function EInvoiceExportDialog({
  document,
  recipient,
  dueDate,
  paymentTerms,
  locale,
  onClose,
}: {
  document: GaebDocument;
  recipient?: EInvoiceRecipientDefaults;
  dueDate?: string;
  paymentTerms?:string;
  locale: GaebLocale;
  onClose: () => void;
}) {
  const t = (de: string, en: string) => text(locale, de, en);
  const [values, setValues] = useState(() => {
    const defaults = eInvoiceDefaults(document);
    return {
      ...defaults,
      buyerReference: recipient?.reference ?? defaults.buyerReference,
      buyerEndpoint: defaults.buyerEndpoint || recipient?.email || "",
      dueDate: dueDate || defaults.dueDate,
      paymentTerms: paymentTerms||defaults.paymentTerms,
    };
  });
  const [exporting, setExporting] = useState<"xml" | "pdf" | null>(null);
  const [error, setError] = useState("");
  const invoice = document.child(document.root, "Invoice");
  const shares = [...(invoice?.children ?? [])].filter(
    (node) =>
      node.namespaceURI === document.namespace &&
      node.localName === "InvoiceShare",
  );
  const saleTax = shares.find(
    (node) => document.value(node, "InvoiceShareType") === "VAT",
  );
  const zeroTax = /^0+(?:[.,]0+)?$/.test(document.value(saleTax, "Percent"));
  const hasDeductions = shares.some(
    (node) =>
      document.value(node, "InvoiceShareType") === "amount invoices" &&
      /[1-9]/.test(document.value(node, "Total")),
  );
  const change =
    (key: keyof EInvoiceDetails) => (event: ChangeEvent<HTMLInputElement>) => {
      const value = event.target.value;
      setValues((current) => ({ ...current, [key]: value }));
      if (error) setError("");
    };
  const input = (
    key: keyof EInvoiceDetails,
    label: string,
    type = "text",
    helperText?: string,
  ) => (
    <TextInput
      id={`einvoice-${key}`}
      labelText={label}
      type={type}
      value={values[key]}
      onChange={change(key)}
      disabled={!!exporting}
      maxLength={512}
      helperText={helperText}
    />
  );
  const schemes = (key: "sellerEndpointScheme" | "buyerEndpointScheme") => (
    <Select
      id={`einvoice-${key}`}
      labelText={t("Adressschema", "Address scheme")}
      value={values[key]}
      onChange={change(key)}
      disabled={!!exporting}
    >
      <SelectItem value="EM" text={t("E-Mail (EM)", "Email (EM)")} />
      <SelectItem
        value="0204"
        text={t("Leitweg-ID (0204)", "Leitweg ID (0204)")}
      />
      <SelectItem value="0088" text="GLN (0088)" />
    </Select>
  );
  async function download(format: "xml" | "pdf") {
    if (exporting) return;
    setExporting(format);
    setError("");
    try {
      const prepared = prepareEInvoice(document, values, locale);
      const xml = xRechnungXml(prepared);
      const name = prepared.number.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_");
      if (format === "pdf") {
        const { renderZugferd } = await import("../core/zugferd");
        const { downloadPdf } = await import("../core/print");
        downloadPdf(
          await renderZugferd(prepared, xml, locale),
          `${name}-ZUGFeRD.pdf`,
        );
      } else {
        const url = URL.createObjectURL(
          new Blob([xml], { type: "application/xml;charset=utf-8" }),
        );
        const link = window.document.createElement("a");
        link.href = url;
        link.download = `${name}-XRechnung.xml`;
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30_000);
      }
    } catch (failure) {
      const message =
        failure instanceof Error ? failure.message : String(failure);
      setError(
        ["decimal-precision", "invalid-decimal"].includes(message)
          ? t(
              "Die Mengen, Preise und Beträge auf fehlende oder ungültige Zahlen prüfen.",
              "Check quantities, prices and amounts for missing or invalid numbers.",
            )
          : message,
      );
    } finally {
      setExporting(null);
    }
  }

  return (
    <Modal
      open
      passiveModal
      modalHeading={t("E-Rechnung exportieren", "Export e-invoice")}
      closeButtonLabel={t("Schließen", "Close")}
      onRequestClose={() => {
        if (!exporting) onClose();
      }}
    >
      <div className="flex flex-col gap-5">
        <p>
          {t(
            "XRechnung lädt das XML herunter. ZUGFeRD enthält dieselbe XRechnung in einem lesbaren PDF.",
            "XRechnung downloads the XML. ZUGFeRD contains the same XRechnung in a readable PDF.",
          )}
        </p>
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-semibold">
            {t("Rechnungsempfänger", "Buyer")}
          </legend>
          {input(
            "buyerReference",
            t(
              "Leitweg-ID oder Käuferreferenz",
              "Leitweg ID or buyer reference",
            ),
          )}
          {input(
            "buyerOrderReference",
            t("Bestellnummer des Kunden", "Buyer order reference"),
          )}
          {schemes("buyerEndpointScheme")}
          {input(
            "buyerEndpoint",
            t("Elektronische Empfängeradresse", "Buyer electronic address"),
          )}
          {input(
            "buyerCountry",
            t("Ländercode des Empfängers", "Buyer country code"),
          )}
          {zeroTax &&
            values.zeroTaxCategory === "AE" &&
            input(
              "buyerVatId",
              t("Umsatzsteuer-ID des Kunden", "Buyer VAT ID"),
            )}
        </fieldset>
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-semibold">
            {t("Rechnungsersteller", "Seller")}
          </legend>
          {input("contactName", t("Ansprechpartner", "Contact name"))}
          {input(
            "contactPhone",
            t("Telefon des Ansprechpartners", "Contact phone"),
            "tel",
          )}
          {input(
            "contactEmail",
            t("E-Mail des Ansprechpartners", "Contact email"),
            "email",
          )}
          {input("sellerVatId", t("Umsatzsteuer-ID", "Seller VAT ID"))}
          {!values.sellerVatId.trim() &&
            input(
              "sellerId",
              t(
                "Lieferantennummer beim Kunden",
                "Supplier number assigned by the buyer",
              ),
            )}
          {schemes("sellerEndpointScheme")}
          {input(
            "sellerEndpoint",
            t("Elektronische Absenderadresse", "Seller electronic address"),
            "text",
            values.sellerEndpointScheme === "EM"
              ? t(
                  "Voreinstellung ist die Kontakt-E-Mail.",
                  "Defaults to the contact email.",
                )
              : undefined,
          )}
          {input(
            "sellerCountry",
            t("Ländercode des Rechnungserstellers", "Seller country code"),
          )}
        </fieldset>
        <fieldset className="grid gap-3 sm:grid-cols-2">
          <legend className="mb-2 font-semibold">
            {t("Zahlung", "Payment")}
          </legend>
          {input("iban", "IBAN")}
          {input("dueDate", t("Fällig am", "Due date"), "date")}
          {input("paymentTerms", t("Zahlungsbedingungen", "Payment terms"))}
          {hasDeductions &&
            input(
              "paidAmount",
              t(
                "Tatsächlich gezahlte Abschläge (brutto)",
                "Progress payments actually received (gross)",
              ),
            )}
          {zeroTax && (
            <Select
              id="einvoice-zeroTaxCategory"
              labelText={t(
                "Steuerkategorie bei 0 %",
                "Tax category for 0% VAT",
              )}
              value={values.zeroTaxCategory}
              onChange={change("zeroTaxCategory")}
              disabled={!!exporting}
            >
              <SelectItem
                value=""
                text={t("Steuerkategorie wählen", "Select tax category")}
              />
              <SelectItem value="Z" text={t("Nullsteuersatz", "Zero rated")} />
              <SelectItem value="E" text={t("Steuerbefreit", "Exempt")} />
              <SelectItem
                value="AE"
                text={t(
                  "Steuerschuldnerschaft des Leistungsempfängers",
                  "Reverse charge",
                )}
              />
            </Select>
          )}
          {zeroTax &&
            ["E", "AE"].includes(values.zeroTaxCategory) &&
            input(
              "taxReason",
              t("Grund für die Steuerbehandlung", "Reason for tax treatment"),
            )}
        </fieldset>
        {error && (
          <div role="alert" className="gaeb-message gaeb-error">
            {error}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            kind="secondary"
            disabled={!!exporting}
            onClick={() => void download("xml")}
          >
            {t("XRechnung herunterladen", "Download XRechnung")}
          </Button>
          <Button
            disabled={!!exporting}
            loading={exporting === "pdf"}
            onClick={() => void download("pdf")}
          >
            {t("ZUGFeRD herunterladen", "Download ZUGFeRD")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
