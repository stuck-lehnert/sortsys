import { AFRelationship, PDFDocument, PDFName, PDFString } from "pdf-lib";
import { decimalString } from "./decimal";
import { escapeXml } from "./document";
import type { EInvoice } from "./eInvoice";
import { compileTypst } from "./print";
import { text, type GaebLocale } from "../messages";

const attachment = "xrechnung.xml";
const schema = "urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#";
const metadata = [
  ["DocumentFileName", attachment, "Name of the embedded XML invoice document"],
  ["DocumentType", "INVOICE", "Type of the hybrid document"],
  ["Version", "3.0", "Version of the referenced XRechnung profile"],
  ["ConformanceLevel", "XRECHNUNG", "Profile of the embedded XML invoice"],
] as const;

export async function embedXRechnung(
  pdfBytes: Uint8Array,
  xml: string,
  profile: Uint8Array,
  title: string,
) {
  const pdf = await PDFDocument.load(pdfBytes, { updateMetadata: false });
  pdf.context.trailerInfo.Info = undefined;
  const icc = pdf.context.register(pdf.context.flateStream(profile, { N: 3 }));
  pdf.catalog.set(
    PDFName.of("OutputIntents"),
    pdf.context.obj([
      {
        Type: "OutputIntent",
        S: "GTS_PDFA1",
        OutputConditionIdentifier: PDFString.of("sRGB IEC61966-2.1"),
        DestOutputProfile: icc,
      },
    ]),
  );
  await pdf.attach(new TextEncoder().encode(xml), attachment, {
    mimeType: "text/xml",
    description: "XRechnung",
    afRelationship: AFRelationship.Alternative,
    modificationDate: new Date(),
  });
  // FeRD's XRECHNUNG reference profile uses the invoice file, AFRelationship
  // and XMP extension described in the ZUGFeRD specification.
  // https://www.ferd-net.de/standards/zugferd-faq
  const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
<pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance>
</rdf:Description>
<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escapeXml(title)}</rdf:li></rdf:Alt></dc:title>
<dc:format>application/pdf</dc:format>
</rdf:Description>
<rdf:Description rdf:about="" xmlns:fx="${schema}">
${metadata.map(([key, value]) => `<fx:${key}>${value}</fx:${key}>`).join("\n")}
</rdf:Description>
<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
<pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource">
<pdfaSchema:schema>Factur-X PDF/A Extension Schema</pdfaSchema:schema>
<pdfaSchema:namespaceURI>${schema}</pdfaSchema:namespaceURI>
<pdfaSchema:prefix>fx</pdfaSchema:prefix>
<pdfaSchema:property><rdf:Seq>
${metadata
  .map(
    ([key, , description]) => `<rdf:li rdf:parseType="Resource">
<pdfaProperty:name>${key}</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType>
<pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>${description}</pdfaProperty:description>
</rdf:li>`,
  )
  .join("\n")}
</rdf:Seq></pdfaSchema:property>
</rdf:li></rdf:Bag></pdfaExtension:schemas>
</rdf:Description>
</rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  pdf.catalog.set(
    PDFName.of("Metadata"),
    pdf.context.register(
      pdf.context.stream(new TextEncoder().encode(xmp), {
        Type: "Metadata",
        Subtype: "XML",
      }),
    ),
  );
  return pdf.save();
}

export function eInvoiceTypst(invoice: EInvoice, locale: GaebLocale) {
  const t = (de: string, en: string) => text(locale, de, en);
  // Dynamic strings are Typst string literals. Never interpolate invoice text as markup.
  const label = (value: string) => `[#text(${JSON.stringify(value)})]`;
  const money = (value: bigint) =>
    `${decimalString(value, 2)} ${invoice.currency}`;
  const field = (name: string, value: string) =>
    value
      ? `#block[#strong${label(name)} #text(${JSON.stringify(value)})]`
      : "";
  const address = (party: EInvoice["buyer"], title: string) => `[
    #strong${label(title)} \\
    #strong${label(party.name)} \\
    #text(${JSON.stringify(party.street)}) \\
    #text(${JSON.stringify(`${party.postcode} ${party.city}, ${party.country}`)})
  ]`;
  const kind =
    invoice.typeCode === "875"
      ? t("Abschlagsrechnung", "Progress invoice")
      : invoice.typeCode === "877"
        ? t("Schlussrechnung", "Final invoice")
        : t("Rechnung", "Invoice");
  const headings = [
    "Pos.",
    t("Leistung", "Work item"),
    t("Menge", "Quantity"),
    t("Einzelpreis", "Unit price"),
    t("Netto", "Net"),
  ];
  const rows = invoice.lines.map((line) => {
    const details = [
      line.name,
      line.description,
      line.allowance
        ? t("Positionsnachlass", "Line allowance") +
          ": " +
          money(line.allowance)
        : "",
    ]
      .filter(Boolean)
      .join("\n");
    return [
      line.id,
      details,
      `${line.quantity} ${line.unit}`,
      line.price,
      money(line.amount),
    ]
      .map(label)
      .join(", ");
  });
  return `
#set page(paper: "a4", margin: (x: 18mm, y: 17mm), numbering: "1")
#set text(font: "Nimbus Sans L", size: 10pt, lang: "${locale}")
#set document(title: ${JSON.stringify(`${kind} ${invoice.number}`)})
#text(size: 23pt, weight: "bold")${label(`${kind} ${invoice.number}`)}
#v(8pt)
#grid(columns: (1fr, 1fr), gutter: 15pt,
  ${address(invoice.seller, t("Rechnungsersteller", "Seller"))},
  ${address(invoice.buyer, t("Rechnungsempfänger", "Buyer"))},
)
#v(8pt)
${field(t("Rechnungsdatum", "Invoice date"), invoice.issueDate)}
${field(t("Leistungszeitraum", "Service period"), `${invoice.start} – ${invoice.end}`)}
${field(t("Käuferreferenz", "Buyer reference"), invoice.buyerReference)}
${field(t("Bestellnummer", "Purchase order"), invoice.buyerOrderReference)}
${field(t("Steuernummer", "Tax number"), invoice.seller.taxNumber)}
${field(t("Umsatzsteuer-ID", "Seller VAT ID"), invoice.seller.vatId)}
${field(t("Umsatzsteuer-ID des Kunden", "Buyer VAT ID"), invoice.buyer.vatId)}
#v(8pt)
#table(columns: (15mm, 1fr, 24mm, 24mm, 28mm), align: (left, left, right, right, right), inset: 5pt,
  stroke: (x: none, y: 0.4pt + luma(200)),
  table.header(${headings.map((heading) => `[#strong${label(heading)}]`).join(", ")}),
  ${rows.join(",\n")}
)
#v(8pt)
#align(right)[
  ${field(t("Netto", "Net"), money(invoice.net))}
  ${field(t("Umsatzsteuer", "VAT") + ` ${Number(invoice.rate)} %`, money(invoice.tax))}
  ${field(t("Rechnungsbetrag brutto", "Gross total"), money(invoice.gross))}
  ${invoice.paid ? field(t("Bereits gezahlt", "Already paid"), money(invoice.paid)) : ""}
  ${field(t("Zahlbetrag", "Amount due"), money(invoice.payable))}
]
${field(t("Steuerhinweis", "Tax note"), invoice.taxReason)}
${field(t("Fällig am", "Due date"), invoice.dueDate)}
${field(t("Zahlungsbedingungen", "Payment terms"), invoice.paymentTerms)}
${field("IBAN", invoice.iban)}
${field(t("Ansprechpartner", "Contact"), [invoice.seller.contact.name, invoice.seller.contact.phone, invoice.seller.contact.email].join(" · "))}
${field(t("Vorausgegangene Rechnungen", "Preceding invoices"), invoice.preceding.map((reference) => `${reference.id} (${reference.date})`).join(", "))}
`;
}

export async function renderZugferd(
  invoice: EInvoice,
  xml: string,
  locale: GaebLocale,
) {
  const profileUrl = new URL(
    "../assets/color/sRGB-v2-micro.icc",
    import.meta.url,
  );
  const response = await fetch(profileUrl);
  if (!response.ok) throw new Error("PDF color profile unavailable");
  const profile = new Uint8Array(await response.arrayBuffer());
  const pdf = await compileTypst(eInvoiceTypst(invoice, locale));
  return embedXRechnung(pdf, xml, profile, invoice.number);
}
