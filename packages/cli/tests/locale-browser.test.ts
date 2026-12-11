import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { BrowserSession, closeBrowsers } from "../src/runner/browser.js";
import type { ResolvedViewport } from "../src/viewports.js";

/**
 * Real-browser proof for the per-scenario browser language: the server sees
 * the declared Accept-Language on navigations and subresources, the page and
 * its popups see navigator.language(s).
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
const RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scout-locale-"));

let server: http.Server;
let baseUrl = "";
const acceptLanguage = new Map<string, string>();

before(async () => {
  server = http.createServer((req, res) => {
    acceptLanguage.set(String(req.url), String(req.headers["accept-language"] ?? ""));
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><html><body>hi</body></html>");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
  await closeBrowsers();
  server?.close();
  fs.rmSync(RUN_DIR, { recursive: true, force: true });
});

const nav = (s: BrowserSession) =>
  s.page.evaluate(() => ({ language: navigator.language, languages: [...navigator.languages] }));

test("languages set navigator.languages and a weighted Accept-Language", { skip: SKIP }, async () => {
  const s = await BrowserSession.launch({
    baseUrl,
    headless: true,
    runDir: RUN_DIR,
    viewport: VIEWPORT,
    locale: "es-ES",
    languages: ["es-ES", "es", "en"],
    extraHeaders: { "x-bypass": "1" },
  });
  try {
    await s.navigate("/");
    await s.page.evaluate(() => fetch("/api"));
    assert.equal(acceptLanguage.get("/"), "es-ES,es;q=0.9,en;q=0.8", "navigation");
    assert.equal(acceptLanguage.get("/api"), "es-ES,es;q=0.9,en;q=0.8", "subresource");
    assert.deepEqual(await nav(s), { language: "es-ES", languages: ["es-ES", "es", "en"] });
    const [popup] = await Promise.all([s.page.waitForEvent("popup"), s.page.evaluate(() => window.open("/pop"))]);
    await popup.waitForLoadState();
    assert.deepEqual(await popup.evaluate(() => [...navigator.languages]), ["es-ES", "es", "en"]);
  } finally {
    await s.close();
  }
});

test("a locale alone sets navigator.language and Accept-Language", { skip: SKIP }, async () => {
  const s = await BrowserSession.launch({ baseUrl, headless: true, runDir: RUN_DIR, viewport: VIEWPORT, locale: "en-US" });
  try {
    await s.navigate("/");
    assert.match(acceptLanguage.get("/") ?? "", /^en-US/);
    assert.equal((await nav(s)).language, "en-US");
  } finally {
    await s.close();
  }
});
