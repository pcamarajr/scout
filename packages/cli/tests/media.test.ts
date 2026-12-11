import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { resolveMedia, type ScoutConfig } from "../src/config.js";
import { mergeMedia, parseInlineMedia, parseMediaBlock, validateMedia } from "../src/media.js";
import { parseSpec } from "../src/specs.js";

function specFile(body: string): { file: string; root: string; cwd: string } {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "scout-media-spec-"));
  const root = path.join(cwd, ".scout", "specs");
  fs.mkdirSync(root, { recursive: true });
  const file = path.join(root, "pwa.scout.md");
  fs.writeFileSync(file, body);
  return { file, root, cwd };
}

test("media block and inline override validate against closed value lists", () => {
  assert.deepEqual(parseMediaBlock({ reducedMotion: "reduce", displayMode: "standalone" }, "x"), {
    reducedMotion: "reduce",
    displayMode: "standalone",
  });
  assert.equal(parseMediaBlock(undefined, "x"), undefined);
  assert.deepEqual(parseInlineMedia("colorScheme=dark, forcedColors=active", "x"), {
    colorScheme: "dark",
    forcedColors: "active",
  });
  assert.throws(() => validateMedia({ reducedMotion: "yes" }, "x"), /Invalid media reducedMotion "yes".*reduce, no-preference/);
  assert.throws(() => validateMedia({ displaymode: "standalone" }, "x"), /Unknown media field "displaymode"/);
  assert.throws(() => parseInlineMedia("standalone", "x"), /Expected field=value/);
  assert.throws(() => parseInlineMedia(" ", "x"), /Empty "media" override/);
});

test("mergeMedia: override wins per field", () => {
  assert.deepEqual(mergeMedia({ reducedMotion: "reduce", colorScheme: "dark" }, { colorScheme: "light" }), {
    reducedMotion: "reduce",
    colorScheme: "light",
  });
  assert.equal(mergeMedia(undefined, undefined), undefined);
});

test("spec frontmatter media merges per field with a per-scenario override", () => {
  const { file, root, cwd } = specFile(`---
feature: PWA
media:
  displayMode: standalone
  colorScheme: dark
---

## Splash in the installed app
Open the app; the splash appears.

## Static logo under reduced motion
media: reducedMotion=reduce, displayMode=browser

Open the app; the logo does not animate.
`);
  const [a, b] = parseSpec(file, root, cwd);
  assert.deepEqual(a.media, { displayMode: "standalone", colorScheme: "dark" });
  assert.deepEqual(b.media, { displayMode: "browser", colorScheme: "dark", reducedMotion: "reduce" });
});

test("a bad media override in a spec fails the load", () => {
  const { file, root, cwd } = specFile("## A\nmedia: displayMode=app\n\nOpen it.\n");
  assert.throws(() => parseSpec(file, root, cwd), /Invalid media displayMode "app"/);
});

test("resolveMedia: the profile's media is the base, the scenario wins per field", () => {
  const config = {
    profiles: { qa: { media: { reducedMotion: "reduce", colorScheme: "light" } } },
  } as unknown as ScoutConfig;
  const scenario = { profile: "qa", media: { colorScheme: "dark" } } as Parameters<typeof resolveMedia>[0];
  assert.deepEqual(resolveMedia(scenario, config), { reducedMotion: "reduce", colorScheme: "dark" });
  const bad = { profiles: { qa: { media: { colorScheme: "blue" } } } } as unknown as ScoutConfig;
  assert.throws(() => resolveMedia(scenario, bad), /profile "qa" media/);
});
