import { expect, test } from "vitest";
import { isLang, LANGUAGES } from "@samevoice/shared/languages.ts";

test("supports exactly the five planned languages", () => {
  expect(Object.keys(LANGUAGES).sort()).toEqual(["bn", "en", "hi", "kn", "te"]);
});

test("isLang accepts known codes and rejects everything else", () => {
  expect(isLang("bn")).toBe(true);
  expect(isLang("fr")).toBe(false);
  // A plain object lookup would wrongly accept this one.
  expect(isLang("toString")).toBe(false);
});
