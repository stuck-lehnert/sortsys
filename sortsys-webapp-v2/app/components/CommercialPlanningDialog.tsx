import { useState } from "react";
import { Button, Modal, TextInput } from "@sortsys/react-components";
import { client } from "~/lib/client";
import { commercialError, type CommercialCase } from "~/lib/commercial";
import { uiText } from "~/lib/i18n";
import { MyCallout } from "./MyCallout";
import { useSessionInfo } from "~/hooks/useSessionInfo";

const standard = {
  followUpOn: null,
  deliveryOn: null,
  receivedOn: null,
  terms: { paymentDays: 14, discountDays: 0, discountBps: 0, retentionBps: 0 },
};
export const tradeCase = (row: CommercialCase) =>
  ["procurement", "subcontract"].includes(row.kind);
export const salesCase = (row: CommercialCase) =>
  ["offer", "alternative", "variation"].includes(row.kind);

export function paymentText(row: CommercialCase) {
  const values = row.planning?.terms;
  if (!values || (!salesCase(row) && !row.kind.endsWith("invoice"))) return;
  const percent = (n: number) =>
    uiText((n / 100).toFixed(2).replace(".", ","), (n / 100).toFixed(2)) + " %";
  return [
    uiText("Zahlungsziel", "Payment term") +
      " " +
      values.paymentDays +
      uiText(" Tage", " days"),
    values.discountBps
      ? percent(values.discountBps) +
        uiText(" Skonto innerhalb von ", " discount within ") +
        values.discountDays +
        uiText(" Tagen", " days")
      : "",
    values.retentionBps
      ? uiText("Sicherheitseinbehalt", "Retention") +
        " " +
        percent(values.retentionBps)
      : "",
  ]
    .filter(Boolean)
    .join(" · ");
}
export function CommercialPlanningDialog({
  row,
  onClose,
  onSaved,
}: {
  row: CommercialCase;
  onClose: () => void;
  onSaved: () => void;
}) {
  const canManage = useSessionInfo().canDo("manage:projects");
  const [plan, change] = useState(row.planning ?? standard);
  const [until, setUntil] = useState(row.validUntil ?? "");
  const [busy, saving] = useState(false);
  const [error, setError] = useState("");
  const [fields, setFields] = useState({
    paymentDays: String(plan.terms.paymentDays),
    discountDays: String(plan.terms.discountDays),
    discountBps: String(plan.terms.discountBps / 100),
    retentionBps: String(plan.terms.retentionBps / 100),
  });
  const draft = canManage && row.status === "draft";
  const termsAllowed = salesCase(row) || row.kind.endsWith("invoice");
  const trade = tradeCase(row);
  const submit = async () => {
    if (!canManage || busy) return;
    saving(true);
    setError("");
    try {
      const terms = {
        paymentDays: Number(fields.paymentDays),
        discountDays: Number(fields.discountDays),
        discountBps: Math.round(Number(fields.discountBps) * 100),
        retentionBps: Math.round(Number(fields.retentionBps) * 100),
      };
      const [, failure] = await client.mutate("commercial.cases.plan", {
        id: row.id,
        revision: row.planningRevision ?? 0,
        validUntil: until || null,
        planning: { ...plan, terms },
      });
      if (failure) throw failure;
      void client.invalidate("commercial.cases.list");
      void client.invalidate("commercial.cases.get");
      onSaved();
      onClose();
    } catch (e) {
      setError(commercialError(e));
    } finally {
      saving(false);
    }
  };
  const input = (
    key: keyof typeof fields,
    label: string,
    max: number,
    step = 1,
  ) => (
    <TextInput
      labelText={label}
      type="number"
      min={key === "discountDays" && Number(fields.discountBps) > 0 ? 1 : 0}
      max={max}
      step={step}
      required
      disabled={!draft}
      value={fields[key]}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
        setFields({ ...fields, [key]: e.target.value })
      }
    />
  );
  const date = (
    key: "followUpOn" | "deliveryOn" | "receivedOn",
    label: string,
    enabled = true,
  ) => (
    <TextInput
      type="date"
      labelText={label}
      disabled={!canManage || !enabled}
      value={plan[key] ?? ""}
      onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
        change({ ...plan, [key]: e.target.value || null })
      }
    />
  );
  return (
    <Modal
      open
      passiveModal
      modalHeading={
        trade
          ? uiText("Lieferung und Fristen", "Delivery and deadlines")
          : termsAllowed
            ? uiText(
                "Fristen und Zahlungsbedingungen",
                "Deadlines and payment terms",
              )
            : uiText("Wiedervorlage", "Follow-up")
      }
      modalLabel={row.reference + " · " + row.title}
      closeButtonLabel={uiText("Schließen", "Close")}
      onRequestClose={onClose}
    >
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          {date("followUpOn", uiText("Wiedervorlage", "Follow-up"))}
          {(salesCase(row) || trade) && (
            <TextInput
              type="date"
              labelText={uiText("Gültig bis", "Valid until")}
              value={until}
              disabled={!draft}
              onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
                setUntil(e.target.value)
              }
            />
          )}
          {trade && date("deliveryOn", uiText("Liefertermin", "Delivery date"))}
          {trade &&
            date(
              "receivedOn",
              uiText("Wareneingang", "Goods received"),
              ["awarded", "confirmed"].includes(row.status),
            )}
          {termsAllowed && (
            <>
              {input(
                "paymentDays",
                uiText("Zahlungsziel in Tagen", "Payment period in days"),
                3650,
              )}
              {input(
                "retentionBps",
                uiText("Sicherheitseinbehalt in %", "Retention in %"),
                100,
                0.01,
              )}
              {input(
                "discountBps",
                uiText("Skonto in %", "Discount in %"),
                100,
                0.01,
              )}
              {input(
                "discountDays",
                uiText("Skontofrist in Tagen", "Discount period in days"),
                Number(fields.discountBps) ? Number(fields.paymentDays) : 0,
              )}
            </>
          )}
        </div>
        {termsAllowed && (
          <p className="text-sm text-muted">
            {uiText(
              "Skonto und Einbehalt stehen als Bedingungen im Export. Die Rechnungssumme und gebuchte Zahlungen bleiben unverändert.",
              "Discount and retention appear in the export as terms. Invoice total and posted payments remain unchanged.",
            )}
          </p>
        )}
        {error && (
          <MyCallout
            kind="error"
            title={uiText("Speichern fehlgeschlagen", "Save failed")}
          >
            {error}
          </MyCallout>
        )}
        {canManage && (
          <Button type="submit" loading={busy}>
            {uiText("Speichern", "Save")}
          </Button>
        )}
      </form>
    </Modal>
  );
}
