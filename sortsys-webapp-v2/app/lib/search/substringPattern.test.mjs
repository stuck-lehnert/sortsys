import { expect, test } from "bun:test";
import { substringPattern } from "./substringPattern";

test("no filter for absent or blank input, but spaces in a search term are significant", () => {
  expect(substringPattern(null)).toBeNull();
  expect(substringPattern(" \t")).toBeNull();

  const matches = substringPattern(" über ");

  expect(matches("Weg ÜBER Hof")).toBe(true);
  expect(matches("Über Hof")).toBe(false);
});

test("percent crosses any number of characters and underscore consumes one code point", () => {
  const matches = substringPattern("ANG%_6");

  expect(matches("aNg-2\n6")).toBe(true);
  expect(matches("ANG6")).toBe(false);
  expect(matches("ANG🔧6")).toBe(true);
  expect(substringPattern("a_b")("a🔧b")).toBe(true);
  expect(substringPattern("a_b")("a🔧🔧b")).toBe(false);
  expect(substringPattern("%%")("")).toBe(true);
});

test("backslash quotes wildcards, backslash and the added trailing percent", () => {
  expect(substringPattern("\\_\\%")("ANG_%-26")).toBe(true);
  expect(substringPattern("\\_\\%")("ANG-X-26")).toBe(false);
  expect(substringPattern("ANG\\\\26")("ANG\\26")).toBe(true);
  expect(substringPattern("26\\")("ANG-26%")).toBe(true);
  expect(substringPattern("26\\")("ANG-26%-Teil")).toBe(false);
});

test("punctuation outside the wildcard syntax is literal", () => {
  expect(substringPattern("(x.1)")("Los (X.1)")).toBe(true);
  expect(substringPattern("(x.1)")("Los (X-1)")).toBe(false);
});

test("case normalization keeps one code point per wildcard character", () => {
  expect(substringPattern("οσ")("Montage ΟΣ")).toBe(true);
  expect(substringPattern("ος")("Montage ΟΣ")).toBe(false);
  expect(substringPattern("_st")("İstanbul")).toBe(true);
  expect(substringPattern("Montage _σ")("Montage ΟΣ")).toBe(true);
  expect(substringPattern("Montage _ς")("Montage ΟΣ")).toBe(false);
});
