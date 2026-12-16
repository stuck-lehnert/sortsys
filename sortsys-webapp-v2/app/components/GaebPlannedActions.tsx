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
        uiText(
          "Positionen aus Vorlagen übernehmen",
          "Use items from templates",
        ),
        uiText(
          "Vergabeunterlagen zusammenstellen",
          "Assemble tender documents",
        ),
      ];
    case "84":
    case "85":
      return [uiText("Angebot versenden", "Send offer")];
    case "86":
    case "87":
      return [
        uiText("Ausführung terminieren", "Schedule work"),
        uiText("Abnahme vorbereiten", "Prepare handover"),
      ];
    case "31":
      return [
        uiText(
          "Aufmaß zur Freigabe versenden",
          "Send measurement for approval",
        ),
      ];
    case "52":
      return [
        uiText(
          "Kostenansätze als Vorlage speichern",
          "Save cost components as a template",
        ),
      ];
    case "89":
      return [
        uiText("Zahlungserinnerung erstellen", "Create payment reminder"),
        uiText("Mahnung erstellen", "Create overdue notice"),
        uiText("An Buchhaltung übergeben", "Send to accounting"),
      ];
    case "93":
      return [uiText("Preisanfrage versenden", "Send price inquiry")];
    case "94":
      return [uiText("Preisgültigkeit überwachen", "Track price validity")];
    case "96":
    case "97":
      return [
        uiText("Teillieferungen abgleichen", "Reconcile partial deliveries"),
      ];
  }
}

export function GaebPlannedActions({ phase }: { phase: GaebPhase }) {
  return (
    <MyDropdown
      ribbon
      icon={Time}
      label={uiText("Geplant", "Planned")}
      ariaLabel={uiText("Geplante Aktionen", "Planned actions")}
      items={plannedForPhase(phase).map((label) => ({ label, disabled: true }))}
    />
  );
}
