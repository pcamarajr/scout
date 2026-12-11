import { invalidRequestIncludes } from "./network-match.js";
import { FAULT_RESOURCE_TYPES, type FaultResourceType, type NetworkFault, type Step } from "../types.js";

/** Every step kind a recorded script may contain — the closed `Step` union. */
export const STEP_KINDS: ReadonlySet<Step["kind"]> = new Set<Step["kind"]>([
  "navigate",
  "click",
  "fill",
  "select",
  "press",
  "wheel",
  "drag",
  "tap",
  "swipe",
  "goBack",
  "goForward",
  "waitForText",
  "waitForUrl",
  "assertVisible",
  "assertNotVisible",
  "assertState",
  "assertUrl",
  "assertFocused",
  "assertNetwork",
  "assertNoConsoleErrors",
  "assertConsoleMessage",
  "switchTab",
  "failNetwork",
  "setOffline",
  "screenshot",
]);

/** Status a `failNetwork` step in mode "status" fulfills with when none is given. */
export const DEFAULT_FAULT_STATUS = 503;

const RESOURCE_TYPES = new Set<string>(FAULT_RESOURCE_TYPES);

const isPositiveInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

/**
 * Validates and normalizes a `failNetwork` fault — from a recorded script, a
 * hand-edited one, or the agent tool. Fails loud with the offending field so a
 * typo can never become a silent no-op. Normalization makes the recorded form
 * explicit and replay-stable: `times: 1` when no scope was given, and the
 * default status written out for mode "status".
 */
export function normalizeNetworkFault(raw: unknown, ctx = "failNetwork"): NetworkFault {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`${ctx}: expected an object.`);
  }
  const o = raw as Record<string, unknown>;
  if (typeof o.urlGlob !== "string" || !o.urlGlob.trim()) {
    throw new Error(`${ctx}: "urlGlob" must be a non-empty string (e.g. "**/*.{ts,m4s}").`);
  }
  if (o.mode !== "abort" && o.mode !== "status") {
    throw new Error(`${ctx}: "mode" must be "abort" or "status", got ${JSON.stringify(o.mode)}.`);
  }
  if (o.status !== undefined) {
    if (o.mode !== "status") throw new Error(`${ctx}: "status" is only allowed with mode "status".`);
    if (!Number.isInteger(o.status) || (o.status as number) < 400 || (o.status as number) > 599) {
      throw new Error(`${ctx}: "status" must be an HTTP error code (400-599), got ${JSON.stringify(o.status)}.`);
    }
  }
  if (o.times !== undefined && o.durationMs !== undefined) {
    throw new Error(`${ctx}: set exactly one of "times" or "durationMs", not both.`);
  }
  if (o.times !== undefined && !isPositiveInt(o.times)) {
    throw new Error(`${ctx}: "times" must be a positive integer, got ${JSON.stringify(o.times)}.`);
  }
  if (o.durationMs !== undefined && !isPositiveInt(o.durationMs)) {
    throw new Error(`${ctx}: "durationMs" must be a positive integer, got ${JSON.stringify(o.durationMs)}.`);
  }
  let resourceTypes: FaultResourceType[] | undefined;
  if (o.resourceTypes !== undefined) {
    if (!Array.isArray(o.resourceTypes) || !o.resourceTypes.length) {
      throw new Error(`${ctx}: "resourceTypes" must be a non-empty array when set.`);
    }
    for (const t of o.resourceTypes) {
      if (typeof t !== "string" || !RESOURCE_TYPES.has(t)) {
        throw new Error(
          `${ctx}: unknown resource type ${JSON.stringify(t)}. Allowed: ${FAULT_RESOURCE_TYPES.join(", ")}.`
        );
      }
    }
    resourceTypes = [...new Set(o.resourceTypes as FaultResourceType[])];
  }
  const known = new Set(["kind", "urlGlob", "mode", "status", "times", "durationMs", "resourceTypes"]);
  const unknown = Object.keys(o).filter((k) => !known.has(k));
  if (unknown.length) throw new Error(`${ctx}: unknown field(s) ${unknown.join(", ")}.`);

  return {
    urlGlob: o.urlGlob,
    mode: o.mode,
    ...(o.mode === "status" ? { status: (o.status as number | undefined) ?? DEFAULT_FAULT_STATUS } : {}),
    ...(o.durationMs !== undefined ? { durationMs: o.durationMs as number } : { times: (o.times as number | undefined) ?? 1 }),
    ...(resourceTypes ? { resourceTypes } : {}),
  };
}

const isFiniteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Default length of a recorded swipe gesture, in ms. */
export const DEFAULT_SWIPE_DURATION_MS = 300;
/** Default number of touchMove events in a swipe. */
export const DEFAULT_SWIPE_STEPS = 10;

/**
 * Validates a `tap` step: exactly one of `target` or the `x`/`y` pair.
 * Returns an error message, or "" when the step is valid.
 */
export function invalidTap(o: Record<string, unknown>): string {
  const hasTarget = o.target !== undefined;
  const hasPoint = o.x !== undefined || o.y !== undefined;
  if (hasTarget === hasPoint) return 'set exactly one of "target" or "x"/"y".';
  if (hasTarget && (o.target === null || typeof o.target !== "object")) return '"target" must be an object.';
  if (hasPoint && !(isFiniteNumber(o.x) && isFiniteNumber(o.y))) return '"x" and "y" must both be numbers.';
  return "";
}

/**
 * Validates a `swipe` step. A swipe with no distance is a tap in disguise —
 * the very mistake that makes a gesture layer read a "tap" as a swipe — so it
 * is rejected. Returns an error message, or "" when the step is valid.
 */
export function invalidSwipe(o: Record<string, unknown>): string {
  for (const k of ["fromX", "fromY", "toX", "toY"]) {
    if (!isFiniteNumber(o[k])) return `"${k}" must be a number.`;
  }
  if (o.fromX === o.toX && o.fromY === o.toY) return "start and end are the same point; use a tap step instead.";
  if (o.durationMs !== undefined && !isPositiveInt(o.durationMs)) return '"durationMs" must be a positive integer.';
  if (o.steps !== undefined && !(isPositiveInt(o.steps) && (o.steps as number) >= 2)) {
    return '"steps" must be an integer >= 2.';
  }
  return "";
}

/**
 * Parses a recorded script (`.scout/scripts/<slug>@<viewport>.json`). Every
 * step must name a known kind — an unknown one used to fall through replay as
 * a silent pass — `failNetwork` steps are fully validated, and `setOffline`
 * and the optional `assertNetwork.timeout` / `requestIncludes` are checked. Other kinds are
 * passed through as recorded, so existing scripts load unchanged.
 */
export function parseSteps(raw: unknown, source = "script"): Step[] {
  if (!Array.isArray(raw)) throw new Error(`${source}: a script must be a JSON array of steps.`);
  return raw.map((step, i) => {
    const ctx = `${source} step ${i + 1}`;
    if (step === null || typeof step !== "object" || Array.isArray(step)) {
      throw new Error(`${ctx}: expected an object.`);
    }
    const kind = (step as { kind?: unknown }).kind;
    if (typeof kind !== "string" || !STEP_KINDS.has(kind as Step["kind"])) {
      throw new Error(`${ctx}: unknown step kind ${JSON.stringify(kind)}. Known: ${[...STEP_KINDS].join(", ")}.`);
    }
    if (kind === "failNetwork") return { kind, ...normalizeNetworkFault(step, `${ctx} (failNetwork)`) };
    if (kind === "setOffline" && typeof (step as { offline?: unknown }).offline !== "boolean") {
      throw new Error(`${ctx} (setOffline): "offline" must be true or false.`);
    }
    if (kind === "tap" || kind === "swipe") {
      const bad = kind === "tap" ? invalidTap(step as Record<string, unknown>) : invalidSwipe(step as Record<string, unknown>);
      if (bad) throw new Error(`${ctx} (${kind}): ${bad}`);
    }
    if (kind === "assertFocused") {
      const o = step as { target?: unknown; timeout?: unknown };
      if (o.target === null || typeof o.target !== "object") throw new Error(`${ctx} (assertFocused): "target" is required.`);
      if (o.timeout !== undefined && !(typeof o.timeout === "number" && Number.isInteger(o.timeout) && o.timeout >= 0)) {
        throw new Error(`${ctx} (assertFocused): "timeout" must be a non-negative integer (ms).`);
      }
    }
    if (kind === "assertNetwork") {
      const timeout = (step as { timeout?: unknown }).timeout;
      if (timeout !== undefined && !(typeof timeout === "number" && Number.isInteger(timeout) && timeout >= 0)) {
        throw new Error(`${ctx} (assertNetwork): "timeout" must be a non-negative integer (ms), got ${JSON.stringify(timeout)}.`);
      }
      const invalid = invalidRequestIncludes((step as { requestIncludes?: unknown }).requestIncludes);
      if (invalid) throw new Error(`${ctx} (assertNetwork): ${invalid}`);
    }
    return step as Step;
  });
}
