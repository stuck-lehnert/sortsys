import { test } from "node:test";
import assert from "node:assert/strict";
import { adjustPrice, indexEntries, readCells } from "./worksheet";

test("comparison reserves stable IDs before matching unique item numbers", () => {
  const item = (key: string, oz: string) => ({
    kind: "item" as const,
    key,
    oz,
  });
  const source = item("same", "01");
  const moved = item("same", "02");
  const inserted = item("new", "01");
  const match = indexEntries([source], [inserted, moved]);
  assert.equal(match(inserted), undefined);
  assert.equal(match(moved), source);
  assert.equal(indexEntries([source], [inserted])(inserted), source);
  assert.equal(
    indexEntries([source, item("a", "01")], [inserted])(inserted),
    undefined,
  );
  assert.equal(
    indexEntries([source], [inserted, item("b", "01")])(inserted),
    undefined,
  );
});

test("price adjustments use fixed point rounding and reject impossible margins", () => {
  assert.equal(adjustPrice("1.005", "round", "0.01", 3), "1.010");
  assert.equal(adjustPrice("-1.005", "round", "0,01", 3), "-1.010");
  assert.equal(adjustPrice("80", "margin", "20", 3), "100.000");
  assert.equal(adjustPrice("80", "markup", "20", 3), "96.000");
  assert.equal(adjustPrice("1.15", "discount", "10", 2), "1.04");
  assert.throws(() => adjustPrice("1", "margin", "100", 3));
  assert.throws(() => adjustPrice("1", "round", "0", 3));
});
test("clipboard rows preserve quotes, tabs, decimal commas and the last empty cell", () => {
  assert.deepEqual(readCells('1,5\t"m²"\t2\r\n"3"\t"foo\tbar"\t\r\n'), [
    ["1,5", "m²", "2"],
    ["3", "foo\tbar", ""],
  ]);
  assert.throws(() => readCells("1\t2\n3"));
  assert.throws(() => readCells('"1\t2'));
});
