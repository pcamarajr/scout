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
import type { ResolvedViewport } from "../src/viewports.js";

/**
 * Real-browser proof for `assertFocused` and press-on-target: Enter in a field
 * submits its form and the focus moves where the app puts it; the assertion
 * waits for focus, follows open shadow roots, falls back to a recorded
 * strategy, and names the focused element when it fails.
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

const VIEWPORT: ResolvedViewport = { name: "desktop", width: 1280, height: 800 };
const RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scout-focus-"));

const PAGE = `<!doctype html><html><body>
  <form id="f" onsubmit="event.preventDefault(); setTimeout(() => document.getElementById('result').focus(), 300);">
    <label>Email <input data-testid="email" name="email"></label>
    <button type="submit">Send</button>
  </form>
  <div id="result" tabindex="-1" data-testid="result">Sent</div>
  <shadow-host data-testid="host"></shadow-host>
  <script>
    const host = document.querySelector('shadow-host');
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<input data-testid="inner" aria-label="Inner">';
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
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  await closeBrowsers();
  server?.close();
  fs.rmSync(RUN_DIR, { recursive: true, force: true });
});

const launch = () => BrowserSession.launch({ baseUrl, headless: true, runDir: RUN_DIR, viewport: VIEWPORT });

test("Enter on a field submits, and assertFocused waits for the focus to move", { skip: SKIP }, async () => {
  const s = await launch();
  try {
    await s.navigate("/");
    const email = await s.targetFor({ testId: "email" });
    assert.equal(email.testId, "email");
    await s.pressOn(email, "Enter");
    await s.assertFocused(await s.targetFor({ testId: "result" }), 3000);
  } finally {
    await s.close();
  }
});

test("a failed focus assertion names the focused element", { skip: SKIP }, async () => {
  const s = await launch();
  try {
    await s.navigate("/");
    await s.pressOn(await s.targetFor({ testId: "email" }), "a");
    await assert.rejects(
      () => s.assertFocused({ testId: "result", description: "result" }, 300),
      /Expected result to be focused, but focus is on <input data-testid="email">/
    );
    await assert.rejects(() => s.assertFocused({ testId: "nope", description: "nope" }, 200), /not found within 200ms/);
  } finally {
    await s.close();
  }
});

test("focus inside an open shadow root counts", { skip: SKIP }, async () => {
  const s = await launch();
  try {
    await s.navigate("/");
    await s.page.getByLabel("Inner").focus();
    await s.assertFocused({ testId: "inner", description: "inner" }, 1000);
  } finally {
    await s.close();
  }
});

test("a recorded press-on-target + assertFocused replays, using a fallback when needed", { skip: SKIP }, async () => {
  const steps = parseSteps([
    { kind: "navigate", url: "/" },
    { kind: "press", key: "Enter", target: { testId: "email", description: "email" } },
    {
      kind: "assertFocused",
      // Primary no longer resolves; the recorded fallback does.
      target: { testId: "renamed-result", description: "result", fallbacks: [{ css: "#result", description: "#result" }] },
      timeout: 3000,
    },
  ]);
  const s = await launch();
  try {
    const outcome = await replaySteps(s, steps);
    assert.equal(outcome.passed, true, outcome.error);
    assert.equal(outcome.fallbacks?.length, 1);
  } finally {
    await s.close();
  }
});
