import { decimal, decimalString, itemAmount, roundedDivide } from "./decimal";
import { escapeXml, type GaebDocument } from "./document";
import { text, type GaebLocale } from "../messages";
import { normalizeGaebUnit } from "./units";

// UNECE Recommendation 20 in the EN 16931 code list. STK is a cigarette stick.
// https://docs.peppol.eu/poacc/billing/3.0/codelist/UNECERec20/
const unitCodes = new Map(
  Object.entries({
    mm: "MMT",
    cm: "CMT",
    m: "MTR",
    km: "KMT",
    "mm²": "MMK",
    "cm²": "CMK",
    "m²": "MTK",
    "m³": "MTQ",
    kg: "KGM",
    g: "GRM",
    t: "TNE",
    l: "LTR",
    min: "MIN",
    h: "HUR",
    d: "DAY",
    Wo: "WEE",
    Mt: "MON",
    a: "ANN",
    St: "H87",
    psch: "LS",
    md: "MRD",
    mWo: "MRW",
    mMt: "MRM",
    "m²d": "MKD",
    "m²Wo": "MKW",
    "m²Mt": "MKM",
    "m³d": "MQD",
    "m³Wo": "MQW",
    "m³Mt": "MQM",
  }),
);
export function eInvoiceUnitCode(unit: string) {
  return unitCodes.get(normalizeGaebUnit(unit));
}

export type EInvoiceDetails = {
  buyerReference: string;
  sellerCountry: string;
  buyerCountry: string;
  contactName: string;
  contactPhone: string;
  contactEmail: string;
  sellerEndpoint: string;
  sellerEndpointScheme: string;
  buyerEndpoint: string;
  buyerEndpointScheme: string;
  iban: string;
  dueDate: string;
  paymentTerms: string;
  buyerOrderReference: string;
  sellerId: string;
  sellerVatId: string;
  buyerVatId: string;
  zeroTaxCategory: string;
  taxReason: string;
  paidAmount: string;
};

const countryCodes = new Map(
  Object.entries({
    deutschland: "DE",
    germany: "DE",
    österreich: "AT",
    austria: "AT",
    schweiz: "CH",
    switzerland: "CH",
    frankreich: "FR",
    france: "FR",
    niederlande: "NL",
    netherlands: "NL",
    belgien: "BE",
    belgium: "BE",
    luxemburg: "LU",
    luxembourg: "LU",
    polen: "PL",
    poland: "PL",
    tschechien: "CZ",
    czechia: "CZ",
    dänemark: "DK",
    denmark: "DK",
  }),
);
function countryCode(country: string) {
  const cleaned = country.trim();
  return countryCodes.get(cleaned.toLowerCase()) ?? cleaned.toUpperCase();
}

function invoiceNodes(doc: GaebDocument) {
  const parent = doc.child(doc.root, "Invoice");
  const seller = doc.child(parent, "InvoiceCreator");
  const buyer = doc.child(parent, "InvoiceRecipient");
  return {
    parent,
    header: doc.child(parent, "InvoiceHeader"),
    seller,
    sellerAddress: doc.child(seller, "Address"),
    buyerAddress: doc.child(buyer, "Address"),
    shares: [...(parent?.children ?? [])].filter(
      (node) =>
        node.namespaceURI === doc.namespace &&
        node.localName === "InvoiceShare",
    ),
  };
}

export function eInvoiceDefaults(doc: GaebDocument): EInvoiceDetails {
  const { sellerAddress, buyerAddress } = invoiceNodes(doc);
  const contactEmail = doc.value(sellerAddress, "Email");
  return {
    buyerReference: "",
    sellerCountry: countryCode(doc.value(sellerAddress, "Country")) || "DE",
    buyerCountry: countryCode(doc.value(buyerAddress, "Country")) || "DE",
    contactName: doc.value(sellerAddress, "Contact"),
    contactPhone: doc.value(sellerAddress, "Phone"),
    contactEmail,
    sellerEndpointScheme: "EM",
    sellerEndpoint: contactEmail,
    buyerEndpointScheme: "EM",
    buyerEndpoint: doc.value(buyerAddress, "Email"),
    iban: doc.value(doc.child(sellerAddress, "Bank"), "IBAN"),
    dueDate: "",
    paymentTerms: "",
    buyerOrderReference: "",
    sellerId: "",
    sellerVatId: doc.value(sellerAddress, "VATID"),
    buyerVatId: doc.value(buyerAddress, "VATID"),
    zeroTaxCategory: "",
    taxReason: "",
    paidAmount: "",
  };
}

function isDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith("0000"))
    return false;
  const parsed = new Date(value);
  return (
    Number.isFinite(parsed.valueOf()) &&
    parsed.toISOString().slice(0, 10) === value
  );
}

function isIban(value: string) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(value)) return false;
  const numeric = (value.slice(4) + value.slice(0, 4)).replace(
    /[A-Z]/g,
    (letter) => String(letter.charCodeAt(0) - 55),
  );
  return BigInt(numeric) % 97n === 1n;
}

const TYPE_CODES = new Map([
  ["single invoice", "380"],
  ["deduction", "875"],
  ["final account", "877"],
]);
const GUIDELINE =
  "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0";
const PROCESS = "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0";

export function prepareEInvoice(
  doc: GaebDocument,
  details: EInvoiceDetails,
  locale: GaebLocale,
) {
  const t = (de: string, en: string) => text(locale, de, en);
  const require = (condition: unknown, de: string, en: string) => {
    if (!condition) throw new Error(t(de, en));
  };
  const clean = (value: string) =>
    value.trim().replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, "");
  const present = (value: string) => !!value && !["…", "..."].includes(value);
  const { parent, header, seller, sellerAddress, buyerAddress, shares } =
    invoiceNodes(doc);
  require(doc.phase === "89" &&
    header, "Für den Export wird eine X89-Rechnung benötigt.", "An X89 invoice is required for export.");
  const number = doc.value(header, "InvoiceNo");
  const typeCode = TYPE_CODES.get(doc.value(header, "InvoiceType"));
  require(present(number) &&
    number !==
      "ENTWURF", "Die Rechnung benötigt eine Rechnungsnummer.", "The invoice needs an invoice number.");
  require(typeCode &&
    !doc.value(
      header,
      "CreditNote",
    ), "Diese X89-Rechnungsart kann noch nicht als E-Rechnung exportiert werden.", "This X89 invoice type cannot yet be exported as an e-invoice.");
  const issueDate = doc.value(header, "InvoiceDate");
  const start = doc.value(header, "ServiceProvisionStartDate");
  const end = doc.value(header, "ServiceProvisionEndDate");
  require(isDate(issueDate) &&
    isDate(start) &&
    isDate(end) &&
    start <=
      end, "Rechnungsdatum und Leistungszeitraum müssen gültig sein.", "The invoice date and service period must be valid.");
  const currency = doc.currency;
  require(Intl.supportedValuesOf("currency").includes(
    currency,
  ), "Die Rechnung benötigt einen gültigen ISO-Währungscode.", "The invoice needs a valid ISO currency code.");
  const address = (node: Element | null, country: string, label: string) => {
    const name = ["Name1", "Name2", "Name3", "Name4"]
      .map((key) => doc.value(node, key))
      .filter(present)
      .join(" ");
    const street = doc.value(node, "Street");
    const postcode = doc.value(node, "PCode");
    const city = doc.value(node, "City");
    require([name, street, postcode, city].every(
      present,
    ), `${label}: Name, Straße, Postleitzahl und Ort in der Rechnung ergänzen.`, `${label}: Complete the name, street, postcode and city in the invoice.`);
    const countryId = countryCode(country);
    require(/^[A-Z]{2}$/.test(countryId) &&
      new Intl.DisplayNames(["en"], { type: "region", fallback: "none" }).of(
        countryId,
      ) &&
      !["EU", "EZ", "UN", "ZZ"].includes(
        countryId,
      ), `${label}: Zweistelligen ISO-Ländercode angeben.`, `${label}: Enter a two-letter ISO country code.`);
    return { name, street, postcode, city, country: countryId };
  };
  const sellerParty = address(
    sellerAddress,
    details.sellerCountry,
    t("Rechnungsersteller", "Seller"),
  );
  const buyerParty = address(
    buyerAddress,
    details.buyerCountry,
    t("Rechnungsempfänger", "Buyer"),
  );
  const buyerReference = clean(details.buyerReference);
  require(buyerReference, "Leitweg-ID oder die vom Kunden vorgegebene Käuferreferenz angeben.", "Enter the Leitweg ID or buyer reference given by the customer.");

  const isEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
  const endpoint = (id: string, scheme: string, label: string) => {
    const value = clean(id);
    const valid =
      scheme === "EM"
        ? isEmail(value)
        : scheme === "0204"
          ? /^\d{2,12}-[\w-]{0,30}-\d{2}$/.test(value)
          : scheme === "0088"
            ? /^\d{13}$/.test(value)
            : false;
    require(valid, `${label}: Elektronische Adresse und Schema prüfen.`, `${label}: Check the electronic address and scheme.`);
    return { id: value, scheme };
  };
  const sellerEndpoint = endpoint(
    details.sellerEndpoint ||
      (details.sellerEndpointScheme === "EM" ? details.contactEmail : ""),
    details.sellerEndpointScheme,
    t("Rechnungsersteller", "Seller"),
  );
  const buyerEndpoint = endpoint(
    details.buyerEndpoint,
    details.buyerEndpointScheme,
    t("Rechnungsempfänger", "Buyer"),
  );
  const contact = {
    name: clean(details.contactName),
    phone: clean(details.contactPhone),
    email: clean(details.contactEmail),
  };
  require(contact.name &&
    contact.phone.replace(/\D/g, "").length >= 3 &&
    isEmail(
      contact.email,
    ), "Name, Telefonnummer und E-Mail des Verkäuferkontakts angeben.", "Enter the seller contact's name, phone number and email address.");
  const sellerVatId = clean(details.sellerVatId)
    .replace(/\s/g, "")
    .toUpperCase();
  const sellerId = clean(details.sellerId);
  const buyerVatId = clean(details.buyerVatId).replace(/\s/g, "").toUpperCase();
  const taxNumber = clean(doc.value(seller, "TaxNo"));
  const hasTaxNumber = present(taxNumber) && taxNumber !== "DEMO";
  require(sellerVatId ||
    hasTaxNumber, "Steuernummer in der Rechnung oder Umsatzsteuer-ID des Rechnungserstellers angeben.", "Provide the seller's tax number in the invoice or enter a VAT ID.");
  require(sellerVatId ||
    sellerId, "Umsatzsteuer-ID oder die vom Kunden vergebene Lieferantennummer angeben.", "Enter the seller VAT ID or the supplier number assigned by the buyer.");
  for (const id of [sellerVatId, buyerVatId]) {
    require(!id ||
      /^[A-Z]{2}[A-Z0-9]{2,14}$/.test(
        id,
      ), "Umsatzsteuer-IDs müssen mit dem zweistelligen Länderkürzel beginnen.", "VAT IDs must start with the two-letter country prefix.");
  }

  const taxShares = shares.filter(
    (node) => doc.value(node, "InvoiceShareType") === "VAT",
  );
  const basicShares = shares.filter(
    (node) => doc.value(node, "InvoiceShareType") === "basic amount",
  );
  const deductedShares = shares.filter(
    (node) => doc.value(node, "InvoiceShareType") === "amount invoices",
  );
  require(!doc.hasComplexPricing() &&
    taxShares.length === 1 &&
    basicShares.length === 1 &&
    shares.length ===
      taxShares.length + basicShares.length + deductedShares.length &&
    ![...doc.xml.getElementsByTagNameNS(doc.namespace, "Totals")].some((node) =>
      ["DiscountPcnt", "DiscountAmt"].some(
        (key) => decimal(doc.value(node, key) || "0", 6) !== 0n,
      ),
    ), "Diese Preis- oder Steuerstruktur lässt sich derzeit nicht eindeutig exportieren.", "This pricing or tax structure cannot currently be exported unambiguously.");
  const rate = decimal(doc.value(taxShares[0], "Percent"), 6);
  require(rate >= 0n &&
    rate <=
      100_000_000n, "Den Umsatzsteuersatz prüfen.", "Check the VAT rate.");
  const taxCategory = rate > 0n ? "S" : details.zeroTaxCategory;
  require(rate > 0n ||
    ["Z", "E", "AE"].includes(
      taxCategory,
    ), "Für 0 % Umsatzsteuer die zutreffende Steuerkategorie wählen.", "Select the applicable tax category for 0% VAT.");
  const taxReason = ["E", "AE"].includes(taxCategory)
    ? clean(details.taxReason)
    : "";
  require(!["E", "AE"].includes(taxCategory) ||
    taxReason, "Einen Grund für die Steuerbefreiung oder die Steuerschuldnerschaft des Leistungsempfängers angeben.", "Provide the reason for the exemption or reverse charge.");
  require(taxCategory !== "AE" ||
    (sellerVatId &&
      buyerVatId), "Für die Steuerschuldnerschaft des Leistungsempfängers beide Umsatzsteuer-IDs angeben.", "Enter both VAT IDs for reverse charge.");

  const lines = doc.items
    .filter((item) => doc.isBillableItem(item.element))
    .map((item) => {
      const unit = doc.value(item.element, "QU");
      const unitCode = eInvoiceUnitCode(unit);
      require(unitCode, `Position ${item.oz}: Für „${unit || "–"}“ fehlt eine eindeutige UNECE-Einheit.`, `Item ${item.oz}: No unambiguous UNECE unit for “${unit || "–"}”.`);
      const quantity =
        doc.value(item.element, "LumpSumItem") === "Yes"
          ? "1"
          : doc.quantity(item);
      const price = doc.unitPrice(item);
      const discount = doc.value(item.element, "DiscountPcnt") || "0";
      require(present(item.title) &&
        !!quantity &&
        !!price &&
        decimal(price, 3) >=
          0n, `Position ${item.oz}: Bezeichnung, Menge und Einheitspreis prüfen.`, `Item ${item.oz}: Check the name, quantity and unit price.`);
      const amount = decimal(itemAmount(quantity, price, discount), 2);
      const allowance = decimal(itemAmount(quantity, price), 2) - amount;
      require(allowance >= 0n &&
        (!doc.amount(item) ||
          decimal(doc.amount(item), 2) ===
            amount), `Position ${item.oz}: Berechnete und ausgewiesene Beträge stimmen nicht überein.`, `Item ${item.oz}: The calculated and stated amounts do not match.`);
      return {
        id: item.oz,
        unit,
        unitCode: unitCode!,
        quantity: decimalString(decimal(quantity, 3), 3),
        price: decimalString(decimal(price, 3), 3),
        amount,
        allowance,
        name: item.title,
        description: doc
          .richGroups(item)
          .map((group) => group.text.trim())
          .filter((value) => value && value !== item.title)
          .join("\n"),
      };
    });
  require(lines.length, "Die Rechnung benötigt mindestens eine abrechenbare Position.", "The invoice needs at least one billable item.");
  const net = lines.reduce((sum, line) => sum + line.amount, 0n);
  const tax = roundedDivide(net * rate, 100_000_000n);
  const gross = net + tax;
  const deducted = deductedShares.reduce(
    (sum, node) => sum + decimal(doc.value(node, "Total"), 2),
    0n,
  );
  const payments = doc.descendants(parent!, "PaymentMade");
  const paidInDocument = payments.reduce(
    (sum, node) =>
      sum +
      decimal(doc.value(node, "Total"), 2) +
      decimal(doc.value(node, "TotalVAT"), 2),
    0n,
  );
  const paid = details.paidAmount.trim()
    ? decimal(details.paidAmount, 2)
    : paidInDocument;
  const payable = gross - paid;
  require(paid === deducted &&
    paid >= 0n &&
    payable >=
      0n, "Die bestätigten Bruttozahlungen müssen den in der X89 abgezogenen Beträgen entsprechen.", "Confirmed gross payments must match the deductions in the X89 invoice.");
  const statedTax = doc.value(taxShares[0], "Total");
  require(decimal(doc.value(basicShares[0], "Total"), 2) === net &&
    (!statedTax || decimal(statedTax, 2) === tax) &&
    decimal(doc.value(parent, "TotalGross"), 2) ===
      payable, "Die Summen der X89 weichen von den abrechenbaren Positionen ab. Die Rechnung vor dem Export prüfen.", "The X89 totals differ from its billable items. Review the invoice before exporting.");
  const dueDate = clean(details.dueDate);
  const paymentTerms = clean(details.paymentTerms);
  const iban = details.iban.replace(/\s/g, "").toUpperCase();
  require(!dueDate ||
    (isDate(dueDate) &&
      dueDate >=
        issueDate), "Ein gültiges Fälligkeitsdatum ab dem Rechnungsdatum angeben.", "Enter a valid due date on or after the invoice date.");
  require(payable === 0n ||
    dueDate ||
    paymentTerms, "Fälligkeit oder Zahlungsbedingungen angeben.", "Enter a due date or payment terms.");
  require(isIban(
    iban,
  ), "Eine gültige IBAN für die Zahlung per Überweisung angeben.", "Enter a valid IBAN for payment by credit transfer.");

  const preceding = doc.descendants(parent!, "InvoiceMadeOut").map((node) => ({
    id: doc.value(node, "InvoiceNo"),
    date: doc.value(node, "InvoiceDate"),
  }));
  require(preceding.every(
    (reference) => reference.id && isDate(reference.date),
  ), "Rechnungsnummer und Datum der vorausgegangenen Rechnungen prüfen.", "Check the numbers and dates of the preceding invoices.");
  return {
    number,
    typeCode: typeCode!,
    issueDate,
    start,
    end,
    currency,
    buyerReference,
    seller: {
      ...sellerParty,
      endpoint: sellerEndpoint,
      vatId: sellerVatId,
      taxNumber: hasTaxNumber ? taxNumber : "",
      id: sellerId,
      contact,
    },
    buyer: { ...buyerParty, endpoint: buyerEndpoint, vatId: buyerVatId },
    buyerOrderReference: clean(details.buyerOrderReference),
    lines,
    rate: decimalString(rate, 6),
    taxCategory,
    taxReason,
    net,
    tax,
    gross,
    paid,
    payable,
    iban,
    dueDate,
    paymentTerms,
    preceding,
  };
}

export type EInvoice = ReturnType<typeof prepareEInvoice>;

const amount = (value: bigint) => decimalString(value, 2);
const tag = (name: string, value: string) =>
  value ? `<ram:${name}>${escapeXml(value)}</ram:${name}>` : "";
const date = (type: "udt" | "qdt", value: string) =>
  `<${type}:DateTimeString format="102">${value.replaceAll("-", "")}</${type}:DateTimeString>`;

// XRechnung 3.0.2 (CII / D16B).
// https://xeinkauf.de/app/uploads/2024/07/XRechnung-v3.0.2.pdf
export function xRechnungXml(invoice: EInvoice): string {
  const party = (party: EInvoice["buyer"], seller?: EInvoice["seller"]) =>
    [
      seller ? tag("ID", seller.id) : "",
      tag("Name", party.name),
      seller
        ? `<ram:DefinedTradeContact>
      ${tag("PersonName", seller.contact.name)}
      <ram:TelephoneUniversalCommunication>${tag("CompleteNumber", seller.contact.phone)}</ram:TelephoneUniversalCommunication>
      <ram:EmailURIUniversalCommunication>${tag("URIID", seller.contact.email)}</ram:EmailURIUniversalCommunication>
    </ram:DefinedTradeContact>`
        : "",
      `<ram:PostalTradeAddress>${tag("PostcodeCode", party.postcode)}${tag("LineOne", party.street)}${tag("CityName", party.city)}${tag("CountryID", party.country)}</ram:PostalTradeAddress>`,
      `<ram:URIUniversalCommunication><ram:URIID schemeID="${escapeXml(party.endpoint.scheme)}">${escapeXml(party.endpoint.id)}</ram:URIID></ram:URIUniversalCommunication>`,
      party.vatId
        ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${escapeXml(party.vatId)}</ram:ID></ram:SpecifiedTaxRegistration>`
        : "",
      seller?.taxNumber
        ? `<ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">${escapeXml(seller.taxNumber)}</ram:ID></ram:SpecifiedTaxRegistration>`
        : "",
    ].join("");
  const tax = `${tag("TypeCode", "VAT")}${tag("CategoryCode", invoice.taxCategory)}${tag("RateApplicablePercent", invoice.rate)}`;
  const lines = invoice.lines
    .map(
      (line) => `<ram:IncludedSupplyChainTradeLineItem>
    <ram:AssociatedDocumentLineDocument>${tag("LineID", line.id)}</ram:AssociatedDocumentLineDocument>
    <ram:SpecifiedTradeProduct>${tag("Name", line.name)}${tag("Description", line.description)}</ram:SpecifiedTradeProduct>
    <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice>${tag("ChargeAmount", line.price)}</ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
    <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="${line.unitCode}">${line.quantity}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
    <ram:SpecifiedLineTradeSettlement>
      <ram:ApplicableTradeTax>${tax}</ram:ApplicableTradeTax>
      ${line.allowance ? `<ram:SpecifiedTradeAllowanceCharge><ram:ChargeIndicator><udt:Indicator>false</udt:Indicator></ram:ChargeIndicator>${tag("ActualAmount", amount(line.allowance))}${tag("Reason", "Positionsnachlass")}</ram:SpecifiedTradeAllowanceCharge>` : ""}
      <ram:SpecifiedTradeSettlementLineMonetarySummation>${tag("LineTotalAmount", amount(line.amount))}</ram:SpecifiedTradeSettlementLineMonetarySummation>
    </ram:SpecifiedLineTradeSettlement>
  </ram:IncludedSupplyChainTradeLineItem>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100" xmlns:qdt="urn:un:unece:uncefact:data:standard:QualifiedDataType:100">
  <rsm:ExchangedDocumentContext>
    <ram:BusinessProcessSpecifiedDocumentContextParameter>${tag("ID", PROCESS)}</ram:BusinessProcessSpecifiedDocumentContextParameter>
    <ram:GuidelineSpecifiedDocumentContextParameter>${tag("ID", GUIDELINE)}</ram:GuidelineSpecifiedDocumentContextParameter>
  </rsm:ExchangedDocumentContext>
  <rsm:ExchangedDocument>${tag("ID", invoice.number)}${tag("TypeCode", invoice.typeCode)}<ram:IssueDateTime>${date("udt", invoice.issueDate)}</ram:IssueDateTime></rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    ${lines}
    <ram:ApplicableHeaderTradeAgreement>
      ${tag("BuyerReference", invoice.buyerReference)}
      <ram:SellerTradeParty>${party(invoice.seller, invoice.seller)}</ram:SellerTradeParty>
      <ram:BuyerTradeParty>${party(invoice.buyer)}</ram:BuyerTradeParty>
      ${invoice.buyerOrderReference ? `<ram:BuyerOrderReferencedDocument>${tag("IssuerAssignedID", invoice.buyerOrderReference)}</ram:BuyerOrderReferencedDocument>` : ""}
    </ram:ApplicableHeaderTradeAgreement>
    <ram:ApplicableHeaderTradeDelivery/>
    <ram:ApplicableHeaderTradeSettlement>
      ${tag("InvoiceCurrencyCode", invoice.currency)}
      <ram:SpecifiedTradeSettlementPaymentMeans>${tag("TypeCode", "30")}<ram:PayeePartyCreditorFinancialAccount>${tag("IBANID", invoice.iban)}</ram:PayeePartyCreditorFinancialAccount></ram:SpecifiedTradeSettlementPaymentMeans>
      <ram:ApplicableTradeTax>
        ${tag("CalculatedAmount", amount(invoice.tax))}${tag("TypeCode", "VAT")}${tag("ExemptionReason", invoice.taxReason)}${tag("BasisAmount", amount(invoice.net))}${tag("CategoryCode", invoice.taxCategory)}${tag("RateApplicablePercent", invoice.rate)}
      </ram:ApplicableTradeTax>
      <ram:BillingSpecifiedPeriod><ram:StartDateTime>${date("udt", invoice.start)}</ram:StartDateTime><ram:EndDateTime>${date("udt", invoice.end)}</ram:EndDateTime></ram:BillingSpecifiedPeriod>
      ${invoice.dueDate || invoice.paymentTerms ? `<ram:SpecifiedTradePaymentTerms>${tag("Description", invoice.paymentTerms)}${invoice.dueDate ? `<ram:DueDateDateTime>${date("udt", invoice.dueDate)}</ram:DueDateDateTime>` : ""}</ram:SpecifiedTradePaymentTerms>` : ""}
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        ${tag("LineTotalAmount", amount(invoice.net))}
        ${tag("TaxBasisTotalAmount", amount(invoice.net))}
        <ram:TaxTotalAmount currencyID="${escapeXml(invoice.currency)}">${amount(invoice.tax)}</ram:TaxTotalAmount>
        ${tag("GrandTotalAmount", amount(invoice.gross))}
        ${invoice.paid ? tag("TotalPrepaidAmount", amount(invoice.paid)) : ""}
        ${tag("DuePayableAmount", amount(invoice.payable))}
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
      ${invoice.preceding.map((reference) => `<ram:InvoiceReferencedDocument>${tag("IssuerAssignedID", reference.id)}<ram:FormattedIssueDateTime>${date("qdt", reference.date)}</ram:FormattedIssueDateTime></ram:InvoiceReferencedDocument>`).join("")}
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>
`;
}
