import type { Client } from "@sortsys/v2-client";
import { InvalidProtectedData, record } from "@sortsys/zerotrust/sortsys";
import { readForAssistant, type AssistantAccessReader } from "./assistantStore";
import { readOwnAssignments } from "./planningRecipients";
import { SCHEDULE_TABLES, type SchedulePayload } from "./projectScheduleData";
import { timestampInstant, timestampMicros } from "./timestamps";

const MAX_RANGE = 31n * 24n * 60n * 60n * 1_000_000n;
const MAX_ASSIGNMENTS = 100;

export function assignmentWindow(input: unknown) {
  const { from, to } = record(input, ["from", "to"]);
  const start = timestampMicros(timestampInstant(from));
  const end = timestampMicros(timestampInstant(to));
  if (start >= end || end - start > MAX_RANGE) throw new InvalidProtectedData();

  return { start, end };
}

export function assignmentPeriods(
  assigned: readonly { value: SchedulePayload }[],
  { start, end }: ReturnType<typeof assignmentWindow>,
) {
  const periods = assigned.flatMap(({ value }) => {
    const { row, projectTitle } = value;
    if (row.table !== SCHEDULE_TABLES.deployment) throw new InvalidProtectedData();

    const from = timestampInstant(row.values.from);
    const to = timestampInstant(row.values.to);
    const begins = timestampMicros(from);
    const ends = timestampMicros(to);
    if (begins >= end || ends <= start) return [];

    return [{ begins, period: { project: projectTitle ?? null, from, to } }];
  });

  periods.sort((a, b) => {
    if (a.begins === b.begins) return 0;
    return a.begins < b.begins ? -1 : 1;
  });
  return {
    assignments: periods.slice(0, MAX_ASSIGNMENTS).map(({ period }) => period),
    truncated: periods.length > MAX_ASSIGNMENTS,
  };
}

export async function readChatAssignments(
  transport: Client,
  currentAccess: AssistantAccessReader,
  input: unknown,
  signal: AbortSignal,
) {
  const interval = assignmentWindow(input);
  return readForAssistant(currentAccess, signal, async () => {
    const assigned = await readOwnAssignments(transport, signal);
    return assignmentPeriods(assigned, interval);
  });
}
