import { expect, test } from "bun:test";
import { editableRegieReportParts } from "./regieReportForm";

const report = {
  projectId: "2",
  workHoursAvailable: true,
  hoursRevision: "0",
};

function grant(projectId, facet, action) {
  return (scope, requestedFacet, requestedAction) =>
    scope === `project:${projectId}:regie-reports` &&
    facet === requestedFacet &&
    action === requestedAction;
}

test("recording the first hours and editing existing hours require different grants", () => {
  const existing = { ...report, hoursRevision: "3" };
  const create = grant("2", "personnel", "create");
  const update = grant("2", "personnel", "update");

  const personnelOnly = { material: false, hours: true };
  const readOnly = { material: false, hours: false };

  expect(editableRegieReportParts(report, create)).toEqual(personnelOnly);
  expect(editableRegieReportParts(report, update)).toEqual(readOnly);
  expect(editableRegieReportParts(existing, create)).toEqual(readOnly);
  expect(editableRegieReportParts(existing, update)).toEqual(personnelOnly);
});

test("material stays editable without personnel access; hours require the report's project", () => {
  const hidden = { ...report, workHoursAvailable: false };
  const material = grant("2", "master-data", "update");
  const materialOnly = { material: true, hours: false };
  const readOnly = { material: false, hours: false };

  expect(editableRegieReportParts(hidden, material)).toEqual(materialOnly);
  expect(editableRegieReportParts(hidden, () => true)).toEqual(materialOnly);
  expect(editableRegieReportParts(report, grant("5", "personnel", "create"))).toEqual(readOnly);
  expect(editableRegieReportParts(report, undefined)).toEqual(readOnly);
});
