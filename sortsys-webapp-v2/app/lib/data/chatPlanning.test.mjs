import assert from "node:assert/strict";
import test from "node:test";
import { assignmentPeriods, assignmentWindow } from "./chatPlanning";

const from = "2026-11-30T00:00:00+01:00";
const to = "2026-12-01T00:00:00+01:00";
const interval = assignmentWindow({ from, to });

function assignment(projectTitle, start, end, table = "project_deployments") {
  return {
    value: {
      format: "sortsys-project-schedule-v1",
      projectTitle,
      row: {
        table,
        values: {
          id: "assignment-id",
          project_id: "project-id",
          user_id: "person-id",
          note: "Private note",
          from: start,
          to: end,
        },
      },
    },
  };
}

test("the chat can only request a bounded time interval", () => {
  for (const input of [
    { from, to, userId: "another-person" },
    { from, to, projectId: "another-project" },
    { from },
    { from: "2026-11-30T00:00:00", to },
    { from, to: from },
    { from: to, to: from },
    { from, to: "2027-02-01T00:00:00+01:00" },
  ]) {
    assert.throws(() => assignmentWindow(input));
  }
});

test("return only project title and times for intersecting assignments", () => {
  const start = "2026-11-30T10:00:00+01:00";
  const end = "2026-11-30T12:00:00+01:00";
  const previous = "2026-11-29T23:00:00+01:00";
  const assigned = [
    assignment("Lager", start, end),
    assignment("Nicht im Zeitraum", previous, from),
    assignment(undefined, previous, start),
    assignment("Erst morgen", to, "2026-12-01T09:00:00+01:00"),
  ];

  assert.deepEqual(assignmentPeriods(assigned, interval), {
    assignments: [
      { project: null, from: previous, to: start },
      { project: "Lager", from: start, to: end },
    ],
    truncated: false,
  });
});

test("use the exact interval boundary and cap the number of returned assignments", () => {
  const justBeforeEnd = "2026-11-30T23:59:59.999999+01:00";
  const end = "2026-12-01T00:01:00+01:00";
  const assigned = [
    assignment("Outside", to, end),
    ...Array.from({ length: 101 }, () => assignment("Lager", justBeforeEnd, end)),
  ];

  const result = assignmentPeriods(assigned, interval);

  assert.equal(result.assignments.length, 100);
  assert.equal(result.truncated, true);
  assert.ok(result.assignments.every((period) => period.from === justBeforeEnd));
});

test("never project absences as assignments", () => {
  const absence = assignment("Projekt", from, to, "project_unavailability_periods");

  assert.throws(() => assignmentPeriods([absence], interval));
});
