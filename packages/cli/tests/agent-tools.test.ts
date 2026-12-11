import assert from "node:assert/strict";
import { test } from "node:test";
import type { ScoutConfig } from "../src/config.js";
import { createScoutTools, type ScoutTool } from "../src/runner/agent-tools.js";
import type { BrowserSession } from "../src/runner/browser.js";
import type { Step, Target, Verdict } from "../src/types.js";

/**
 * In-memory BrowserSession stub: records the calls the tools make and returns
 * canned values, so the engine-neutral tool layer can be exercised with no real
 * browser. Only the methods the tools touch are implemented.
 */
function fakeSession(overrides: Partial<Record<string, unknown>> = {}): {
  session: BrowserSession;
  calls: string[];
} {
  const calls: string[] = [];
  const target = (description: string): Target => ({ role: "button", name: description, description });
  const session = {
    snapshot: async () => ({ url: "http://localhost:3000/x", title: "X", text: "hello", elements: [] }),
    formatSnapshot: () => "URL: http://localhost:3000/x",
    navigate: async (url: string) => void calls.push(`navigate:${url}`),
    click: async (ref: number) => {
      calls.push(`click:${ref}`);
      return target("Login");
    },
    clickSelector: async (sel: { testId?: string; css?: string }) => {
      calls.push(`clickSelector:${sel.testId ?? ""}:${sel.css ?? ""}`);
      return sel.testId
        ? { testId: sel.testId, description: `[data-testid="${sel.testId}"]` }
        : { css: sel.css!, description: sel.css! };
    },
    assertState: async (
      t: Target,
      checks: Record<string, unknown>,
      timeout?: number
    ) => void calls.push(`assertState:${t.testId ?? t.css}:${JSON.stringify(checks)}:${timeout ?? "default"}`),
    fill: async (ref: number, value: string) => {
      calls.push(`fill:${ref}:${value}`);
      return target("Email");
    },
    select: async (ref: number, value: string) => {
      calls.push(`select:${ref}:${value}`);
      return target("Plan");
    },
    press: async (key: string) => void calls.push(`press:${key}`),
    wheel: async (dx: number, dy: number, x?: number, y?: number) =>
      void calls.push(`wheel:${dx}:${dy}:${x ?? "center"}:${y ?? "center"}`),
    drag: async (fx: number, fy: number, tx: number, ty: number) =>
      void calls.push(`drag:${fx}:${fy}:${tx}:${ty}`),
    waitForText: async (text: string, timeout?: number) =>
      void calls.push(`waitForText:${text}:${timeout ?? "default"}`),
    waitForUrl: async (p: string, timeout?: number) =>
      void calls.push(`waitForUrl:${p}:${timeout ?? "default"}`),
    assertVisible: async (text: string, opts?: { timeout?: number; oneShot?: boolean }) =>
      void calls.push(
        `assertVisible:${text}:${opts?.timeout ?? "default"}:${opts?.oneShot ? "one-shot" : "poll"}`
      ),
    assertNotVisible: async (text: string, timeout?: number, within?: { description: string }) =>
      void calls.push(
        `assertNotVisible:${text}:${timeout ?? "default"}:${within?.description ?? "page"}`
      ),
    assertUrl: async (p: string, timeout?: number) =>
      void calls.push(`assertUrl:${p}:${timeout ?? "default"}`),
    assertNetwork: async (m: { urlGlob: string; injected?: boolean }) =>
      void calls.push(`assertNetwork:${m.urlGlob}${m.injected ? ":injected" : ""}`),
    failNetwork: async (f: Record<string, unknown>) => void calls.push(`failNetwork:${JSON.stringify(f)}`),
    assertNoConsoleErrors: async (ignore?: string[]) =>
      void calls.push(`assertNoConsoleErrors:${(ignore ?? []).join(",")}`),
    assertConsoleMessage: async (includes: string[], type?: string) =>
      void calls.push(`assertConsoleMessage:${includes.join("+")}:${type ?? "any"}`),
    tap: async (ref: number) => {
      calls.push(`tap:${ref}`);
      return target("Play");
    },
    tapSelector: async (sel: { testId?: string; css?: string }) => {
      calls.push(`tapSelector:${sel.testId ?? ""}:${sel.css ?? ""}`);
      return { testId: sel.testId!, description: `[data-testid="${sel.testId}"]` };
    },
    tapAt: async (x: number, y: number) => void calls.push(`tapAt:${x}:${y}`),
    swipe: async (fx: number, fy: number, tx: number, ty: number, o?: { durationMs?: number }) =>
      void calls.push(`swipe:${fx}:${fy}:${tx}:${ty}:${o?.durationMs ?? "default"}`),
    viewportSize: () => ({ width: 390, height: 844 }),
    goBack: async () => void calls.push("goBack"),
    targetFor: async (sel: { ref?: number; testId?: string; css?: string }) => {
      calls.push(`targetFor:${sel.ref ?? sel.testId ?? sel.css}`);
      return sel.testId
        ? { testId: sel.testId, description: `[data-testid="${sel.testId}"]` }
        : target(String(sel.ref ?? sel.css));
    },
    pressOn: async (t: Target, key: string) => void calls.push(`pressOn:${t.description}:${key}`),
    assertFocused: async (t: Target, timeout?: number) =>
      void calls.push(`assertFocused:${t.description}:${timeout ?? "default"}`),
    goForward: async () => void calls.push("goForward"),
    tabCount: () => 1,
    switchTab: async (urlGlob?: string) => void calls.push(`switchTab:${urlGlob ?? "newest"}`),
    page: { url: () => "http://localhost:3000/x" },
    formatLogs: () => "Network (0 requests total, last 0):\n  (none)",
    screenshot: async (label: string) => {
      calls.push(`screenshot:${label}`);
      return `/runs/${label}.png`;
    },
    ...overrides,
  } as unknown as BrowserSession;
  return { session, calls };
}

const config = { baseUrl: "http://localhost:3000", profiles: {}, maxTurns: 40 } as unknown as ScoutConfig;

function harness(sessionOverrides?: Partial<Record<string, unknown>>) {
  const steps: Step[] = [];
  let verdict: { verdict: Verdict; reason: string } | undefined;
  const { session, calls } = fakeSession(sessionOverrides);
  const tools = createScoutTools({
    session,
    config,
    record: (s) => steps.push(s),
    setVerdict: (v) => (verdict = v),
  });
  const byName = (name: string): ScoutTool => {
    const t = tools.find((x) => x.name === name);
    if (!t) throw new Error(`no tool ${name}`);
    return t;
  };
  return { tools, byName, steps, calls, getVerdict: () => verdict };
}

test("exposes the browser tools plus scout_verdict", () => {
  const { tools } = harness();
  assert.deepEqual(
    tools.map((t) => t.name).sort(),
    [
      "browser_assert",
      "browser_assert_console_message",
      "browser_assert_focused",
      "browser_assert_network",
      "browser_assert_no_console_errors",
      "browser_assert_state",
      "browser_click",
      "browser_click_selector",
      "browser_drag",
      "browser_fail_network",
      "browser_fill",
      "browser_go_back",
      "browser_inspect_logs",
      "browser_navigate",
      "browser_press",
      "browser_screenshot",
      "browser_select",
      "browser_set_offline",
      "browser_snapshot",
      "browser_swipe",
      "browser_switch_tab",
      "browser_tap",
      "browser_wait_for",
      "browser_wheel",
      "scout_verdict",
    ]
  );
});

test("browser_navigate records a relativized navigate step", async () => {
  const { byName, steps, calls } = harness();
  const r = await byName("browser_navigate").handler({ url: "http://localhost:3000/login" });
  assert.equal(r.isError, undefined);
  assert.deepEqual(steps, [{ kind: "navigate", url: "/login" }]);
  assert.deepEqual(calls, ["navigate:http://localhost:3000/login"]);
});

test("browser_click records a click step with the resolved target", async () => {
  const { byName, steps } = harness();
  await byName("browser_click").handler({ ref: 3 });
  assert.equal(steps.length, 1);
  assert.equal(steps[0].kind, "click");
});

test("browser_fill records the literal placeholder value (not the resolved secret)", async () => {
  const { byName, steps } = harness();
  process.env.SCOUT_TEST_SECRET = "hunter2";
  try {
    await byName("browser_fill").handler({ ref: 2, value: "$ENV:SCOUT_TEST_SECRET" });
  } finally {
    delete process.env.SCOUT_TEST_SECRET;
  }
  assert.equal(steps.length, 1);
  assert.equal(steps[0].kind, "fill");
  // The recorded step keeps the placeholder so secrets never land in the script.
  assert.equal((steps[0] as { value: string }).value, "$ENV:SCOUT_TEST_SECRET");
});

test("browser_assert records one step per provided expectation", async () => {
  const { byName, steps } = harness();
  await byName("browser_assert").handler({ visibleText: "Welcome", urlContains: "/home" });
  assert.deepEqual(steps, [
    { kind: "assertVisible", text: "Welcome" },
    { kind: "assertUrl", pattern: "/home" },
  ]);
});

test("browser_assert without timeout/oneShot records bare steps (backward compatible)", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_assert").handler({ visibleText: "Welcome" });
  // The recorded step carries NO timeout/oneShot keys, so existing scripts and
  // freshly recorded ones stay byte-identical to the previous format.
  assert.deepEqual(steps, [{ kind: "assertVisible", text: "Welcome" }]);
  assert.deepEqual(calls, ["assertVisible:Welcome:default:poll"]);
});

test("browser_assert forwards timeoutMs and oneShot and records them on the steps", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_assert").handler({
    visibleText: "Total",
    notVisibleText: "Loading",
    urlContains: "/done",
    timeoutMs: 1500,
    oneShot: true,
  });
  assert.deepEqual(steps, [
    { kind: "assertVisible", text: "Total", timeout: 1500, oneShot: true },
    { kind: "assertNotVisible", text: "Loading", timeout: 1500 },
    { kind: "assertUrl", pattern: "/done", timeout: 1500 },
  ]);
  assert.deepEqual(calls, [
    "assertVisible:Total:1500:one-shot",
    "assertNotVisible:Loading:1500:page",
    "assertUrl:/done:1500",
  ]);
});

test("browser_wait_for forwards timeoutMs and records it on the steps", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_wait_for").handler({ text: "Ready", urlContains: "/next", timeoutMs: 3000 });
  assert.deepEqual(steps, [
    { kind: "waitForText", text: "Ready", timeout: 3000 },
    { kind: "waitForUrl", pattern: "/next", timeout: 3000 },
  ]);
  assert.deepEqual(calls, ["waitForText:Ready:3000", "waitForUrl:/next:3000"]);

  // Without timeoutMs the steps stay bare and the session sees the default.
  steps.length = 0;
  calls.length = 0;
  await byName("browser_wait_for").handler({ text: "Ready" });
  assert.deepEqual(steps, [{ kind: "waitForText", text: "Ready" }]);
  assert.deepEqual(calls, ["waitForText:Ready:default"]);
});

test("browser_assert_network records a network assertion with only the provided fields", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_assert_network").handler({
    urlGlob: "**/api/checkout/**",
    method: "POST",
    status: "2xx",
    responseIncludes: ["orderId"],
  });
  assert.deepEqual(calls, ["assertNetwork:**/api/checkout/**"]);
  assert.deepEqual(steps, [
    {
      kind: "assertNetwork",
      urlGlob: "**/api/checkout/**",
      method: "POST",
      status: "2xx",
      responseIncludes: ["orderId"],
    },
  ]);
});

test("browser_assert_network forwards and records requestIncludes; the schema rejects empty substrings", async () => {
  const { byName, steps } = harness();
  const tool = byName("browser_assert_network");
  await tool.handler({ urlGlob: "**/api/analytics/batch", method: "POST", requestIncludes: ["checkout_started"], timeoutMs: 8000 });
  assert.deepEqual(steps, [
    { kind: "assertNetwork", urlGlob: "**/api/analytics/batch", method: "POST", status: undefined, responseIncludes: undefined, requestIncludes: ["checkout_started"], timeout: 8000 },
  ]);
  assert.match(tool.description, /BATCHED or DEFERRED/);
  const schema = tool.schema;
  assert.equal(schema.safeParse({ urlGlob: "**/x", requestIncludes: [""] }).success, false);
  assert.equal(schema.safeParse({ urlGlob: "**/x", requestIncludes: [] }).success, false);
  assert.equal(schema.safeParse({ urlGlob: "**/x", requestIncludes: ["ok"] }).success, true);
});

test("browser_assert_no_console_errors records a console assertion", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_assert_no_console_errors").handler({ ignore: ["favicon"] });
  assert.deepEqual(calls, ["assertNoConsoleErrors:favicon"]);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].kind, "assertNoConsoleErrors");
});

test("browser_inspect_logs is read-only — returns the dump and records nothing", async () => {
  const { byName, steps } = harness();
  const r = await byName("browser_inspect_logs").handler({});
  assert.equal(r.isError, undefined);
  assert.match(r.text, /Network/);
  assert.equal(steps.length, 0);
});

test("a failing network assertion is an isError result and records nothing", async () => {
  const { byName, steps } = harness({
    assertNetwork: async () => {
      throw new Error("No observed request matched POST **/api/x.");
    },
  });
  const r = await byName("browser_assert_network").handler({ urlGlob: "**/api/x", method: "POST" });
  assert.equal(r.isError, true);
  assert.match(r.text, /No observed request/);
  assert.equal(steps.length, 0);
});

test("scout_verdict feeds the verdict sink and records no step", async () => {
  const { byName, steps, getVerdict } = harness();
  const r = await byName("scout_verdict").handler({ verdict: "verified", reason: "all good" });
  assert.equal(r.isError, undefined);
  assert.deepEqual(getVerdict(), { verdict: "verified", reason: "all good" });
  assert.equal(steps.length, 0);
});

test("a handler that throws is normalized to an isError result and records nothing", async () => {
  const { byName, steps } = harness({
    navigate: async () => {
      throw new Error("net down");
    },
  });
  const r = await byName("browser_navigate").handler({ url: "/x" });
  assert.equal(r.isError, true);
  assert.match(r.text, /ERROR: net down/);
  assert.equal(steps.length, 0);
});

test("browser_wheel dispatches the gesture and records a wheel step", async () => {
  const { byName, steps, calls } = harness();

  await byName("browser_wheel").handler({ deltaX: 0, deltaY: 400, x: 200, y: 300 });
  assert.deepEqual(steps, [{ kind: "wheel", deltaX: 0, deltaY: 400, x: 200, y: 300 }]);
  assert.deepEqual(calls, ["wheel:0:400:200:300"]);

  // No coordinates → the step omits x/y (replay recenters from the viewport).
  steps.length = 0;
  await byName("browser_wheel").handler({ deltaX: 0, deltaY: -120 });
  assert.deepEqual(steps, [{ kind: "wheel", deltaX: 0, deltaY: -120 }]);
  assert.ok(calls.includes("wheel:0:-120:center:center"));
});

test("browser_drag drags between points and records a drag step", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_drag").handler({ fromX: 195, fromY: 600, toX: 195, toY: 200 });
  assert.deepEqual(steps, [{ kind: "drag", fromX: 195, fromY: 600, toX: 195, toY: 200 }]);
  assert.deepEqual(calls, ["drag:195:600:195:200"]);
});

test("browser_switch_tab switches and records a switchTab step", async () => {
  const { byName, steps, calls } = harness();

  await byName("browser_switch_tab").handler({ urlGlob: "**/booking**" });
  assert.deepEqual(steps, [{ kind: "switchTab", urlGlob: "**/booking**" }]);
  assert.ok(calls.includes("switchTab:**/booking**"));

  // No glob → newest tab; the step omits urlGlob.
  steps.length = 0;
  await byName("browser_switch_tab").handler({});
  assert.deepEqual(steps, [{ kind: "switchTab" }]);
  assert.ok(calls.includes("switchTab:newest"));
});

test("browser_click hints when a click opens a new tab", async () => {
  let count = 1;
  const { byName } = harness({ tabCount: () => count });
  // Simulate the click opening a tab: count grows during the handler.
  const res = await byName("browser_click").handler({ ref: 1 });
  assert.doesNotMatch(res.text, /new tab/); // no growth → no hint

  const { byName: byName2 } = harness({
    tabCount: () => count++, // 1 before click, 2 after
  });
  const res2 = await byName2("browser_click").handler({ ref: 1 });
  assert.match(res2.text, /A new tab was opened/);
});

test("browser_assert_console_message records an assertConsoleMessage step", async () => {
  const { byName, steps, calls } = harness();

  await byName("browser_assert_console_message").handler({
    includes: ["DEBUG:[GAT]", "active"],
    type: "log",
  });
  assert.deepEqual(steps, [
    { kind: "assertConsoleMessage", includes: ["DEBUG:[GAT]", "active"], type: "log" },
  ]);
  assert.ok(calls.includes("assertConsoleMessage:DEBUG:[GAT]+active:log"));

  // No type → omitted from the recorded step.
  steps.length = 0;
  await byName("browser_assert_console_message").handler({ includes: ["DEBUG"] });
  assert.deepEqual(steps, [{ kind: "assertConsoleMessage", includes: ["DEBUG"] }]);
});

test("browser_assert_console_message rejects an empty substring (no false-pass)", async () => {
  const { byName } = harness();
  // Schema rejects [""] and [] at the tool boundary (parse throws synchronously).
  await assert.rejects(async () => byName("browser_assert_console_message").handler({ includes: [""] }));
  await assert.rejects(async () => byName("browser_assert_console_message").handler({ includes: [] }));
});

test("browser_click_selector clicks by testId and records a click step with a testId target", async () => {
  const { byName, steps, calls } = harness();
  const r = await byName("browser_click_selector").handler({ testId: "tap-layer" });
  assert.equal(r.isError, undefined);
  // Recorded as a plain click step — one replay path, testId resolved by targetLocator.
  assert.deepEqual(steps, [
    { kind: "click", target: { testId: "tap-layer", description: '[data-testid="tap-layer"]' } },
  ]);
  assert.ok(calls.includes("clickSelector:tap-layer:"));
});

test("browser_click_selector falls back to a CSS selector", async () => {
  const { byName, steps } = harness();
  await byName("browser_click_selector").handler({ css: ".overlay .tap-layer" });
  assert.deepEqual(steps, [
    { kind: "click", target: { css: ".overlay .tap-layer", description: ".overlay .tap-layer" } },
  ]);
});

test("browser_click_selector with neither testId nor css is an isError and records nothing", async () => {
  const { byName, steps } = harness();
  const r = await byName("browser_click_selector").handler({});
  assert.equal(r.isError, true);
  assert.equal(steps.length, 0);
});

test("browser_assert_state records a state assertion with only the provided checks", async () => {
  const { byName, steps, calls } = harness();
  const r = await byName("browser_assert_state").handler({
    testId: "menu-toggle",
    hasClass: "opacity-0",
    timeoutMs: 2000,
  });
  assert.equal(r.isError, undefined);
  assert.deepEqual(steps, [
    {
      kind: "assertState",
      target: { testId: "menu-toggle", description: '[data-testid="menu-toggle"]' },
      hasClass: "opacity-0",
      timeout: 2000,
    },
  ]);
  assert.ok(calls.some((c) => c.startsWith("assertState:menu-toggle:")));
});

test("browser_assert_state supports computedStyle and omits absent fields", async () => {
  const { byName, steps } = harness();
  await byName("browser_assert_state").handler({
    css: "#rail",
    computedStyle: { property: "opacity", value: "1" },
  });
  assert.deepEqual(steps, [
    {
      kind: "assertState",
      target: { css: "#rail", description: "#rail" },
      computedStyle: { property: "opacity", value: "1" },
    },
  ]);
});

test("browser_assert_state requires a target and at least one check (isError, records nothing)", async () => {
  const { byName, steps } = harness();
  const noTarget = await byName("browser_assert_state").handler({ hasClass: "opacity-0" });
  assert.equal(noTarget.isError, true);
  const noCheck = await byName("browser_assert_state").handler({ testId: "x" });
  assert.equal(noCheck.isError, true);
  assert.equal(steps.length, 0);
});

// A negative assertion scoped to a container is what a spec means by "no error
// message inside the auth dialog". The scope must reach the session AND land on
// the recorded step, or the replay silently widens back to the whole page.
test("browser_assert scopes notVisibleText to a container and records the target", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_assert").handler({
    notVisibleText: "Out of stock",
    notVisibleWithinTestId: "cart-summary",
  });
  assert.deepEqual(steps, [
    {
      kind: "assertNotVisible",
      text: "Out of stock",
      target: { testId: "cart-summary", description: '[data-testid="cart-summary"]' },
    },
  ]);
  assert.deepEqual(calls, [
    'assertNotVisible:Out of stock:default:[data-testid="cart-summary"]',
  ]);
});

test("browser_assert accepts a css container when there is no testid", async () => {
  const { byName, steps } = harness();
  await byName("browser_assert").handler({
    notVisibleText: "Out of stock",
    notVisibleWithinCss: "#cart-summary",
  });
  assert.deepEqual(steps, [
    {
      kind: "assertNotVisible",
      text: "Out of stock",
      target: { css: "#cart-summary", description: "#cart-summary" },
    },
  ]);
});

// An unscoped notVisibleText must stay byte-identical to the previous format so
// already-recorded scripts and fresh recordings don't diverge.
test("browser_assert records no target when no container is given", async () => {
  const { byName, steps } = harness();
  await byName("browser_assert").handler({ notVisibleText: "Loading" });
  assert.deepEqual(steps, [{ kind: "assertNotVisible", text: "Loading" }]);
});

test("browser_assert rejects a container without notVisibleText", async () => {
  const { byName, steps } = harness();
  const res = await byName("browser_assert").handler({
    visibleText: "Welcome",
    notVisibleWithinTestId: "cart-summary",
  });
  assert.match(JSON.stringify(res), /require notVisibleText/);
  assert.deepEqual(steps, [], "nothing may be recorded when the arguments are contradictory");
});

test("browser_fail_network arms the fault and records the normalized step", async () => {
  const { byName, steps, calls } = harness();
  const res = await byName("browser_fail_network").handler({
    urlGlob: "**/*.{ts,m4s}",
    mode: "abort",
    resourceTypes: ["xhr", "fetch"],
  });
  assert.equal(res.isError, undefined);
  assert.match(res.text, /Armed: fail network: abort next 1 xhr\/fetch request/);
  // Neither scope given → times: 1 is written out, so replay never re-derives a default.
  const expected = { urlGlob: "**/*.{ts,m4s}", mode: "abort", times: 1, resourceTypes: ["xhr", "fetch"] };
  assert.deepEqual(steps, [{ kind: "failNetwork", ...expected }]);
  assert.deepEqual(calls, [`failNetwork:${JSON.stringify(expected)}`]);
});

test("browser_fail_network writes the default 503 for mode status", async () => {
  const { byName, steps } = harness();
  await byName("browser_fail_network").handler({ urlGlob: "**/api/feed", mode: "status", durationMs: 2000 });
  assert.deepEqual(steps, [{ kind: "failNetwork", urlGlob: "**/api/feed", mode: "status", status: 503, durationMs: 2000 }]);
});

test("browser_fail_network rejects both scopes and records nothing", async () => {
  const { byName, steps, calls } = harness();
  const res = await byName("browser_fail_network").handler({
    urlGlob: "**/x",
    mode: "abort",
    times: 2,
    durationMs: 100,
  });
  assert.equal(res.isError, true);
  assert.match(res.text, /exactly one of "times" or "durationMs"/);
  assert.deepEqual(steps, []);
  assert.deepEqual(calls, []);
});

test("browser_assert_network records injected=true only when asked", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_assert_network").handler({ urlGlob: "**/seg.ts", injected: true });
  await byName("browser_assert_network").handler({ urlGlob: "**/seg.ts", status: 200 });
  assert.deepEqual(calls, ["assertNetwork:**/seg.ts:injected", "assertNetwork:**/seg.ts"]);
  assert.equal((steps[0] as { injected?: boolean }).injected, true);
  assert.equal("injected" in steps[1], false);
});

test("browser_set_offline toggles the context and records a setOffline step", async () => {
  const calls: boolean[] = [];
  const { tools, steps } = harness({ setOffline: async (offline: boolean) => void calls.push(offline) });
  const tool = tools.find((t) => t.name === "browser_set_offline")!;
  const off = await tool.handler({ offline: true });
  assert.equal(off.isError, undefined);
  await tool.handler({ offline: false });
  assert.deepEqual(calls, [true, false]);
  assert.deepEqual(steps, [
    { kind: "setOffline", offline: true },
    { kind: "setOffline", offline: false },
  ]);
});

test("browser_drag refuses a zero-distance drag and points at the tap tools", async () => {
  const { byName, steps, calls } = harness();
  const r = await byName("browser_drag").handler({ fromX: 10, fromY: 10, toX: 10, toY: 10 });
  assert.equal(r.isError, true);
  assert.match(r.text, /browser_tap/);
  assert.deepEqual(steps, []);
  assert.deepEqual(calls, []);
});

test("browser_tap records a target tap, a selector tap and a point tap", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_tap").handler({ ref: 4 });
  await byName("browser_tap").handler({ testId: "tap-layer" });
  await byName("browser_tap").handler({ x: 20, y: 40 });
  assert.deepEqual(calls, ["tap:4", "tapSelector:tap-layer:", "tapAt:20:40"]);
  assert.equal(steps[0].kind, "tap");
  assert.deepEqual(steps[1], { kind: "tap", target: { testId: "tap-layer", description: '[data-testid="tap-layer"]' } });
  assert.deepEqual(steps[2], { kind: "tap", x: 20, y: 40 });
});

test("browser_tap needs exactly one way to locate the tap", async () => {
  const { byName, steps } = harness();
  assert.equal((await byName("browser_tap").handler({})).isError, true);
  assert.equal((await byName("browser_tap").handler({ ref: 1, x: 2, y: 3 })).isError, true);
  assert.equal((await byName("browser_tap").handler({ x: 2 })).isError, true);
  assert.deepEqual(steps, []);
});

test("browser_swipe records absolute coordinates for a direction swipe", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_swipe").handler({ direction: "up", distance: 400 });
  assert.deepEqual(steps, [{ kind: "swipe", fromX: 195, fromY: 622, toX: 195, toY: 222 }]);
  assert.deepEqual(calls, ["swipe:195:622:195:222:default"]);
  await byName("browser_swipe").handler({ fromX: 1, fromY: 2, toX: 3, toY: 4, durationMs: 500 });
  assert.deepEqual(steps[1], { kind: "swipe", fromX: 1, fromY: 2, toX: 3, toY: 4, durationMs: 500 });
  assert.equal((await byName("browser_swipe").handler({ direction: "up", fromX: 1 })).isError, true);
  assert.equal((await byName("browser_swipe").handler({ fromX: 1, fromY: 1, toX: 1, toY: 1 })).isError, true);
});

test("browser_go_back records goBack, or goForward with forward=true", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_go_back").handler({});
  await byName("browser_go_back").handler({ forward: true });
  assert.deepEqual(steps, [{ kind: "goBack" }, { kind: "goForward" }]);
  assert.deepEqual(calls, ["goBack", "goForward"]);
});

test("browser_go_back with nothing to go back to is an error and records nothing", async () => {
  const { byName, steps } = harness({
    goBack: async () => {
      throw new Error("Cannot go back: the tab has no previous page in its history.");
    },
  });
  const r = await byName("browser_go_back").handler({});
  assert.equal(r.isError, true);
  assert.deepEqual(steps, []);
});

test("browser_press without a target presses on the focus; with one, on the element", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_press").handler({ key: "Tab" });
  await byName("browser_press").handler({ key: "Enter", testId: "email" });
  assert.deepEqual(steps, [
    { kind: "press", key: "Tab" },
    { kind: "press", key: "Enter", target: { testId: "email", description: '[data-testid="email"]' } },
  ]);
  assert.deepEqual(calls, ["press:Tab", "targetFor:email", 'pressOn:[data-testid="email"]:Enter']);
  assert.equal((await byName("browser_press").handler({ key: "a", ref: 1, testId: "x" })).isError, true);
});

test("browser_assert_focused records the ladder target and the timeout", async () => {
  const { byName, steps, calls } = harness();
  await byName("browser_assert_focused").handler({ testId: "seek-slider", timeoutMs: 2000 });
  assert.deepEqual(steps, [
    { kind: "assertFocused", target: { testId: "seek-slider", description: '[data-testid="seek-slider"]' }, timeout: 2000 },
  ]);
  assert.deepEqual(calls, ["targetFor:seek-slider", 'assertFocused:[data-testid="seek-slider"]:2000']);
  assert.equal((await byName("browser_assert_focused").handler({})).isError, true);
  assert.equal(steps.length, 1);
});
