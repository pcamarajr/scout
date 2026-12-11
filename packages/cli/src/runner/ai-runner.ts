import { resolveCookies, resolveDevice, resolveMedia, resolveStorage, type ScoutConfig } from "../config.js";
import { inferProvider } from "../credentials.js";
import { resolveDeviceOptions } from "../device.js";
import { resolveLocale } from "../locale.js";
import { describeMedia } from "../media.js";
import type { ResolvedViewport } from "../viewports.js";
import type { NetworkFaultReport, Scenario, Step, Verdict } from "../types.js";
import { createScoutTools } from "./agent-tools.js";
import { selectEngine } from "./engines/index.js";
import {
  describeNoVerdict,
  relativizeUrl,
  type AiRunOutcome,
  type QueryEndInfo,
} from "./engines/types.js";
import { BrowserSession } from "./browser.js";
import { collectFaultReports } from "./script-runner.js";

// Re-exported from their new home so existing importers (src/index.ts, callers)
// keep working unchanged.
export { describeNoVerdict, relativizeUrl };
export type { AiRunOutcome, QueryEndInfo };

/**
 * Same rule as replay: "verified" while a `failNetwork` step never failed a
 * request is a false pass (the failure the scenario is about never happened),
 * and its recorded script would fail on the first replay anyway. Downgrades to
 * "partial" — which also keeps the script from being cached.
 */
export function guardUnexercisedFaults(
  verdict: { verdict: Verdict; reason: string },
  networkFaults: NetworkFaultReport[]
): { verdict: Verdict; reason: string } {
  const unexercised = networkFaults.find((f) => f.failed === 0);
  if (verdict.verdict !== "verified" || !unexercised) return verdict;
  return {
    verdict: "partial",
    reason: `${verdict.reason} — but step ${unexercised.step} (${unexercised.description}) never failed a request: ${unexercised.warning ?? "no match"}`,
  };
}

/**
 * AI-driven run, engine-neutral orchestrator. A Claude agent (via the Agent SDK
 * by default, or the Vercel AI SDK when selected) navigates the real browser to
 * verify the scenario. Every successful action is recorded as a deterministic
 * Step so subsequent runs can replay without the LLM.
 *
 * Verdict capture, the forced-verdict rescue, and outcome assembly live HERE,
 * above both engines, so behavior is identical regardless of engine.
 */
export async function runWithAgent(
  session: BrowserSession,
  scenario: Scenario,
  config: ScoutConfig,
  viewport: ResolvedViewport
): Promise<AiRunOutcome> {
  const steps: Step[] = [];
  const transcript: string[] = [];
  let verdict: { verdict: Verdict; reason: string } | undefined;

  const tools = createScoutTools({
    session,
    config,
    record: (step) => steps.push(step),
    setVerdict: (v) => {
      verdict = v;
    },
  });

  const profileInfo = scenario.profile
    ? `Authenticated session with the profile "${scenario.profile}"${config.profiles[scenario.profile]?.description ? ` (${config.profiles[scenario.profile].description})` : ""}. You are ALREADY logged in — don't log in again unless the scenario asks for it.`
    : "Anonymous session (logged-out).";

  const envVars = scenario.profile ? (config.profiles[scenario.profile]?.env ?? []) : [];
  const envInfo = envVars.length
    ? `Env vars available via the $ENV:VAR placeholder (in browser_fill and in browser_navigate URLs): ${envVars.map((v) => `$ENV:${v}`).join(", ")}.`
    : "";

  // Cookies are seeded into the context by the runner before the flow. Announce
  // only the NAMES so the agent treats the precondition as satisfied — values
  // may be secrets ($ENV) and must never reach the LLM.
  const presetCookies = resolveCookies(scenario, config);
  const cookieInfo = presetCookies?.length
    ? `Cookies already set in the browser before the flow (precondition satisfied — do NOT try to set them, you have no tool for that): ${presetCookies.map((c) => c.name).join(", ")}.`
    : "";

  // Web storage is seeded into the context before the app loads, exactly like
  // cookies. Announce only the KEYS (values may be secrets) so the agent treats
  // the precondition as satisfied and never tries to set storage itself.
  const presetStorage = resolveStorage(scenario, config);
  const storageInfo = (() => {
    if (!presetStorage) return "";
    const seeded = [...Object.keys(presetStorage.local ?? {}), ...Object.keys(presetStorage.session ?? {})];
    const parts: string[] = [];
    if (seeded.length) parts.push(`seeded: ${seeded.join(", ")}`);
    if (presetStorage.remove?.length) parts.push(`cleared: ${presetStorage.remove.join(", ")}`);
    return parts.length
      ? `Browser storage (localStorage/sessionStorage) already applied before the flow loads (precondition satisfied — do NOT try to set or clear storage, you have no tool for that): ${parts.join("; ")}.`
      : "";
  })();

  const viewportInfo = `Viewport: running as "${viewport.name}" (${viewport.width}×${viewport.height}${viewport.isMobile ? ", mobile/touch" : ""}). Verify the layout for that size — on mobile expect a hamburger menu/compact nav; on desktop, a horizontal nav.`;

  // Device emulation is applied at context creation. Announce it so the agent
  // understands the environment (its user-agent, touch support, metrics) and
  // verifies behavior gated on it — e.g. a sheet that only renders under an
  // iOS-Safari UA. Composes over the viewport, so it can override the size too.
  const presetDevice = resolveDevice(scenario, config);
  const deviceInfo = (() => {
    if (!presetDevice) return "";
    const d = resolveDeviceOptions(presetDevice);
    const parts: string[] = [];
    if (presetDevice.device) parts.push(`Playwright device "${presetDevice.device}"`);
    if (d.viewport) parts.push(`${d.viewport.width}×${d.viewport.height}`);
    if (d.isMobile) parts.push("mobile");
    if (d.hasTouch) parts.push("touch");
    if (d.userAgent) parts.push(`user-agent "${d.userAgent}"`);
    const desc = parts.length ? parts.join(", ") : "custom overrides";
    return `Device emulation active (${desc}). The browser reports this environment (user-agent, touch support, device metrics) — verify behavior gated on it (e.g. UI that only appears under a specific device/UA). This is a launch precondition — you cannot and need not change it.`;
  })();

  // Media emulation is applied at context creation; announce it so the agent
  // knows e.g. reduced motion or an installed-PWA display mode is in effect.
  const presetMedia = resolveMedia(scenario, config);
  const mediaInfo = presetMedia
    ? `Media emulation active (${describeMedia(presetMedia)}). The page sees these media features (reducedMotion/colorScheme/forcedColors in CSS and matchMedia; displayMode through matchMedia and navigator.standalone only). This is a launch precondition — you cannot and need not change it.`
    : "";

  // A per-scenario browser language is a precondition (e.g. "a Spanish browser").
  const presetLocale = scenario.locale || scenario.languages ? resolveLocale(scenario, config.locale) : undefined;
  const localeInfo = presetLocale
    ? `Browser language: ${presetLocale.locale}${presetLocale.languages ? ` (navigator.languages and Accept-Language: ${presetLocale.languages.join(", ")})` : ""}. This is a launch precondition — you cannot and need not change it.`
    : "";

  // Touch input: on a touch context the agent must reach touch-only handlers
  // with real TouchEvents (browser_tap/browser_swipe). Mouse drag/wheel never
  // fire them, and a zero-distance drag "tap" can be read as a swipe.
  const touchInfo = session.touchEnabled
    ? "Touch input: this context has a TOUCH SCREEN. For gestures use browser_swipe (real touch events) — browser_drag and browser_wheel send MOUSE events that touch-only handlers ignore. To tap a touch UI (a tap-to-play layer, an empty area of a player) use browser_tap (by ref, testId/css, or x+y). Never emulate a tap with browser_drag."
    : "Touch input: this context has NO touch screen — browser_tap and browser_swipe are unavailable here; use clicks, browser_drag and browser_wheel.";

  const systemPrompt = `You are Scout, a QA agent that verifies scenarios in a real browser.

Target app: ${config.baseUrl}
${viewportInfo}
${deviceInfo}
${mediaInfo}
${localeInfo}
${touchInfo}
${profileInfo}
${envInfo}
${cookieInfo}
${storageInfo}

Working method:
1. Start with browser_navigate to the flow's starting page (or browser_snapshot if you're already there).
2. Execute the flow described in the scenario, step by step, always reading the snapshot before acting.
3. For EVERY scenario expectation, use browser_assert — the recorded assertions become the deterministic test that will run in CI without you.
4. When the scenario mentions console logs/errors or network/API calls: use browser_inspect_logs to see what happened, then browser_assert_network and/or browser_assert_no_console_errors to record the check.
5. Capture browser_screenshot as evidence at key moments.
6. ALWAYS finish with scout_verdict:
   - verified: all the expected behavior was confirmed by assertions
   - failed: expected behavior is broken (describe exactly what)
   - partial: part works, part doesn't, or not everything could be verified
   - blocked: couldn't even reach the flow (app down, broken login, etc.)

Rules:
- Act like a real user: one step at a time, wait for loads with browser_wait_for.
- If an element isn't in the snapshot, take a new snapshot or advance the flow another way — don't invent refs.
- Elements with NO ARIA role/name never get a numbered [ref] (a gesture/tap layer, an overlay <div> with only a data-testid, a purely visual control). Click them with browser_click_selector (by data-testid, or CSS as a fallback) — don't invent a ref for them.
- To check an element's VISUAL state rather than its text (a control shown/hidden, an attribute, a computed style), use browser_assert_state. This is the ONLY reliable way to assert opacity-based show/hide: an element with opacity:0 stays in the DOM and Playwright counts it as "visible", so notVisibleText false-passes — assert hasClass "opacity-0" (or computedStyle opacity="0") for hidden, "opacity-100"/opacity="1" for shown.
- When the scenario scopes a negative check to a region ("no error message inside THIS panel"), pass notVisibleWithinTestId (or notVisibleWithinCss) alongside notVisibleText. Page-wide is the default and is stricter, but it trips when an unrelated component renders the same copy.
- Gesture-driven UIs (vertical feed, carousel, swipe between items) often don't respond to the keyboard. On a touch screen use browser_swipe (and browser_tap for taps); otherwise browser_wheel (scroll at a position) or browser_drag (point-to-point mouse drag). When a gesture should navigate or change state, assert it RIGHT AFTER the gesture (e.g. browser_assert urlContains), so a change caused by something else (an auto-advance, a timer) is never credited to the gesture.
- For keyboard/focus expectations ("focus moves to…", "the field keeps focus", "Enter submits"), press keys with browser_press (pass the element to press ON it, e.g. Enter in a field) and record each focus expectation with browser_assert_focused.
- When the scenario says "go back" (or forward), use browser_go_back — the browser's own Back button, which exercises the app's real back behavior. Use an in-app back arrow only when the scenario names it.
- Never use literal secrets: use $ENV:VAR_NAME — it works both in browser_fill and in browser_navigate URLs (e.g. tokens in the query string).
- Don't re-fill a field you already filled, unless the page cleared the value — each of your actions becomes a step in the recorded script, and duplicate steps are noise that makes replay fragile.
- To check resilience to a transient network failure (a video segment, an API call that drops), use browser_fail_network right BEFORE the action/moment that issues the request, then let the app retry and assert the recovered state. Then prove the fault fired with browser_assert_network injected=true. A fault that never matches fails the run, so do not arm it after the request already happened.
- To check how the app handles losing the connection (an offline notice, a paused upload, a recovery), use browser_set_offline offline=true at that moment, assert the offline state, then browser_set_offline offline=false and assert the recovery.
- Network/console assertions must be TOLERANT: match requests by method + URL pattern + status; only use requestIncludes/responseIncludes with stable substrings (field names, event names), never ids/timestamps. An assertion glued to a volatile value breaks on replay.
- Replay has no think-time: a request that arrived while you were looking around may not exist yet when the replayed assertion runs. For batched/deferred traffic (analytics or tracking flushed on a timer, a beacon on pagehide, a debounced save) pass timeoutMs = flush interval + margin to browser_assert_network, and omit status for a beacon (it may never get a response).
- Be economical: don't explore beyond the scenario. Your budget is ${config.maxTurns} actions.
- If you're repeating attempts without progress (a blocking overlay, an element that won't appear), STOP and call scout_verdict (partial or blocked) explaining the obstacle — a partial verdict is worth more than dying without a verdict.`;

  const userPrompt = `Verify this QA scenario:\n\n## ${scenario.name}\n\n${scenario.scenario}${scenario.notes ? `\n\nNotes: ${scenario.notes}` : ""}`;

  const provider = inferProvider(config.model);
  const engine = selectEngine(provider, config.engine);
  const run = await engine.run({
    provider,
    model: config.model,
    systemPrompt,
    userPrompt,
    tools,
    maxTurns: config.maxTurns,
  });
  transcript.push(...run.transcript);
  let endInfo: QueryEndInfo | undefined = run.end;

  // Forced-verdict rescue: the agent died mute (typically error_max_turns).
  // Resume the same session with a tiny turn budget and demand scout_verdict
  // with whatever it observed — a partial verdict beats a silent death.
  const mainCause = verdict ? undefined : describeNoVerdict(endInfo, config.maxTurns);
  if (!verdict) {
    transcript.push(
      `[scout] Agent ended without a verdict (${mainCause}) — rescue: demanding scout_verdict with what was observed.`
    );
    try {
      const rescue = await run.resume(
        "Your verification hit the action limit. Do NOT run any more browser actions. Call scout_verdict NOW based on what you already observed: 'partial' if the verification was incomplete, 'blocked' if you didn't even reach the flow, 'failed'/'verified' only if you already had enough evidence.",
        4
      );
      transcript.push(...rescue.transcript);
      endInfo = rescue.end;
    } catch (error) {
      transcript.push(`[scout] Verdict rescue failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  await session.settleNetworkFaults();
  const faultSteps = steps.flatMap((s, i) => (s.kind === "failNetwork" ? [i] : []));
  const networkFaults = collectFaultReports(session, steps, faultSteps);
  const faultInfo = networkFaults.length ? { networkFaults } : {};

  if (!verdict) {
    const cause = mainCause ?? describeNoVerdict(endInfo, config.maxTurns);
    return {
      verdict: "blocked",
      reason: `RUNNER failure, not a UI verdict: ${cause}; scout_verdict was not called, even in the verdict rescue.`,
      steps,
      transcript,
      runnerFailure: cause,
      ...faultInfo,
    };
  }

  return { ...guardUnexercisedFaults(verdict, networkFaults), steps, transcript, ...faultInfo };
}
