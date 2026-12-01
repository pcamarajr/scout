import { z } from "zod";
import type { ScoutConfig } from "../config.js";
import { FAULT_RESOURCE_TYPES, type Step, type Verdict } from "../types.js";
import { BrowserSession, buildSelectorTarget, resolveEnvValue } from "./browser.js";
import { relativizeUrl } from "./engines/types.js";
import { describeStep } from "./script-runner.js";
import { normalizeNetworkFault } from "./step-schema.js";

/** Normalized result every engine adapter maps into its own SDK shape. */
export interface ToolResult {
  text: string;
  isError?: boolean;
}

/**
 * Engine-neutral tool definition. Both the Agent SDK and the AI SDK engines
 * consume this single source of truth — neither SDK type leaks in here.
 */
export interface ScoutTool {
  name: string;
  description: string;
  /**
   * Zod object input schema. The AI SDK consumes it directly as `inputSchema`;
   * the Agent SDK adapter passes `schema.shape` (its `tool()` wants a raw shape).
   */
  schema: z.ZodObject;
  handler: (args: unknown) => Promise<ToolResult>;
}

/**
 * Context the tool factory closes over. `record` collects deterministic Steps,
 * `setVerdict` is the verdict sink (scout_verdict writes here as a side effect,
 * exactly like the original closure-over-`verdict` design), and `session`/
 * `config` drive the actual browser actions.
 */
export interface ScoutToolContext {
  session: BrowserSession;
  config: ScoutConfig;
  record: (step: Step) => void;
  setVerdict: (verdict: { verdict: Verdict; reason: string }) => void;
}

const ok = (text: string): ToolResult => ({ text });
const fail = (error: unknown): ToolResult => ({
  text: `ERROR: ${error instanceof Error ? error.message : String(error)}`,
  isError: true,
});

/**
 * Builds the browser tools + scout_verdict as engine-neutral definitions. Each
 * tool wraps a BrowserSession action, records the deterministic Step it produced
 * (via `record`), and returns an updated page snapshot so the agent can decide
 * its next move; scout_verdict writes the run's verdict through `setVerdict`.
 */
export function createScoutTools(ctx: ScoutToolContext): ScoutTool[] {
  const { session, config, record, setVerdict } = ctx;

  const afterAction = async (): Promise<string> => {
    const snap = await session.snapshot();
    return session.formatSnapshot(snap);
  };

  const define = <S extends z.ZodObject>(
    name: string,
    description: string,
    schema: S,
    handler: (args: z.infer<S>) => Promise<ToolResult>
  ): ScoutTool => ({
    name,
    description,
    schema,
    handler: (args) => handler(schema.parse(args)),
  });

  return [
    define(
      "browser_navigate",
      "Navigates to a URL (absolute or relative to the app's baseUrl). For tokens/secrets in the URL use the placeholder $ENV:VAR_NAME — resolved at runtime, never passes through you.",
      z.object({ url: z.string().describe("E.g. /login, /renew?token=$ENV:TOKEN or https://...") }),
      async ({ url }) => {
        try {
          await session.navigate(url);
          record({ kind: "navigate", url: relativizeUrl(url, config.baseUrl) });
          return ok(await afterAction());
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_snapshot",
      "Returns the current page state: URL, title, numbered interactive elements [ref] and visible text. Use it whenever you need to decide the next action.",
      z.object({}),
      async () => {
        try {
          return ok(await afterAction());
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_click",
      "Clicks the element identified by the [ref] from the last snapshot.",
      z.object({ ref: z.number().int().describe("Numeric ref from the snapshot") }),
      async ({ ref }) => {
        try {
          const before = session.tabCount();
          const target = await session.click(ref);
          record({ kind: "click", target });
          const opened =
            session.tabCount() > before
              ? "\n\n⚠️ A new tab was opened by this click. Use browser_switch_tab to interact with it before continuing."
              : "";
          return ok(`Clicked ${target.description}.${opened}\n\n${await afterAction()}`);
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_click_selector",
      'Clicks an element by data-testid (preferred) or CSS selector — use this for elements that DON\'T appear as a numbered [ref] in the snapshot because they have no ARIA role/name (a gesture/tap layer, an overlay <div data-testid="...">, a purely visual control). Prefer data-testid; it is stabler than a CSS path. Records a deterministic click step.',
      z.object({
        testId: z
          .string()
          .optional()
          .describe('Value of the element\'s data-testid attribute, e.g. "tap-layer"'),
        css: z
          .string()
          .optional()
          .describe("CSS selector, used only when there is no data-testid"),
      }),
      async ({ testId, css }) => {
        try {
          if (!testId && !css) return fail(new Error("Provide testId or css."));
          const before = session.tabCount();
          const target = await session.clickSelector({ testId, css });
          record({ kind: "click", target });
          const opened =
            session.tabCount() > before
              ? "\n\n⚠️ A new tab was opened by this click. Use browser_switch_tab to interact with it before continuing."
              : "";
          return ok(`Clicked ${target.description}.${opened}\n\n${await afterAction()}`);
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_switch_tab",
      "Switches control to another browser tab (e.g. after a click that opens a popup). Without urlGlob, goes to the most recently opened tab. With urlGlob, goes to the tab whose URL matches the pattern (* within a segment, ** across segments). Waits for the tab to load. Becomes a deterministic step.",
      z.object({
        urlGlob: z
          .string()
          .optional()
          .describe("Glob of the target tab's URL, e.g. **/booking**. Omitted = most recent tab."),
      }),
      async ({ urlGlob }) => {
        try {
          await session.switchTab(urlGlob);
          record({ kind: "switchTab", ...(urlGlob ? { urlGlob } : {}) });
          return ok(`Switched to tab: ${session.page.url()}.\n\n${await afterAction()}`);
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_fill",
      "Fills a field. For credentials/secrets use the placeholder $ENV:VAR_NAME — the real value comes from the environment and never passes through you.",
      z.object({
        ref: z.number().int(),
        value: z.string().describe("Literal text or $ENV:VAR_NAME"),
      }),
      async ({ ref, value }) => {
        try {
          const target = await session.fill(ref, resolveEnvValue(value));
          record({ kind: "fill", target, value });
          return ok(`Filled ${target.description}.`);
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_select",
      "Selects an option in a <select> by value or label.",
      z.object({ ref: z.number().int(), value: z.string() }),
      async ({ ref, value }) => {
        try {
          const target = await session.select(ref, resolveEnvValue(value));
          record({ kind: "select", target, value });
          return ok(`Selected "${value}" in ${target.description}.\n\n${await afterAction()}`);
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_press",
      "Presses a key (Enter, Escape, Tab, ArrowDown...).",
      z.object({ key: z.string() }),
      async ({ key }) => {
        try {
          await session.press(key);
          record({ kind: "press", key });
          return ok(await afterAction());
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_wheel",
      "Dispatches a scroll gesture (mouse wheel) at position (x, y) — omitted = viewport center. Positive deltaY scrolls down. Use on scroll/gesture-driven UIs (vertical feeds, carousels, swipe pagination) that don't respond to the keyboard.",
      z.object({
        deltaX: z.number().describe("Horizontal delta in px (positive = right)"),
        deltaY: z.number().describe("Vertical delta in px (positive = down)"),
        x: z.number().int().optional().describe("Gesture X position (omitted = center)"),
        y: z.number().int().optional().describe("Gesture Y position (omitted = center)"),
      }),
      async ({ deltaX, deltaY, x, y }) => {
        try {
          await session.wheel(deltaX, deltaY, x, y);
          record({
            kind: "wheel",
            deltaX,
            deltaY,
            ...(x !== undefined ? { x } : {}),
            ...(y !== undefined ? { y } : {}),
          });
          return ok(await afterAction());
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_drag",
      "Drags the mouse from (fromX, fromY) to (toX, toY) — down, movement in intermediate steps, up. Emulates swipe/drag (advancing an item in a feed, closing a bottom-sheet, slider). Coordinates in px relative to the viewport.",
      z.object({
        fromX: z.number().int(),
        fromY: z.number().int(),
        toX: z.number().int(),
        toY: z.number().int(),
      }),
      async ({ fromX, fromY, toX, toY }) => {
        try {
          await session.drag(fromX, fromY, toX, toY);
          record({ kind: "drag", fromX, fromY, toX, toY });
          return ok(await afterAction());
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_wait_for",
      "Waits for text to appear on the page OR the URL to contain a substring. Use after actions that trigger loading.",
      z.object({
        text: z.string().optional().describe("Text that should become visible"),
        urlContains: z.string().optional().describe("Substring expected in the URL"),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Timeout in ms for this wait (default 10000)"),
      }),
      async ({ text, urlContains, timeoutMs }) => {
        try {
          if (text) {
            await session.waitForText(text, timeoutMs);
            record({ kind: "waitForText", text, ...(timeoutMs ? { timeout: timeoutMs } : {}) });
          }
          if (urlContains) {
            await session.waitForUrl(urlContains, timeoutMs);
            record({
              kind: "waitForUrl",
              pattern: urlContains,
              ...(timeoutMs ? { timeout: timeoutMs } : {}),
            });
          }
          return ok(await afterAction());
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_assert",
      "Records a check of the expected behavior. Use it for EVERY scenario expectation — these assertions become the deterministic test.",
      z.object({
        visibleText: z.string().optional().describe("Text that MUST be visible"),
        notVisibleText: z.string().optional().describe("Text that must NOT be visible"),
        notVisibleWithinTestId: z
          .string()
          .optional()
          .describe(
            'For notVisibleText only: data-testid of the CONTAINER to search inside, e.g. "cart-summary". Use it when the expectation is scoped ("no error message inside THIS panel") — page-wide would trip on the same copy rendered elsewhere. The container must exist, or the assertion fails.'
          ),
        notVisibleWithinCss: z
          .string()
          .optional()
          .describe("For notVisibleText only: CSS selector of the container, used only when it has no data-testid"),
        urlContains: z.string().optional().describe("Substring the URL must contain"),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Timeout in ms for these assertions (default 10000)"),
        oneShot: z
          .boolean()
          .optional()
          .describe(
            "For visibleText only: waits for the page to settle (network idle, capped at 2s) and checks ONCE instead of polling the whole timeout. Use only when the text should already be present on the loaded page — content that arrives late (streaming, slow hydration) needs the default poll."
          ),
      }),
      async ({
        visibleText,
        notVisibleText,
        notVisibleWithinTestId,
        notVisibleWithinCss,
        urlContains,
        timeoutMs,
        oneShot,
      }) => {
        try {
          const within =
            notVisibleWithinTestId || notVisibleWithinCss
              ? buildSelectorTarget({ testId: notVisibleWithinTestId, css: notVisibleWithinCss })
              : undefined;
          // A scope with nothing to scope is a silently-ignored argument, which
          // would read to the agent as a recorded constraint. Fail loudly.
          if (within && !notVisibleText) {
            return fail(new Error("notVisibleWithinTestId/notVisibleWithinCss require notVisibleText."));
          }
          if (visibleText) {
            await session.assertVisible(visibleText, { timeout: timeoutMs, oneShot });
            record({
              kind: "assertVisible",
              text: visibleText,
              ...(timeoutMs ? { timeout: timeoutMs } : {}),
              ...(oneShot ? { oneShot: true } : {}),
            });
          }
          if (notVisibleText) {
            await session.assertNotVisible(notVisibleText, timeoutMs, within);
            record({
              kind: "assertNotVisible",
              text: notVisibleText,
              ...(timeoutMs ? { timeout: timeoutMs } : {}),
              ...(within ? { target: within } : {}),
            });
          }
          if (urlContains) {
            await session.assertUrl(urlContains, timeoutMs);
            record({
              kind: "assertUrl",
              pattern: urlContains,
              ...(timeoutMs ? { timeout: timeoutMs } : {}),
            });
          }
          return ok("Assertion passed.");
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_assert_state",
      'Records a check of an element\'s VISUAL/structural state — the check text/URL assertions can\'t express. Locate the element by data-testid (preferred) or CSS, then assert a class token (hasClass/notHasClass), an attribute, or a computed style. Its reason for being is the OPACITY toggle: a control kept in the DOM but hidden with opacity:0 — Playwright counts that as visible, so notVisibleText would false-pass. Assert hasClass "opacity-0" (or computedStyle opacity="0") for hidden, "opacity-100"/opacity="1" for shown. Becomes a deterministic test.',
      z.object({
        testId: z.string().optional().describe('data-testid of the element, e.g. "menu-toggle"'),
        css: z.string().optional().describe("CSS selector, used only when there is no data-testid"),
        hasClass: z
          .string()
          .optional()
          .describe('A class token that MUST be present, e.g. "opacity-0" (membership, not full class string)'),
        notHasClass: z.string().optional().describe('A class token that must be ABSENT, e.g. "opacity-100"'),
        attribute: z
          .object({ name: z.string(), value: z.string().optional() })
          .optional()
          .describe("Attribute that must be present; with value, must equal it (e.g. aria-expanded=true)"),
        computedStyle: z
          .object({ property: z.string(), value: z.string() })
          .optional()
          .describe('Computed style that must equal value, e.g. { property: "opacity", value: "0" }'),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Timeout in ms to poll for the state (default 10000)"),
      }),
      async ({ testId, css, hasClass, notHasClass, attribute, computedStyle, timeoutMs }) => {
        try {
          if (!testId && !css) return fail(new Error("Provide testId or css."));
          if (
            hasClass === undefined &&
            notHasClass === undefined &&
            attribute === undefined &&
            computedStyle === undefined
          ) {
            return fail(new Error("Provide at least one of hasClass/notHasClass/attribute/computedStyle."));
          }
          const target = buildSelectorTarget({ testId, css });
          await session.assertState(target, { hasClass, notHasClass, attribute, computedStyle }, timeoutMs);
          record({
            kind: "assertState",
            target,
            ...(hasClass !== undefined ? { hasClass } : {}),
            ...(notHasClass !== undefined ? { notHasClass } : {}),
            ...(attribute !== undefined ? { attribute } : {}),
            ...(computedStyle !== undefined ? { computedStyle } : {}),
            ...(timeoutMs ? { timeout: timeoutMs } : {}),
          });
          return ok("State assertion passed.");
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_inspect_logs",
      "Shows what the ACTIVE tab recorded: network requests (method, status, URL) and console messages — errors/warnings AND others (log/debug/info). Use it BEFORE browser_assert_network / browser_assert_no_console_errors / browser_assert_console_message to see what actually happened and write a tolerant assertion (match by URL pattern + status or by a STABLE part of the message, never by volatile values).",
      z.object({}),
      async () => {
        try {
          return ok(session.formatLogs());
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_assert_network",
      'Verifies that an expected network call happened. Match the request by method + URL pattern (urlGlob with *, ** and {a,b}) and, optionally, status. To check what the page SENT (e.g. an analytics event in a POST body) use requestIncludes; to check what the server answered use responseIncludes — both with STABLE substrings (field names or event names like "orderId", "signup_completed"), never volatile values (ids, timestamps). Requests are seen even with no response (navigator.sendBeacon on pagehide, aborted calls), but only when you omit status: a status only matches a request that got a response. Requests failed by browser_fail_network are EXCLUDED by default; pass injected=true to match ONLY those (aborted ones have status 0) — the way to prove the fault really fired. Waits for a matching request up to timeoutMs (default 10s). On replay steps run back to back with no think-time, so for a request that is BATCHED or DEFERRED (analytics/tracking flushed on a timer, a beacon on pagehide, a debounced save) set timeoutMs explicitly to the flush interval plus a safety margin (e.g. 5s flush → 8000+), even if it already arrived while you were recording. Becomes a deterministic test.',
      z.object({
        urlGlob: z.string().describe("URL pattern, e.g. **/api/checkout/**"),
        method: z.string().optional().describe("GET, POST, ... (omitted = any method)"),
        status: z
          .union([z.number().int(), z.enum(["2xx", "3xx", "4xx", "5xx"])])
          .optional()
          .describe("Exact status (200) or class (2xx)"),
        responseIncludes: z
          .array(z.string())
          .optional()
          .describe("Substrings that MUST appear in the response body"),
        requestIncludes: z
          .array(z.string().min(1))
          .min(1)
          .optional()
          .describe("Substrings that MUST ALL appear in the request body (postData) of ONE matching request, e.g. [\"checkout_started\"] for an analytics POST"),
        injected: z
          .boolean()
          .optional()
          .describe("true = match ONLY requests failed by browser_fail_network (proves the fault fired). Omitted = real traffic only."),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("How long to wait for a matching request (default 10000). Set it for any request that is batched, deferred or timer-driven (analytics flush, beacon on pagehide, a video segment fetched after several seconds of playback): flush interval + margin."),
      }),
      async ({ urlGlob, method, status, responseIncludes, requestIncludes, injected, timeoutMs }) => {
        try {
          await session.assertNetwork({ urlGlob, method, status, responseIncludes, requestIncludes, injected }, timeoutMs);
          record({
            kind: "assertNetwork",
            urlGlob,
            method,
            status,
            responseIncludes,
            ...(requestIncludes?.length ? { requestIncludes } : {}),
            ...(injected !== undefined ? { injected } : {}),
            ...(timeoutMs ? { timeout: timeoutMs } : {}),
          });
          return ok(
            `Network assertion passed: ${method ?? "ANY"} ${urlGlob}${status !== undefined ? ` (status ${status})` : ""}${injected ? " [injected]" : ""}.`
          );
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_fail_network",
      [
        "Simulates a TRANSIENT network failure for resilience scenarios (\"a video segment fails to load, playback keeps going\", \"the API drops once, the app retries\").",
        "Arms a fault that applies only to requests made AFTER this call, across every tab; it does not wait — call it right BEFORE the action/moment that triggers the request, then continue the flow and assert the recovered state.",
        'mode "abort" = the request fails as a network error (net::ERR_FAILED); mode "status" = it gets an HTTP error response (default 503).',
        "Scope: times=N fails the next N matching requests then stops interfering (default 1 — a single transient blip); durationMs fails EVERY match for that window (an outage). Never both.",
        "urlGlob uses the same glob as browser_assert_network (* within a segment, ** across, {a,b} alternatives), e.g. **/*.{ts,m4s} for HLS/DASH segments or **/api/feed**. Read browser_inspect_logs first to pick a pattern that matches the real URLs.",
        "resourceTypes narrows it (e.g. [\"xhr\",\"fetch\"] — HLS players load segments via xhr/fetch, not \"media\").",
        "A fault that matches NOTHING fails the run (a resilience check that never failed anything is a false pass). Confirm it fired with browser_assert_network injected=true. Becomes a deterministic step.",
      ].join(" "),
      z.object({
        urlGlob: z.string().min(1).describe("Glob over the request URL, e.g. **/*.{ts,m4s}"),
        mode: z.enum(["abort", "status"]).describe('"abort" = network error; "status" = HTTP error response'),
        status: z
          .number()
          .int()
          .min(400)
          .max(599)
          .optional()
          .describe('HTTP status for mode "status" (default 503). Not allowed with "abort".'),
        times: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Fail the next N matching requests, then stop (default 1). Exclusive with durationMs."),
        durationMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Fail every matching request for this many ms. Exclusive with times."),
        resourceTypes: z
          .array(z.enum(FAULT_RESOURCE_TYPES))
          .min(1)
          .optional()
          .describe("Only these request types, e.g. [\"xhr\",\"fetch\"]. Omitted = any type."),
      }),
      async (args) => {
        try {
          const fault = normalizeNetworkFault(args, "browser_fail_network");
          await session.failNetwork(fault);
          const step: Step = { kind: "failNetwork", ...fault };
          record(step);
          return ok(
            `Armed: ${describeStep(step)}. Nothing has been failed yet — trigger the request now (continue the flow), then check browser_inspect_logs ("Network faults") or assert with browser_assert_network injected=true.`
          );
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_set_offline",
      [
        "Takes the whole browser offline (offline=true) or back online (offline=false) — for scenarios like \"the connection drops, a 'check your connection' notice appears, and the app recovers when it comes back\".",
        "Every tab is affected: new requests fail as offline, navigator.onLine flips, and the page receives the offline/online events.",
        "Always bring it back online (offline=false) before asserting the recovery. Becomes a deterministic step.",
      ].join(" "),
      z.object({
        offline: z.boolean().describe("true = go offline; false = back online"),
      }),
      async ({ offline }) => {
        try {
          await session.setOffline(offline);
          const step: Step = { kind: "setOffline", offline };
          record(step);
          return ok(`${describeStep(step)}: done. navigator.onLine is now ${!offline}.`);
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_assert_no_console_errors",
      "Verifies that there were NO errors in the browser console (console.error + uncaught exceptions) during the flow. Use ignore to tolerate known/expected errors (matched by substring). Becomes a deterministic test.",
      z.object({
        ignore: z
          .array(z.string())
          .optional()
          .describe("Substrings of known errors to ignore"),
      }),
      async ({ ignore }) => {
        try {
          await session.assertNoConsoleErrors(ignore);
          record({ kind: "assertNoConsoleErrors", ignore });
          return ok("No console errors.");
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_assert_console_message",
      'Verifies that the ACTIVE tab\'s console logged a message containing ALL of the given substrings, matched within a SINGLE message (not spread across messages). Run browser_inspect_logs first to see the real text and pick STABLE substrings (e.g. the prefix "DEBUG:[FEATURE/...]"), never volatile values. Optionally constrain by type. Becomes a deterministic test.',
      z.object({
        includes: z
          .array(z.string().min(1))
          .min(1)
          .describe("NON-EMPTY substrings that must ALL appear within a single message"),
        type: z
          .string()
          .optional()
          .describe("Console type: log, debug, info, warning, error (omitted = any)"),
      }),
      async ({ includes, type }) => {
        try {
          await session.assertConsoleMessage(includes, type);
          record({ kind: "assertConsoleMessage", includes, ...(type ? { type } : {}) });
          return ok(
            `Console assertion passed: message containing ${includes.join(" + ")}${type ? ` (type ${type})` : ""}.`
          );
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "browser_screenshot",
      "Captures a screenshot as evidence. Use it at key moments (final state, paywall, error encountered).",
      z.object({ label: z.string().describe("Short label, e.g. 'paywall-shown'") }),
      async ({ label }) => {
        try {
          await session.screenshot(label);
          record({ kind: "screenshot", label });
          return ok(`Screenshot "${label}" saved.`);
        } catch (e) {
          return fail(e);
        }
      }
    ),
    define(
      "scout_verdict",
      "MANDATORY at the end: records the verification verdict. After calling it, stop.",
      z.object({
        verdict: z.enum(["verified", "failed", "partial", "blocked"]),
        reason: z.string().describe("Objective justification, citing what was observed"),
      }),
      async (args) => {
        setVerdict(args);
        return ok("Verdict recorded. Stop now.");
      }
    ),
  ];
}
