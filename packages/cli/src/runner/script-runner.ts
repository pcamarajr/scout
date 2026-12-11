import type { NetworkFaultReport, Step } from "../types.js";
import type { BrowserSession } from "./browser.js";
import type { TimelineEntry } from "./video.js";

export interface ReplayOutcome {
  passed: boolean;
  failedStep?: string;
  failedIndex?: number;
  error?: string;
  /**
   * Notes for steps whose primary selector failed but a recorded fallback
   * resolved — deterministic retry, no LLM. Empty when no fallback was needed.
   */
  fallbacks?: string[];
  /** What each executed `failNetwork` step did. Absent when the script has none. */
  networkFaults?: NetworkFaultReport[];
}

const ASSERTION_KINDS = new Set<Step["kind"]>([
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
]);

export interface DemoReplayOutcome {
  passed: boolean;
  timeline: TimelineEntry[];
  failedIndex?: number;
  /** Human-readable "step N (description): error" when the replay tripped. */
  failure?: string;
}

/**
 * Replay dedicated to producing the demo video: identical step execution to
 * {@link replaySteps}, but it records each step's wall-clock offset (for burned
 * captions), drives the synthetic cursor to each target and pulses on the
 * action, and dwells after assertions / at the end so a human can read the
 * verified state. It is decoupled from the verdict — this run is never the
 * source of truth, so the pacing pauses and overlay cannot affect a pass/fail
 * decision (the cursor calls are best-effort and swallow their own errors).
 */
export async function replayForDemo(
  session: BrowserSession,
  steps: Step[],
  assertDwellMs: number,
  cursorTravelMs: number,
  endDwellMs: number
): Promise<DemoReplayOutcome> {
  const timeline: TimelineEntry[] = [];
  const epoch = session.videoEpoch ?? Date.now();
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    // tMs is taken before the cursor travels, so the caption shows during travel.
    const entry: TimelineEntry = {
      label: `${i + 1}/${steps.length} · ${describeStep(step)}`,
      tMs: Date.now() - epoch,
    };
    timeline.push(entry);
    // Demo overlay: move the cursor to the target, let the eye follow, then pulse.
    const center = await session.pointToStep(step, cursorTravelMs);
    if (center) {
      entry.x = center.x;
      entry.y = center.y;
      if (cursorTravelMs) await session.page.waitForTimeout(cursorTravelMs);
      await session.pulseCursor();
    }
    try {
      await session.executeStep(step);
    } catch (error) {
      const reason = error instanceof Error ? error.message.split("\n")[0] : String(error);
      return {
        passed: false,
        timeline,
        failedIndex: i,
        failure: `step ${i + 1} (${describeStep(step)}): ${reason}`,
      };
    }
    if (ASSERTION_KINDS.has(step.kind)) await session.page.waitForTimeout(assertDwellMs);
  }
  await session.page.waitForTimeout(endDwellMs); // hold the final frame for the verdict card
  return { passed: true, timeline };
}

const timeoutSuffix = (timeout?: number): string => (timeout ? ` (timeout ${timeout}ms)` : "");

/** Describes a step for reports/errors. */
export function describeStep(step: Step): string {
  switch (step.kind) {
    case "navigate":
      return `navigate to ${step.url}`;
    case "click":
      return `click ${step.target.description}`;
    case "fill":
      return `fill ${step.target.description}`;
    case "select":
      return `select "${step.value}" in ${step.target.description}`;
    case "press":
      return step.target ? `press ${step.key} on ${step.target.description}` : `press ${step.key}`;
    case "wheel":
      return `scroll (wheel) deltaX=${step.deltaX} deltaY=${step.deltaY}${step.x !== undefined || step.y !== undefined ? ` at (${step.x ?? "center"}, ${step.y ?? "center"})` : ""}`;
    case "drag":
      return `drag from (${step.fromX}, ${step.fromY}) to (${step.toX}, ${step.toY})`;
    case "tap":
      return step.target ? `tap ${step.target.description}` : `tap at (${step.x}, ${step.y})`;
    case "swipe":
      return `swipe from (${step.fromX}, ${step.fromY}) to (${step.toX}, ${step.toY})${step.durationMs ? ` over ${step.durationMs}ms` : ""}`;
    case "goBack":
      return "go back (browser history)";
    case "goForward":
      return "go forward (browser history)";
    case "waitForText":
      return `wait for text "${step.text}"${timeoutSuffix(step.timeout)}`;
    case "waitForUrl":
      return `wait for URL to contain "${step.pattern}"${timeoutSuffix(step.timeout)}`;
    case "assertVisible":
      return `assert text visible "${step.text}"${step.oneShot ? " (one-shot)" : ""}${timeoutSuffix(step.timeout)}`;
    case "assertNotVisible":
      return `assert text ABSENT "${step.text}"${step.target ? ` within ${step.target.description}` : ""}${timeoutSuffix(step.timeout)}`;
    case "assertState": {
      const parts = [
        step.hasClass !== undefined ? `hasClass "${step.hasClass}"` : "",
        step.notHasClass !== undefined ? `notHasClass "${step.notHasClass}"` : "",
        step.attribute !== undefined
          ? `attr "${step.attribute.name}"${step.attribute.value !== undefined ? `="${step.attribute.value}"` : ""}`
          : "",
        step.computedStyle !== undefined
          ? `style ${step.computedStyle.property}="${step.computedStyle.value}"`
          : "",
      ].filter(Boolean);
      return `assert state of ${step.target.description}: ${parts.join(", ")}${timeoutSuffix(step.timeout)}`;
    }
    case "assertFocused":
      return `assert focus on ${step.target.description}${timeoutSuffix(step.timeout)}`;
    case "assertUrl":
      return `assert URL contains "${step.pattern}"${timeoutSuffix(step.timeout)}`;
    case "assertNetwork":
      return `assert request ${step.method ?? "ANY"} ${step.urlGlob}${step.status ? ` (status ${step.status})` : ""}${step.requestIncludes?.length ? ` sending ${step.requestIncludes.join(", ")}` : ""}${step.responseIncludes?.length ? ` containing ${step.responseIncludes.join(", ")}` : ""}${timeoutSuffix(step.timeout)}`;
    case "assertNoConsoleErrors":
      return `assert no console errors${step.ignore?.length ? ` (ignoring ${step.ignore.join(", ")})` : ""}`;
    case "assertConsoleMessage":
      return `assert console message containing ${step.includes.map((s) => `"${s}"`).join(" + ")}${step.type ? ` (type ${step.type})` : ""}`;
    case "switchTab":
      return `switch to tab ${step.urlGlob ? `matching "${step.urlGlob}"` : "most recent"}`;
    case "failNetwork": {
      const how = step.mode === "abort" ? "abort" : `respond ${step.status ?? 503} to`;
      const types = step.resourceTypes?.length ? ` ${step.resourceTypes.join("/")}` : "";
      return step.durationMs !== undefined
        ? `fail network: ${how} every${types} request matching ${step.urlGlob} for ${step.durationMs}ms`
        : `fail network: ${how} next ${step.times ?? 1}${types} request(s) matching ${step.urlGlob}`;
    }
    case "setOffline":
      return step.offline ? "go offline" : "go back online";
    case "screenshot":
      return `screenshot "${step.label}"`;
  }
}

/**
 * Deterministic replay of a cached script. No LLM involved — this is the
 * cheap path that runs on every CI push.
 */
export async function replaySteps(session: BrowserSession, steps: Step[]): Promise<ReplayOutcome> {
  const fallbacks: string[] = [];
  const faultSteps: number[] = [];
  const extras = (): Pick<ReplayOutcome, "fallbacks" | "networkFaults"> => {
    const networkFaults = collectFaultReports(session, steps, faultSteps);
    return {
      ...(fallbacks.length ? { fallbacks } : {}),
      ...(networkFaults.length ? { networkFaults } : {}),
    };
  };
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    try {
      await session.executeStep(step, (note) => fallbacks.push(`step ${i + 1}: ${note}`));
      if (step.kind === "failNetwork") faultSteps.push(i);
    } catch (error) {
      await session.screenshot(`replay-failed-step-${i + 1}`).catch(() => {});
      await session.settleNetworkFaults();
      return {
        passed: false,
        failedIndex: i,
        failedStep: describeStep(step),
        error: error instanceof Error ? error.message : String(error),
        ...extras(),
      };
    }
  }
  // Let any abort/fulfill still in flight land, so the report counts it.
  await session.settleNetworkFaults();
  const outcome = extras();
  // A fault that never matched means the failure the scenario is about never
  // happened — passing would be a false positive. Fail at that step.
  const unexercised = outcome.networkFaults?.find((f) => f.failed === 0);
  if (unexercised) {
    await session.screenshot(`replay-failed-step-${unexercised.step}`).catch(() => {});
    return {
      passed: false,
      failedIndex: unexercised.step - 1,
      failedStep: unexercised.description,
      error: unexercised.warning ?? "failNetwork never matched a request.",
      ...outcome,
    };
  }
  await session.screenshot("final-state").catch(() => {});
  return { passed: true, ...outcome };
}

/**
 * Pairs the session's faults (install order) with the indices of the
 * `failNetwork` steps that installed them, for `result.json`. Shared by replay
 * and the AI run so both report the same shape.
 */
export function collectFaultReports(
  session: Pick<BrowserSession, "networkFaults">,
  steps: Step[],
  faultSteps: number[]
): NetworkFaultReport[] {
  return session.networkFaults().map((f, k) => {
    const index = faultSteps[k];
    return {
      step: index + 1,
      description: describeStep(steps[index]),
      failed: f.failed,
      ...(f.warning ? { warning: f.warning } : {}),
    };
  });
}
