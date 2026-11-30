import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { chromium } from "playwright";
import { BrowserSession, closeBrowsers } from "../src/runner/browser.js";
import { replaySteps } from "../src/runner/script-runner.js";
import { parseSteps } from "../src/runner/step-schema.js";
import type { Target } from "../src/types.js";
import type { ResolvedViewport } from "../src/viewports.js";

/**
 * Real-browser proof that assertNetwork sees what a page SENDS, not only what
 * it got back: a POST fired by a timer long after the page settled (a batched
 * analytics flush), a navigator.sendBeacon on pagehide, a request that never
 * gets a response, and the request body via requestIncludes.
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
const RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scout-network-capture-"));

after(async () => {
  await closeBrowsers();
  fs.rmSync(RUN_DIR, { recursive: true, force: true });
});

const link = (name: string): Target => ({ role: "link", name, description: `link "${name}"` });

const event = (name: string): string => JSON.stringify({ events: [{ eventName: name, properties: { plan: "free" } }] });

/** A tracker that batches events and flushes them on a 5 s timer. */
const DELAYED = `<!doctype html><html><body><div id="ready">ready</div><script>
  setTimeout(() => fetch('/api/analytics/batch', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: ${JSON.stringify(event("checkout_started"))}
  }), 5000);
</script></body></html>`;

/** Flushes on pagehide with sendBeacon — a request the page never waits on, and the server never answers. */
const BEACON = `<!doctype html><html><body><a href="/next">Next</a><script>
  addEventListener('pagehide', () => navigator.sendBeacon('/api/analytics/batch?hold=1', ${JSON.stringify(event("page_left"))}));
</script></body></html>`;

/** Fires a POST the server never answers, and a GET that fails. */
const HANG = `<!doctype html><html><body><div id="ready">ready</div><script>
  fetch('/api/hang', { method: 'POST', body: 'ping' }).catch(() => {});
  fetch('/api/flaky').catch(() => {});
</script></body></html>`;

interface Fixture {
  url: string;
  /** Request bodies that reached the server on /api/analytics/batch. */
  tracked: string[];
  close: () => Promise<void>;
}

function startFixture(): Promise<Fixture> {
  const tracked: string[] = [];
  const server = http.createServer((req, res) => {
    const p = new URL(req.url ?? "/", "http://x").pathname;
    const send = (type: string, body: string): void => {
      res.writeHead(200, { "content-type": type, "cache-control": "no-store" });
      res.end(body);
    };
    if (p === "/delayed") return send("text/html", DELAYED);
    if (p === "/beacon") return send("text/html", BEACON);
    if (p === "/hang-page") return send("text/html", HANG);
    if (p === "/next") return send("text/html", "<!doctype html><p>next page</p>");
    if (p === "/api/hang") return; // never answered
    if (p === "/api/flaky") return req.socket.destroy(); // network error, no response
    if (p === "/api/analytics/batch") {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        tracked.push(body);
        // ?hold=1: read the body but never answer, like a beacon whose page is gone.
        if (new URL(req.url ?? "/", "http://x").searchParams.has("hold")) return;
        res.writeHead(204);
        res.end();
      });
      return;
    }
    res.writeHead(404);
    res.end();
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}/`,
        tracked,
        close: () =>
          new Promise<void>((r) => {
            server.closeAllConnections();
            server.close(() => r());
          }),
      });
    });
  });
}

async function withSession<T>(fn: (s: BrowserSession, fixture: Fixture) => Promise<T>): Promise<T> {
  const fixture = await startFixture();
  const session = await BrowserSession.launch({ baseUrl: fixture.url, headless: true, runDir: RUN_DIR, viewport: VIEWPORT });
  try {
    return await fn(session, fixture);
  } finally {
    await session.close();
    await fixture.close();
  }
}

test("a POST flushed by a 5 s timer passes on replay with timeout 8000, and fails fast with timeout 0", { skip: SKIP }, async () => {
  await withSession(async (s) => {
    const fast = parseSteps([
      { kind: "navigate", url: "/delayed" },
      { kind: "waitForText", text: "ready" },
      { kind: "assertNetwork", method: "POST", urlGlob: "**/api/analytics/batch", requestIncludes: ["checkout_started"], timeout: 0 },
    ]);
    const t0 = Date.now();
    const miss = await replaySteps(s, fast);
    assert.equal(miss.passed, false);
    assert.match(miss.error ?? "", /No observed request matched POST \*\*\/api\/analytics\/batch/);
    assert.ok(Date.now() - t0 < 4_000, "timeout 0 must not wait for the flush");
  });

  await withSession(async (s, fixture) => {
    const waited = parseSteps([
      { kind: "navigate", url: "/delayed" },
      { kind: "waitForText", text: "ready" },
      { kind: "assertNetwork", method: "POST", urlGlob: "**/api/analytics/batch", status: "2xx", requestIncludes: ["checkout_started"], timeout: 8000 },
    ]);
    const t0 = Date.now();
    const ok = await replaySteps(s, waited);
    assert.equal(ok.passed, true, ok.error);
    assert.ok(Date.now() - t0 >= 4_000, "the match can only exist once the 5 s flush fired");
    assert.equal(fixture.tracked.length, 1);
  });
});

test("a sendBeacon fired on pagehide is matched after navigating away, by its request body", { skip: SKIP }, async () => {
  await withSession(async (s, fixture) => {
    const replay = await replaySteps(
      s,
      parseSteps([
        { kind: "navigate", url: "/beacon" },
        { kind: "click", target: link("Next") },
        { kind: "waitForText", text: "next page" },
        { kind: "assertNetwork", method: "POST", urlGlob: "**/api/analytics/batch", requestIncludes: ["page_left", "eventName"], timeout: 5000 },
      ])
    );
    assert.equal(replay.passed, true, replay.error);
    assert.equal(fixture.tracked.length, 1);
    assert.match(s.formatLogs(), /POST (NO-RESPONSE|ABORTED \(net::ERR_ABORTED\)) .*\/api\/analytics\/batch\?hold=1\n\s+body: .*page_left/);
    // It never got a response, so a status matcher must not match it.
    await assert.rejects(s.assertNetwork({ urlGlob: "**/api/analytics/batch", status: "2xx" }, 300), /No observed request matched/);

    // A body that lacks the substring fails, naming what was missing.
    await assert.rejects(
      s.assertNetwork({ method: "POST", urlGlob: "**/api/analytics/batch", requestIncludes: ["checkout_started"] }, 200),
      /POST \*\*\/api\/analytics\/batch happened \(1x\), but no request body contained all of: checkout_started\. \(waited \d+ms\)/
    );
    // An empty substring would match every body: rejected before any matching.
    await assert.rejects(
      s.assertNetwork({ urlGlob: "**/api/analytics/batch", requestIncludes: [""] }, 0),
      /requestIncludes.*non-empty/
    );
  });
});

test("requests with no response are logged; a status matcher never matches them", { skip: SKIP }, async () => {
  await withSession(async (s, fixture) => {
    await s.page.goto(new URL("/hang-page", fixture.url).href);
    // The unanswered POST and the failed GET both exist without a status matcher…
    await s.assertNetwork({ method: "POST", urlGlob: "**/api/hang", requestIncludes: ["ping"] }, 3000);
    await s.assertNetwork({ method: "GET", urlGlob: "**/api/flaky" }, 3000);
    // …but never match a status, not even 0 or a class.
    for (const status of [200, "2xx", 0] as const) {
      await assert.rejects(s.assertNetwork({ urlGlob: "**/api/hang", status }, 300), /No observed request matched/);
      await assert.rejects(s.assertNetwork({ urlGlob: "**/api/flaky", status }, 300), /No observed request matched/);
    }
    const logs = s.formatLogs();
    assert.match(logs, /POST NO-RESPONSE .*\/api\/hang/);
    assert.match(logs, /GET ABORTED \(net::[A-Z_]+\) .*\/api\/flaky/);
  });
});

test("a request failed by failNetwork is logged once, as injected — not also as real traffic", { skip: SKIP }, async () => {
  await withSession(async (s, fixture) => {
    await s.page.goto(new URL("/next", fixture.url).href);
    await s.failNetwork({ urlGlob: "**/api/analytics/batch", mode: "abort", times: 1 });
    await s.page.evaluate(() => fetch("/api/analytics/batch", { method: "POST", body: "first" }).catch(() => {}));
    await s.assertNetwork({ urlGlob: "**/api/analytics/batch", injected: true, requestIncludes: ["first"] }, 3000);
    // The only request was injected, so plain (real-traffic) assertions see nothing.
    await assert.rejects(s.assertNetwork({ urlGlob: "**/api/analytics/batch" }, 300), /No observed request matched/);
    // The next one (budget spent) is real traffic again.
    await s.page.evaluate(() => fetch("/api/analytics/batch", { method: "POST", body: "second" }));
    await s.assertNetwork({ urlGlob: "**/api/analytics/batch", status: 204, requestIncludes: ["second"] }, 3000);
    const lines = s.formatLogs().split("\n").filter((l) => /^\s+POST .*\/api\/analytics\/batch/.test(l));
    assert.equal(lines.length, 2, lines.join("\n"));
  });
});
