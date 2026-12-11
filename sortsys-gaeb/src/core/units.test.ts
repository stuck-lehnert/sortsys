import { test } from "node:test";
import assert from "node:assert/strict";
import { gaebUnit } from "./units";

test("written unit names use GAEB abbreviations without truncating unknown units", () => {
  for (const [input, expected] of [
    ["Stück", "St"],
    ["STUECK", "St"],
    ["pauschal", "psch"],
    ["Quadratmeter", "m²"],
    ["Kubikmeter", "m³"],
    ["Stunden", "h"],
    ["pieces", "St"],
    ["meters", "m"],
    [" m² ", "m²"],
    ["Lfm", "m"],
    ["mtr", "m"],
    ["lfd. m", "m"],
    ["qm", "m²"],
    ["m2", "m²"],
    ["M^2", "m²"],
    ["cbm", "m³"],
    ["qcm", "cm²"],
    ["m2Mt", "m²Mt"],
    ["m³wo", "m³Wo"],
    ["std.", "h"],
    ["Std", "Std"],
    ["Woche", "Wo"],
    ["Sack", "Sack"],
    ["🔧🔧🔧🔧", "🔧🔧🔧🔧"],
  ])
    assert.equal(gaebUnit(input!), expected!);
  for (const input of ["unbekannt", "constructor", "toString", "🔧🔧🔧🔧🔧"])
    assert.throws(() => gaebUnit(input), /unit-too-long/);
});
