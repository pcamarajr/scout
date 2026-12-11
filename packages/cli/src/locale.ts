import type { Scenario } from "./types.js";

/**
 * Per-scenario browser language. A scenario may override `config.locale` with
 * its own `locale` and/or a preference list `languages`; both are
 * context-creation parameters (never recorded steps), re-resolved from the spec
 * every run so the AI run and replay see the same browser.
 */

/** BCP 47-ish language tag: "en", "pt-BR", "zh-Hant-TW", "es-419". */
const TAG_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;

/** Validate one language tag. */
export function parseLocaleTag(raw: unknown, ctx: string, key = "locale"): string {
  const v = typeof raw === "string" ? raw.trim() : "";
  if (!TAG_RE.test(v)) {
    throw new Error(`Invalid ${key} ${JSON.stringify(raw)} in ${ctx}. Use a language tag like "en", "en-US" or "pt-BR".`);
  }
  return v;
}

/** Parse a `languages` list from YAML (array/string) or a comma-separated override line. */
export function parseLanguages(raw: unknown, ctx: string): string[] | undefined {
  if (raw == null) return undefined;
  let items: unknown[];
  if (Array.isArray(raw)) items = raw;
  else if (typeof raw === "string") {
    items = raw.trim().replace(/^\[|\]$/g, "").split(",").map((t) => t.trim()).filter(Boolean);
  } else {
    throw new Error(`Invalid languages in ${ctx}: expected a list like [es-ES, es, en].`);
  }
  if (!items.length) throw new Error(`Empty languages in ${ctx}: list at least one language tag.`);
  return [...new Set(items.map((t) => parseLocaleTag(t, ctx, "language")))];
}

/** The browser language settings a run launches with. */
export interface ResolvedLocale {
  locale?: string;
  languages?: string[];
}

/**
 * Resolves the browser language for one scenario: its own `locale` /
 * `languages` win over `config.locale`. With `languages` and no
 * `locale`, the locale is the first language; with both, the list must start
 * with the locale (a browser whose `navigator.language` disagrees with
 * `navigator.languages[0]` does not exist).
 */
export function resolveLocale(
  scenario: Pick<Scenario, "locale" | "languages" | "file" | "name">,
  configLocale: string | undefined
): ResolvedLocale {
  const languages = scenario.languages;
  const locale = scenario.locale ?? languages?.[0] ?? configLocale;
  if (scenario.locale && languages?.length && languages[0] !== scenario.locale) {
    throw new Error(
      `${scenario.file} → "${scenario.name}": languages must start with the locale "${scenario.locale}" (got [${languages.join(", ")}]).`
    );
  }
  return { ...(locale ? { locale } : {}), ...(languages?.length ? { languages } : {}) };
}
