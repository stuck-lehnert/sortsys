import { expect, test } from "bun:test";
import { createBusinessRow, decodeBusinessRow } from "./rowCodec";
import { row } from "./testing/businessRow.mjs";
export { row };

test("new rows carry the snapshot schema and reject the same invalid values", () => {
  const snapshot = row("project_contacts");
  expect(createBusinessRow(snapshot.table, snapshot.values)).toEqual(snapshot);
  expect(() =>
    createBusinessRow(snapshot.table, { ...snapshot.values, contact_id: 1 }),
  ).toThrow();
});

test("private rows reject unknown fields, credential columns and imprecise integers", () => {
  const user = row("users");
  expect(() => decodeBusinessRow({ ...user, extra: "arbitrary" })).toThrow();
  expect(() =>
    decodeBusinessRow({
      ...user,
      values: { ...user.values, password: "never allowed" },
    }),
  ).toThrow();
  expect(() =>
    decodeBusinessRow(row("users", { id: 9223372036854775807 })),
  ).toThrow();
  expect(() =>
    decodeBusinessRow(row("users", { id: "9223372036854775808" })),
  ).toThrow();
  expect(
    decodeBusinessRow(row("users", { id: "9223372036854775807" })).values.id,
  ).toBe("9223372036854775807");
  expect(() =>
    decodeBusinessRow({ ...user, schema: "unknown-future-schema" }),
  ).toThrow();
});

test("monetary values retain their exact decimal representation and reject implicit rounding", () => {
  expect(
    decodeBusinessRow(
      row("commercial_cases", { net_amount: "1234567890123.45" }),
    ).values.net_amount,
  ).toBe("1234567890123.45");
  for (const invalid of [
    123.45,
    "123,45",
    "123.456",
    "12345678901234.56",
    "NaN",
    "Infinity",
    "1e10",
  ]) {
    expect(() =>
      decodeBusinessRow(row("commercial_cases", { net_amount: invalid })),
    ).toThrow();
  }
});

test("rows reject invalid dates, non-finite numbers and prototype-bearing JSON", () => {
  expect(() =>
    decodeBusinessRow(row("commercial_cases", { valid_until: "2026-02-30" })),
  ).toThrow();
  expect(() =>
    decodeBusinessRow(
      row("commercial_cases", { modified_at: "2026-02-30T12:00:00Z" }),
    ),
  ).toThrow();
  expect(() =>
    decodeBusinessRow(row("users", { cost_per_hour: Infinity })),
  ).toThrow();
  expect(() =>
    decodeBusinessRow(
      row("commercial_cases", {
        scope_item_ids: JSON.parse('{"__proto__":{"polluted":true}}'),
      }),
    ),
  ).toThrow();
  expect(() =>
    decodeBusinessRow(
      row("commercial_cases", {
        scope_item_ids: '{"__proto__":{"polluted":true}}',
      }),
    ),
  ).toThrow();
  expect(() =>
    decodeBusinessRow(
      row("commercial_cases", { scope_item_ids: '{"broken":' }),
    ),
  ).toThrow();
});

test("JSON cells retain exact nested numbers and distinguish JSON null from SQL null", () => {
  const source =
    '{"id":9223372036854775807,"amount":1234567890123.45,"items":[true,null,"ä"]}';
  expect(
    decodeBusinessRow(row("global_settings", { name: source })).values.name,
  ).toBe(source);
  expect(
    decodeBusinessRow(row("global_settings", { name: "null" })).values.name,
  ).toBe("null");
  expect(
    decodeBusinessRow(row("global_settings", { name: null })).values.name,
  ).toBeNull();
});
