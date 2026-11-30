import type { NetworkMatcher, StatusClass } from "../types.js";

/**
 * A network request observed during a run, logged when it is sent and updated
 * when its response (if any) arrives. Bodies are read lazily because most
 * assertions only match on method/URL/status and reading every body would be
 * wasteful — and some response bodies are unreadable.
 */
export interface CapturedRequest {
  method: string;
  url: string;
  /** HTTP status; 0 for a request that never got a response (aborted). */
  status: number;
  /**
   * False while the request has no response: still in flight, failed, or
   * fire-and-forget (a beacon on pagehide). Omitted = it has one. A matcher
   * with `status` never matches an entry where this is false.
   */
  responded?: boolean;
  /** Resolves the response body text; should never throw (return "" on failure). */
  getBody: () => Promise<string>;
  /** The request body (postData), capped; "" when there is none. Should never throw. */
  getRequestBody?: () => string;
  /** True when a `failNetwork` step aborted/fulfilled this request (not real traffic). */
  injected?: boolean;
  /** Network error text for an aborted request (e.g. "net::ERR_FAILED"). */
  failure?: string;
}

/** A console message captured from the page (console.* + uncaught errors). */
export interface ConsoleMessage {
  type: string;
  text: string;
}

export interface MatchResult {
  ok: boolean;
  reason?: string;
}

/**
 * Compiles a URL glob into a RegExp. `*` matches within a path segment, `**`
 * matches across segments, and `{a,b}` matches any one of the comma-separated
 * alternatives (e.g. `**\/*.{ts,m4s}` for HLS/DASH segments). The pattern is
 * unanchored, so it behaves like "contains" — `**\/api/checkout` matches any
 * URL containing `/api/checkout`. `?` (and every other regex metachar) is
 * treated literally, since query strings legitimately contain `?`; a brace
 * with no comma stays literal too.
 */
export function globToRegex(glob: string): RegExp {
  return new RegExp(globSource(glob));
}

function globSource(glob: string): string {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        out += ".*";
        i++;
      } else {
        out += "[^/]*";
      }
    } else if (c === "{") {
      const close = glob.indexOf("}", i);
      const body = close > i ? glob.slice(i + 1, close) : "";
      if (body.includes(",") && !body.includes("{")) {
        out += `(?:${body.split(",").map(globSource).join("|")})`;
        i = close;
      } else {
        out += "\\{";
      }
    } else {
      out += c.replace(/[.+^${}()|[\]\\?]/g, "\\$&");
    }
  }
  return out;
}

/** Matches a status against an exact code (200) or a class ("2xx"). */
export function matchStatus(spec: number | StatusClass | undefined, status: number): boolean {
  if (spec === undefined) return true;
  if (typeof spec === "number") return status === spec;
  return Math.floor(status / 100) === Number(spec[0]);
}

/**
 * Tolerant network assertion: finds a captured request matching method + URL
 * glob + status, then (if `requestIncludes` / `responseIncludes` is set)
 * requires at least one such request whose request / response body contains
 * every listed substring. Designed to survive
 * replay despite volatile data — match on stable shape, not exact values.
 */
export async function matchNetwork(
  entries: CapturedRequest[],
  m: NetworkMatcher
): Promise<MatchResult> {
  const urlRe = globToRegex(m.urlGlob);
  // Injected faults are invisible unless asked for, so a plain assertion can
  // never pass on a response scout fabricated (and stays backward compatible).
  const wantInjected = m.injected ?? false;
  const candidates = entries.filter(
    (e) =>
      Boolean(e.injected) === wantInjected &&
      (!m.method || e.method.toUpperCase() === m.method.toUpperCase()) &&
      urlRe.test(e.url) &&
      (m.status === undefined || (e.responded !== false && matchStatus(m.status, e.status)))
  );

  const label = `${m.method ?? "ANY"} ${m.urlGlob}${m.status !== undefined ? ` (status ${m.status})` : ""}${wantInjected ? " [injected by failNetwork]" : ""}`;
  if (candidates.length === 0) {
    return { ok: false, reason: `No observed request matched ${label}.` };
  }
  const wantReq = m.requestIncludes ?? [];
  const wantRes = m.responseIncludes ?? [];
  if (!wantReq.length && !wantRes.length) return { ok: true };

  // Both lists must hold for the SAME request: a request body from one call
  // and a response body from another prove nothing about either.
  let reqHits = 0;
  for (const c of candidates) {
    if (wantReq.length) {
      const sent = c.getRequestBody?.() ?? "";
      if (!wantReq.every((s) => sent.includes(s))) continue;
      reqHits++;
    }
    if (!wantRes.length) return { ok: true };
    const body = await c.getBody();
    if (wantRes.every((s) => body.includes(s))) return { ok: true };
  }
  if (wantReq.length && reqHits === 0) {
    return {
      ok: false,
      reason: `Request ${label} happened (${candidates.length}x), but no request body contained all of: ${wantReq.join(", ")}.`,
    };
  }
  return {
    ok: false,
    reason: `Request ${label} happened, but no response contained all of: ${wantRes.join(", ")}.`,
  };
}

/**
 * Rejects a `requestIncludes` that could never prove anything: an empty
 * substring is contained in every body, so the assertion would always pass.
 * Returns the error message, or undefined when valid.
 */
export function invalidRequestIncludes(v: unknown): string | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || !v.length || v.some((s) => typeof s !== "string" || s.length === 0)) {
    return `"requestIncludes" must be a non-empty array of non-empty strings, got ${JSON.stringify(v)}.`;
  }
  return undefined;
}

/** Console errors (console.error + uncaught exceptions) minus ignored substrings. */
export function findConsoleErrors(messages: ConsoleMessage[], ignore: string[] = []): ConsoleMessage[] {
  return messages.filter(
    (msg) => msg.type === "error" && !ignore.some((pattern) => msg.text.includes(pattern))
  );
}
