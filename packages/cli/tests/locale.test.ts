import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { parseLanguages, parseLocaleTag, resolveLocale } from "../src/locale.js";
import { parseSpec } from "../src/specs.js";

function spec(body: string) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "scout-locale-spec-"));
  const root = path.join(cwd, ".scout", "specs");
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, "toast.scout.md");
  fs.writeFileSync(file, body);
  return () => parseSpec(file, root, cwd);
}

test("language tags and lists are validated", () => {
  assert.equal(parseLocaleTag("pt-BR", "x"), "pt-BR");
  assert.equal(parseLocaleTag("es-419", "x"), "es-419");
  assert.throws(() => parseLocaleTag("spanish please", "x"), /Invalid locale/);
  assert.deepEqual(parseLanguages("es-ES, es, en", "x"), ["es-ES", "es", "en"]);
  assert.deepEqual(parseLanguages(["en", "en"], "x"), ["en"]);
  assert.throws(() => parseLanguages("[]", "x"), /Empty languages/);
  assert.throws(() => parseLanguages("en, 12", "x"), /Invalid language/);
});

test("resolveLocale: scenario wins over config; languages default the locale", () => {
  const base = { file: "f", name: "n" };
  assert.deepEqual(resolveLocale({ ...base }, "pt-BR"), { locale: "pt-BR" });
  assert.deepEqual(resolveLocale({ ...base, locale: "en-US" }, "pt-BR"), { locale: "en-US" });
  assert.deepEqual(resolveLocale({ ...base, languages: ["es-ES", "es"] }, "pt-BR"), {
    locale: "es-ES",
    languages: ["es-ES", "es"],
  });
  assert.throws(() => resolveLocale({ ...base, locale: "en", languages: ["es"] }, undefined), /must start with the locale/);
});

test("spec frontmatter locale/languages with per-scenario overrides", () => {
  const [a, b, c] = spec(`---
locale: en-US
---

## English browser sees no toast
Open the home page; no language toast appears.

## Spanish browser sees Spanish copy
locale: es-ES
languages: es-ES, es

Open the home page; a toast in Spanish suggests the Spanish site.

## Default
languages: [en-US, en]

Open it.
`)();
  assert.equal(a.locale, "en-US");
  assert.equal(a.languages, undefined);
  assert.equal(b.locale, "es-ES");
  assert.deepEqual(b.languages, ["es-ES", "es"]);
  assert.equal(c.locale, "en-US");
  assert.deepEqual(c.languages, ["en-US", "en"]);
});

test("a spec whose languages contradict its locale fails the load", () => {
  assert.throws(spec("## A\nlocale: en\nlanguages: es, en\n\nOpen it.\n"), /must start with the locale "en"/);
  assert.throws(spec("## A\nlocale: english\n\nOpen it.\n"), /Invalid locale/);
});
