import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium } from "playwright";
import { BrowserSession, closeBrowsers } from "../src/runner/browser.js";
import type { ScenarioMedia } from "../src/types.js";
import type { ResolvedViewport } from "../src/viewports.js";

/**
 * Real-browser proof for media emulation: native reducedMotion/colorScheme/
 * forcedColors reach CSS and matchMedia, and the displayMode shim answers
 * matchMedia (compound queries, the original `.media`) and
 * navigator.standalone, on the first page and on popups.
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

const VIEWPORT: ResolvedViewport = { name: "mobile", width: 390, height: 844 };
const RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "scout-media-"));

const PAGE = `<!doctype html><html><head><style>
  #motion { animation-name: spin; }
  @media (prefers-reduced-motion: reduce) { #motion { animation-name: none; } }
</style></head><body><div id="motion">logo</div></body></html>`;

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

const launch = (media?: ScenarioMedia) =>
  BrowserSession.launch({ baseUrl, headless: true, runDir: RUN_DIR, viewport: VIEWPORT, media });

const probe = (s: BrowserSession) =>
  s.page.evaluate(() => ({
    reduce: matchMedia("(prefers-reduced-motion: reduce)").matches,
    dark: matchMedia("(prefers-color-scheme: dark)").matches,
    forced: matchMedia("(forced-colors: active)").matches,
    standalone: matchMedia("(display-mode: standalone)").matches,
    browser: matchMedia("(display-mode: browser)").matches,
    compound: matchMedia("screen and (display-mode: standalone), (display-mode: fullscreen)").matches,
    media: matchMedia("(display-mode: standalone)").media,
    navStandalone: (navigator as unknown as { standalone?: boolean }).standalone,
    animation: getComputedStyle(document.getElementById("motion")!).animationName,
  }));

test("native media features reach CSS and matchMedia", { skip: SKIP }, async () => {
  const s = await launch({ reducedMotion: "reduce", colorScheme: "dark", forcedColors: "active" });
  try {
    await s.navigate("/");
    const p = await probe(s);
    assert.equal(p.reduce, true);
    assert.equal(p.dark, true);
    assert.equal(p.forced, true);
    assert.equal(p.animation, "none", "the CSS reduced-motion rule applied");
  } finally {
    await s.close();
  }
});

test("displayMode standalone is seen by matchMedia and navigator.standalone", { skip: SKIP }, async () => {
  const s = await launch({ displayMode: "standalone" });
  try {
    await s.navigate("/");
    const p = await probe(s);
    assert.equal(p.standalone, true);
    assert.equal(p.browser, false);
    assert.equal(p.compound, true);
    assert.equal(p.media, "(display-mode: standalone)");
    assert.equal(p.navStandalone, true);
    assert.equal(p.reduce, false, "unrelated features keep their default");
    // Popups get the shim too.
    const [popup] = await Promise.all([s.page.waitForEvent("popup"), s.page.evaluate(() => window.open("/"))]);
    await popup.waitForLoadState();
    assert.equal(await popup.evaluate(() => matchMedia("(display-mode: standalone)").matches), true);
  } finally {
    await s.close();
  }
});

test("without media, the browser defaults are untouched", { skip: SKIP }, async () => {
  const s = await launch();
  try {
    await s.navigate("/");
    const p = await probe(s);
    assert.equal(p.standalone, false);
    assert.equal(p.browser, true);
    assert.equal(p.reduce, false);
    assert.equal(p.navStandalone, undefined);
  } finally {
    await s.close();
  }
});

test("displayMode fullscreen answers only fullscreen", { skip: SKIP }, async () => {
  const s = await launch({ displayMode: "fullscreen" });
  try {
    await s.navigate("/");
    const p = await probe(s);
    assert.equal(p.standalone, false);
    assert.equal(p.compound, true);
    assert.equal(p.navStandalone, undefined);
  } finally {
    await s.close();
  }
});
