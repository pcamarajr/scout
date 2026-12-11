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
 * Real-browser proof for `goBack`/`goForward`: they traverse session history
 * like the browser buttons — across documents, and within a client-side
 * router (pushState → popstate, same document, no reload) — and fail loudly
 * when there is nothing to go back or forward to.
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
const RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scout-history-"));

/** A tiny SPA: "Open detail" pushes /detail client-side; popstate re-renders. */
const SPA = `<!doctype html><html><body>
  <button onclick="go()">Open detail</button><a href="/other">Other page</a>
  <div id="view"></div>
  <script>
    window.__loadId = Math.random();
    window.__pops = 0;
    const render = () => { document.getElementById('view').textContent = location.pathname === '/detail' ? 'Detail view' : 'Home view'; };
    function go() { history.pushState({}, '', '/detail'); render(); }
    window.addEventListener('popstate', () => { window.__pops++; render(); });
    render();
  </script>
</body></html>`;

let server: http.Server;
let baseUrl = "";

before(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(req.url === "/other" ? "<!doctype html><html><body><h1>Other page</h1></body></html>" : SPA);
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

test("goBack / goForward traverse history across documents", { skip: SKIP }, async () => {
  const s = await launch();
  try {
    await s.navigate("/");
    await s.navigate("/other");
    await s.goBack();
    assert.equal(new URL(s.page.url()).pathname, "/");
    await s.goForward();
    assert.equal(new URL(s.page.url()).pathname, "/other");
  } finally {
    await s.close();
  }
});

test("goBack inside a client-side router fires popstate without a reload", { skip: SKIP }, async () => {
  const s = await launch();
  try {
    await s.navigate("/");
    const loadId = await s.page.evaluate(() => (window as unknown as { __loadId: number }).__loadId);
    await s.page.getByRole("button", { name: "Open detail" }).click();
    await s.assertVisible("Detail view");
    await s.goBack();
    assert.equal(new URL(s.page.url()).pathname, "/");
    await s.assertVisible("Home view");
    const after = await s.page.evaluate(() => ({
      loadId: (window as unknown as { __loadId: number }).__loadId,
      pops: (window as unknown as { __pops: number }).__pops,
    }));
    assert.equal(after.loadId, loadId, "same document — the router handled it");
    assert.equal(after.pops, 1);
  } finally {
    await s.close();
  }
});

test("there is nothing to go back or forward to: fails loudly", { skip: SKIP }, async () => {
  const s = await launch();
  try {
    await s.navigate("/");
    // The tab's initial about:blank is not a page to go back to.
    await assert.rejects(() => s.goBack(), /Cannot go back/);
    await assert.rejects(() => s.goForward(), /Cannot go forward/);
  } finally {
    await s.close();
  }
});

test("a recorded goBack replays deterministically", { skip: SKIP }, async () => {
  const steps = parseSteps([
    { kind: "navigate", url: "/" },
    { kind: "click", target: { role: "button", name: "Open detail", description: "Open detail" } },
    { kind: "assertUrl", pattern: "/detail" },
    { kind: "goBack" },
    { kind: "assertVisible", text: "Home view" },
    { kind: "goForward" },
    { kind: "assertUrl", pattern: "/detail" },
  ]);
  for (let run = 0; run < 2; run++) {
    const s = await launch();
    try {
      const outcome = await replaySteps(s, steps);
      assert.equal(outcome.passed, true, outcome.error);
    } finally {
      await s.close();
    }
  }
});
