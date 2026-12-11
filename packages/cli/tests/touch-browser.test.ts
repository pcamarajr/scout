import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { BrowserSession, closeBrowsers } from "../src/runner/browser.js";
import { replaySteps } from "../src/runner/script-runner.js";
import { parseSteps } from "../src/runner/step-schema.js";
import type { Step } from "../src/types.js";
import type { ResolvedViewport } from "../src/viewports.js";

/**
 * Real-browser proof for the touch primitives: `swipe` delivers real
 * TouchEvents (touchstart, several touchmove, touchend) that a touch-only
 * handler sees, `tap` produces pointerType "touch" plus the synthesized
 * click, both replay deterministically, and a context without touch fails
 * with an actionable error instead of doing nothing.
 *
 * Auto-skips when no Chromium is installed (CI does not `playwright install`).
 */
const browserAvailable = await (async () => {
  try {
    const b = await chromium.launch({ headless: true });
    await b.close();
    return true;
  } catch {
    return false;
  }
})();
const SKIP = browserAvailable ? false : "no Chromium available (run `npx playwright install chromium`)";

const TOUCH: ResolvedViewport = { name: "mobile", width: 390, height: 844, isMobile: true, hasTouch: true };
const DESKTOP: ResolvedViewport = { name: "desktop", width: 1280, height: 800 };
const RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scout-touch-"));

/** A full-screen gesture layer that only listens to touch (like a video feed). */
const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width"></head>
<body style="margin:0">
  <div data-testid="layer" style="position:fixed;inset:0"></div>
  <script>
    window.__log = [];
    const log = (s) => window.__log.push(s);
    const layer = document.querySelector('[data-testid="layer"]');
    let startY = 0;
    layer.addEventListener('touchstart', (e) => { startY = e.touches[0].clientY; log('touchstart'); }, { passive: true });
    layer.addEventListener('touchmove', () => log('touchmove'), { passive: true });
    layer.addEventListener('touchend', (e) => {
      const dy = e.changedTouches[0].clientY - startY;
      log('touchend:' + Math.round(dy));
      document.title = dy < -100 ? 'swiped-up' : 'tapped';
    });
    layer.addEventListener('pointerdown', (e) => log('pointerdown:' + e.pointerType));
    layer.addEventListener('click', () => log('click'));
  </script>
</body></html>`;

let server: http.Server;
let baseUrl = "";

before(async () => {
  server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(PAGE);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

after(async () => {
  await closeBrowsers();
  server?.close();
  fs.rmSync(RUN_DIR, { recursive: true, force: true });
});

const launch = (viewport: ResolvedViewport) =>
  BrowserSession.launch({ baseUrl, headless: true, runDir: RUN_DIR, viewport });

const events = (s: BrowserSession) => s.page.evaluate(() => (window as unknown as { __log: string[] }).__log);

test("swipe sends real touch events with a trajectory", { skip: SKIP }, async () => {
  const s = await launch(TOUCH);
  try {
    await s.navigate("/");
    await s.swipe(195, 600, 195, 200, { durationMs: 200, steps: 8 });
    const log = await events(s);
    // Pointer handlers see a touch pointer too (never "mouse").
    assert.ok(log.includes("pointerdown:touch"), log.join(","));
    const touch = log.filter((e) => e.startsWith("touch"));
    assert.equal(touch[0], "touchstart");
    assert.equal(touch.filter((e) => e === "touchmove").length, 8);
    assert.equal(touch.at(-1), "touchend:-400");
    assert.ok(!log.includes("click"), "a swipe is not a click");
    assert.equal(await s.page.title(), "swiped-up");
  } finally {
    await s.close();
  }
});

test("tap by target and by coordinates is a touch, then a click", { skip: SKIP }, async () => {
  const s = await launch(TOUCH);
  try {
    await s.navigate("/");
    const target = await s.tapSelector({ testId: "layer" });
    assert.equal(target.testId, "layer");
    let log = await events(s);
    assert.ok(log.includes("touchstart"), log.join(","));
    assert.ok(log.includes("pointerdown:touch"), log.join(","));
    assert.ok(log.includes("click"), log.join(","));
    assert.ok(!log.some((e) => e.startsWith("touchmove")), "a tap never moves");
    await s.page.evaluate(() => ((window as unknown as { __log: string[] }).__log.length = 0));
    await s.tapAt(100, 100);
    log = await events(s);
    assert.deepEqual(log.filter((e) => e === "touchstart" || e === "click"), ["touchstart", "click"]);
    assert.equal(await s.page.title(), "tapped");
  } finally {
    await s.close();
  }
});

test("recorded tap and swipe steps replay deterministically", { skip: SKIP }, async () => {
  const steps: Step[] = parseSteps([
    { kind: "navigate", url: "/" },
    { kind: "tap", target: { testId: "layer", description: '[data-testid="layer"]' } },
    { kind: "assertUrl", pattern: "/" },
    { kind: "swipe", fromX: 195, fromY: 700, toX: 195, toY: 150, durationMs: 150 },
  ]);
  for (let run = 0; run < 2; run++) {
    const s = await launch(TOUCH);
    try {
      const outcome = await replaySteps(s, steps);
      assert.equal(outcome.passed, true, outcome.error);
      assert.equal(await s.page.title(), "swiped-up");
    } finally {
      await s.close();
    }
  }
});

test("a context without touch fails tap and swipe with an actionable error", { skip: SKIP }, async () => {
  const s = await launch(DESKTOP);
  try {
    await s.navigate("/");
    await assert.rejects(() => s.swipe(10, 500, 10, 100), /no touch support.*viewports: \[mobile\]/);
    await assert.rejects(() => s.tapAt(10, 10), /no touch support/);
    const outcome = await replaySteps(s, parseSteps([{ kind: "tap", x: 10, y: 10 }]));
    assert.equal(outcome.passed, false);
    assert.match(outcome.error ?? "", /no touch support/);
  } finally {
    await s.close();
  }
});
