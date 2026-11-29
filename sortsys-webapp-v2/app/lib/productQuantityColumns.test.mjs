import { expect, test } from "bun:test";
import { formatNumber } from "./format";
import { productQuantityColumns } from "./productQuantityColumns";
import { quantityInUnit } from "./utils";

const row = { productId: "34", quantity: 12, unit: "Stk" };
const product = { baseUnit: "Stk", otherUnits: { Paket: 12 } };

function clientWith(result) {
  return {
    async query(path, input, options) {
      expect(path).toBe("products.get");
      expect(input).toEqual({ id: row.productId });
      expect(options).toEqual({ strategy: "cache-first" });
      return [result, null];
    },
  };
}

test("matched quantities show the packaging and the quantity in base units", async () => {
  const [display, base] = productQuantityColumns(clientWith(product));

  expect(await display.render(row)).toBe(`${formatNumber(1)} Paket`);
  expect(await base.render(row)).toBe(`${formatNumber(12)} Stk`);
});

test("a recorded base unit does not display a redundant base quantity", async () => {
  const [display, base] = productQuantityColumns(
    clientWith(product),
    (product, row) => quantityInUnit(product, row.quantity, row.unit),
  );

  expect(await display.render(row)).toBe(`${formatNumber(12)} Stk`);
  expect(await base.render(row)).toBe("-");
});

test("a recorded package takes precedence over the automatically matched unit", () => {
  const units = { ...product, otherUnits: { Paket: 12, Karton: 24 } };

  expect(quantityInUnit(units, 24, "Paket")).toEqual([2, "Paket"]);
  expect(quantityInUnit(units, 24, null)).toEqual([1, "Karton"]);
});

test("a legacy unit that is no longer available falls back to the known units", () => {
  expect(quantityInUnit(product, 15, "Palette")).toEqual([1.25, "Paket"]);
  expect(quantityInUnit(product, 13, "Palette")).toEqual([13, "Stk"]);
  expect(quantityInUnit(product, 0, undefined)).toEqual([0, "Stk"]);
});

test("quantities remain visible without inventing a unit for an unreadable product", async () => {
  const [display, base] = productQuantityColumns(clientWith(null));

  expect(await display.render(row)).toBe(`${formatNumber(12)} ???`);
  expect(await base.render(row)).toBe(formatNumber(12));
});
