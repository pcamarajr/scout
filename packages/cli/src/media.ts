import type { ScenarioMedia } from "./types.js";

/**
 * Media-feature emulation is declarative, like `device`: a context-creation
 * parameter resolved from the spec (profile + frontmatter + per-`##` override,
 * merged per field) and applied at launch — never a recorded step — so the AI
 * run and every replay run in the same environment.
 *
 * Every field is validated against a closed list at parse time: a typo must
 * fail loudly, not silently leave the default media in place.
 */

/** The allowed values per media field. */
export const MEDIA_VALUES: { readonly [K in keyof Required<ScenarioMedia>]: readonly NonNullable<ScenarioMedia[K]>[] } = {
  reducedMotion: ["reduce", "no-preference"],
  colorScheme: ["light", "dark", "no-preference"],
  forcedColors: ["active", "none"],
  displayMode: ["browser", "standalone", "minimal-ui", "fullscreen"],
};

const KEYS = Object.keys(MEDIA_VALUES) as (keyof ScenarioMedia)[];

function setField(media: ScenarioMedia, key: string, value: unknown, ctx: string): void {
  if (!(KEYS as string[]).includes(key)) {
    throw new Error(`Unknown media field "${key}" in ${ctx}. Allowed: ${KEYS.join(", ")}.`);
  }
  const allowed = MEDIA_VALUES[key as keyof ScenarioMedia] as readonly string[];
  const v = typeof value === "string" ? value.trim() : value;
  if (typeof v !== "string" || !allowed.includes(v)) {
    throw new Error(`Invalid media ${key} ${JSON.stringify(value)} in ${ctx}. Allowed: ${allowed.join(", ")}.`);
  }
  (media as Record<string, string>)[key] = v;
}

/** Validate + normalize a media object (YAML frontmatter or profile config). */
export function validateMedia(raw: unknown, ctx: string): ScenarioMedia {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`Invalid media in ${ctx}: expected an object with ${KEYS.join(", ")}.`);
  }
  const media: ScenarioMedia = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) setField(media, key, value, ctx);
  return media;
}

/** Parse the frontmatter/profile `media:` block. Undefined when absent or empty. */
export function parseMediaBlock(raw: unknown, ctx: string): ScenarioMedia | undefined {
  if (raw == null) return undefined;
  const media = validateMedia(raw, ctx);
  return isEmptyMedia(media) ? undefined : media;
}

/**
 * Parse the per-`##` override line: `media: reducedMotion=reduce, displayMode=standalone`
 * (comma-separated `field=value` pairs — a heading override line can't carry YAML).
 */
export function parseInlineMedia(raw: string, ctx: string): ScenarioMedia {
  const media: ScenarioMedia = {};
  const tokens = raw.split(",").map((t) => t.trim()).filter(Boolean);
  if (!tokens.length) {
    throw new Error(`Empty "media" override in ${ctx}. Use: media: reducedMotion=reduce, displayMode=standalone.`);
  }
  for (const token of tokens) {
    const eq = token.indexOf("=");
    if (eq <= 0) throw new Error(`Invalid media token "${token}" in ${ctx}. Expected field=value.`);
    setField(media, token.slice(0, eq).trim(), token.slice(eq + 1), ctx);
  }
  return media;
}

/** Merge two media configs; `override` wins per field. Undefined when empty. */
export function mergeMedia(
  base: ScenarioMedia | undefined,
  override: ScenarioMedia | undefined
): ScenarioMedia | undefined {
  const merged: ScenarioMedia = { ...(base ?? {}), ...(override ?? {}) };
  return isEmptyMedia(merged) ? undefined : merged;
}

/** True when a media config sets nothing (so it can be treated as absent). */
export function isEmptyMedia(media: ScenarioMedia | undefined): boolean {
  return !media || KEYS.every((k) => media[k] === undefined);
}

/** Compact "field=value, …" description (reports, agent prompt). */
export function describeMedia(media: ScenarioMedia): string {
  return KEYS.filter((k) => media[k] !== undefined)
    .map((k) => `${k}=${media[k]}`)
    .join(", ");
}

/**
 * Init-script that makes `matchMedia()` answer `(display-mode: …)` as the
 * declared mode: every `(display-mode: X)` feature in a query is rewritten to
 * an always-true or always-false feature before the real `matchMedia`
 * evaluates it, so compound queries (`screen and (display-mode: standalone)`,
 * comma lists) and change listeners keep working, and the returned list
 * reports the ORIGINAL query in `.media`. For "standalone" it also sets
 * `navigator.standalone = true` (the iOS Safari signal many PWAs check).
 * Chromium has no native display-mode emulation, so CSS `@media` rules are
 * NOT affected — only script checks.
 */
export function displayModeShim(mode: NonNullable<ScenarioMedia["displayMode"]>): string {
  return `(() => {
    const mode = ${JSON.stringify(mode)};
    const real = window.matchMedia.bind(window);
    const feature = /\\(\\s*display-mode\\s*:\\s*([a-z-]+)\\s*\\)/gi;
    window.matchMedia = function matchMedia(query) {
      const q = String(query);
      if (!/display-mode/i.test(q)) return real(q);
      const rewritten = q.replace(feature, (_m, v) => (v.toLowerCase() === mode ? "(min-width: 0px)" : "(not (min-width: 0px))"));
      const list = real(rewritten);
      try { Object.defineProperty(list, "media", { value: q, configurable: true }); } catch (_e) {}
      return list;
    };
    if (mode === "standalone") {
      try { Object.defineProperty(Navigator.prototype, "standalone", { configurable: true, get: () => true }); } catch (_e) {}
    }
  })();`;
}
