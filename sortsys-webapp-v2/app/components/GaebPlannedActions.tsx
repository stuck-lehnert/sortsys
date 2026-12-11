import Time from "@carbon/icons-react/es/Time";
import type { GaebPhase } from "@sortsys/gaeb";
import { uiText } from "~/lib/i18n";
import { MyDropdown } from "./MyDropdown";

function plannedForPhase(phase: GaebPhase) {
  switch (phase) {
    case "80":
    case "81":
    case "82":
    case "83":
      return [
        uiText("Leistungsverzeichnisse vergleichen", "Compare bills of quantities"),
        uiText("Positionen aus Vorlagen übernehmen", "Use items from templates"),
        uiText("Vergabeunterlagen zusammenstellen", "Assemble tender documents"),
      ];
    case "84":
    case "85":
      return [
        uiText("Angebot versenden", "Send offer"),
        uiText("Wiedervorlage anlegen", "Schedule a follow-up"),
        uiText("Zahlungsbedingungen festlegen", "Set payment terms"),
      ];
    case "86":
    case "87":
      return [
        uiText("Ausführung terminieren", "Schedule work"),
        uiText("Abnahme vorbereiten", "Prepare handover"),
      ];
    case "31":
      return [
        uiText("Aufmaß mit Plan verknüpfen", "Link measurement to a drawing"),
        uiText("Aufmaß zur Freigabe versenden", "Send measurement for approval"),
      ];
    case "52":
      return [
        uiText("Kalkulationsstände vergleichen", "Compare estimate revisions"),
        uiText("Soll- und Ist-Kosten vergleichen", "Compare estimated and actual costs"),
      ];
    case "89":
      return [
        uiText("Zahlungserinnerung erstellen", "Create payment reminder"),
        uiText("Mahnung erstellen", "Create overdue notice"),
        uiText("Zahlungsbedingungen festlegen", "Set payment terms"),
        uiText("An Buchhaltung übergeben", "Send to accounting"),
      ];
    case "93":
      return [
        uiText("Preisanfrage versenden", "Send price inquiry"),
        uiText("Angebotsfrist überwachen", "Track quote deadline"),
      ];
    case "94":
      return [
        uiText("Preisverlauf anzeigen", "View price history"),
        uiText("Preisgültigkeit überwachen", "Track price validity"),
      ];
    case "96":
    case "97":
      return [
        uiText("Liefertermin überwachen", "Track delivery date"),
        uiText("Wareneingang erfassen", "Record receipt of goods"),
      ];
  }
}

export function GaebPlannedActions({ phase }: { phase: GaebPhase }) {
  return (
    <MyDropdown
      size="sm"
      icon={Time}
      label={uiText("Geplant", "Planned")}
      ariaLabel={uiText("Geplante Aktionen", "Planned actions")}
      items={plannedForPhase(phase).map((label) => ({ label, disabled: true }))}
    />
  );
}
