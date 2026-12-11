# Scout — browser QA for AI agents

Scout turns **natural-language scenarios** into **AI-verified, deterministically-replayed** browser tests. A scenario is written in plain English in a `.scout.md` file; on its first `scout go` an AI agent drives a real browser (Playwright), judges the outcome, and records a deterministic script. Every later run replays that script with **no LLM** — fast and free — and only falls back to AI when the script breaks (self-heal).

This file is the **single source of truth** for how an AI agent should help a QA team work with Scout in this repo. The Claude Code skill and the Cursor rule both point here.

## Your primary job: co-author scenarios with QA

When a QA person describes a flow they want covered, **you write the `.scout.md` directly** — do not make them hand-write it. You have full repo context (routes, components, copy, auth), so you can author a richer, more accurate spec than the CLI scaffold (`scout create`) ever could. Then you verify it and iterate with the human until it is green.

The loop:

1. **Author** — translate the QA person's intent into one or more scenarios in a `.scout.md` file (format below). Capture the flow *and* the expected behavior, in plain language. No selectors, no code.
2. **Verify** — run `scout go` (optionally `-s <slug>` to target one scenario). The first run is AI-driven, in a real browser.
3. **Interpret** — read the verdict Scout reports and relay it to the human verbatim (see *Verdicts* below).
4. **Iterate** — refine the scenario text with QA until the verdict is `verified`, then commit the `.scout.md` and the recorded script.

> `scout create <name> -f <feature> -c <text>` exists as a convenience for **humans without an agent**. As the agent, prefer authoring the `.scout.md` directly — you can write a fuller spec from repo context.

## ⛔ Verification-integrity rule (non-negotiable)

**Never declare a scenario working, passing, or done without actually running `scout go` and reporting the real verdict.**

- Do **not** fabricate, assume, or predict success. Run it.
- Report the verdict Scout produced **verbatim** — including the `reason` line.
- If the result is `failed`, `partial`, or `blocked`, say so honestly. If a replay **healed**, surface that and show the script diff so a human can review what changed.

This rule protects Scout's entire value proposition: a verdict is trustworthy only because it came from a real run. Inventing one poisons the suite.

## The `.scout.md` authoring guide

Scenarios live as markdown under `.scout/specs/**/*.scout.md` — **one file per feature/component**, versioned and reviewed like any other test. The markdown is a **pure input**: a run never writes back to it (status lives in `.scout/runs/`), so the spec diff only ever reflects an intent change.

Format:

```markdown
---
feature: Paywall          # optional; defaults to the filename
profile: anon             # optional; default auth profile for scenarios below
tags: [monetization]      # optional
viewports: [mobile]       # optional; viewports each scenario below runs in
---

## Free user hits paywall on ep 3
Open ep 3 of series X without login; the paywall appears with a signup CTA.

## Subscriber bypasses paywall
profile: qa               # per-scenario override (also: notes, tags, viewports)
viewports: [mobile, desktop]

Logged-in subscriber opens ep 3; the episode plays with no paywall.
```

Rules that matter when you author:

- **Frontmatter** (YAML, optional): `feature` (defaults to the filename), `profile` (default auth profile), `tags`, `viewports`, `cookies`, `storage`, `device`, `media`, `locale`, `languages`, `serviceWorkers`.
- **Each `## heading` is one scenario.** Its logical slug is `<file-slug>/<scenario-slug>` (e.g. `paywall/free-user-hits-paywall-on-ep-3`) and must be unique across the suite. Duplicate headings in a file, or a scenario with no body text, are hard errors.
- **Per-scenario overrides:** immediately under a heading you may place `profile:`, `notes:`, `tags:`, `viewports:`, `grantPermissions:`, `denyPermissions:`, `geolocation:`, `cookies:`, `storage:`, `device:`, `media:`, `locale:`, `languages:`, and `serviceWorkers:` lines (before the prose) to override the file-level defaults.
- **Body = flow + expected behavior, in plain language.** Describe what the user does and what must (or must not) be true. No CSS selectors, no Playwright code — the agent discovers the real elements at run time and records them.
- A `.scout.md` whose every `##` lives inside a fenced ```` ``` ```` block parses as **zero scenarios** (that is how `example.scout.md` documents the format without polluting the suite).

## Viewports (screen sizes)

Each scenario runs in one or more **named viewports**. Declaring more than one fans the scenario out into independent verification units — each viewport gets its own recorded script (`<slug>@<viewport>.json`), its own verdict, and its own demo video. This is how you cover responsive behavior (the mobile hamburger vs the desktop nav).

Built-in viewports, usable without any config:

- **`mobile`** — iPhone 13 emulation (touch + mobile UA), pinned to 390×844.
- **`desktop`** — 1280×800, no touch.
- **`tablet`** — iPad Mini (768×1024, touch).

Declare them in the **frontmatter** (default for every scenario in the file) and override **per scenario** — a per-scenario `viewports:` list **replaces** the file-level one (it does not merge like tags), so a scenario explicitly chooses its sizes. Omitting `viewports` everywhere uses the config's `defaultViewport` (`mobile`).

```markdown
---
feature: Navigation
viewports: [mobile, desktop]   # file default: every scenario runs in both
---

## Primary nav is reachable
Open the home page and reach the "Pricing" link from the main navigation.

## Hamburger menu opens on small screens
viewports: [mobile]            # this one only matters on mobile

Open the home page; tapping the menu button reveals the navigation drawer.
```

Add or override viewports in `scout.config.json` (`viewports`), where each entry is a Playwright `device` preset and/or explicit fields (`width`, `height`, `deviceScaleFactor`, `isMobile`, `hasTouch`, `userAgent`) — they compose, so `{ "device": "iPhone 13", "width": 414 }` is the preset with its width overridden. Set the fallback with `defaultViewport`.

Notes:

- Viewport names are limited to `[a-z0-9-]` (they become script-file tokens). A name not in the registry, or an unknown `device` preset, fails the run with a clear error.
- `scout go --viewport <name>` forces one viewport ad-hoc for debugging (must exist in the registry); that run never persists a script.
- The demo video follows the viewport — a `desktop` scenario records a landscape clip.

## Browser permissions

Some flows hit native browser permission prompts (geolocation, notifications, camera, microphone) that the agent cannot click — they live outside the page DOM. Declare a permission policy so Scout sets it at browser launch, for both the AI run and deterministic replay. Three states **per permission**:

- **Not declared** → native browser behavior, untouched (a headed run may show the prompt).
- **`grantPermissions:`** → granted explicitly.
- **`denyPermissions:`** → blocked via an init-script stub, so no native prompt appears.

Declarable in the **frontmatter** (default for every scenario in the file) and overridable **per scenario** (merged per-axis: a section that sets only `denyPermissions` still inherits the file's `grantPermissions`). Lists are comma-separated.

```markdown
---
feature: Store Locator
denyPermissions: [geolocation]      # file default: never prompt for location
---

## Search falls back to manual when location is blocked
Open the store locator, search for "Merate", and confirm results appear.

## Nearby stores with a fixed location
grantPermissions: geolocation       # this scenario grants instead
geolocation: 45.69, 9.43            # required when geolocation is granted (lat, lng)

Open the store locator; the nearest store to the given coordinates is shown.
```

Notes:

- Allowed permissions: `geolocation`, `notifications`, `camera`, `microphone`, `clipboard-read`, `clipboard-write`, `midi`. An unknown name fails the load with a clear error.
- Granting `geolocation` **requires** a `geolocation: <latitude>, <longitude>` line; supplying coordinates implies granting it.
- **Grant wins over deny:** a scenario that grants a permission overrides a file-level deny of the same permission (as in the example above).
- `denyPermissions` matters mainly in **headed** runs (headless already denies silently). What changes behavior in CI is `grantPermissions` and a granted `geolocation` with coordinates.

## Cookies

When a flow's precondition is a cookie — forcing a server-side experiment variant, a feature flag, a consent state — declare it and Scout seeds it into the browser **before the first navigation**, for both the AI run and deterministic replay. Like `storageState`, it's a context-creation parameter, never a recorded step, so replay stays deterministic and the agent never needs a "set cookie" tool.

Two forms. In the **frontmatter** (file default) or a **profile** (shared base in `scout.config.json`), `cookies:` is a list of objects — the place for attributes:

```markdown
---
feature: Checkout
cookies:
  - name: hn_checkout_variant
    value: A                 # file default: variant A
  - name: consent
    value: "yes"
    httpOnly: true
    sameSite: Lax            # Strict | Lax | None
---

## Default variant
Open checkout; the file-level variant A is in effect.

## Force variant C
cookies: hn_checkout_variant=C   # per-scenario override: inline name=value

Open checkout; variant C is forced.
```

Notes:

- **Merge by name:** a profile's cookies are the base; the file frontmatter and then the per-scenario override win, keyed by cookie name. The per-`##` override is the terse inline `name=value[, n2=v2]` form (no attributes — those belong in the frontmatter/profile).
- **`name` and `value` are required;** `domain`, `path`, `expires` (unix seconds), `httpOnly`, `secure`, `sameSite` are optional. `domain`/`path` default to the host of `baseUrl` and `/`.
- **Secrets:** a `value` may use the `$ENV:VAR` placeholder (e.g. `cookies: session=$ENV:SESSION_TOKEN`) — resolved at launch, so the secret never lands in the committed spec or the agent's context. Only `value` is resolved.
- **Fail-fast:** an unknown field, a bad `sameSite`, or a missing env var is a hard error — a silently skipped cookie precondition would produce a misleading verdict.

## Local & session storage

Some features are gated not by a cookie or the server, but by the browser's own **web storage** — an open-count threshold, a "you've seen this" flag, a dismissed prompt. The agent can't set storage (it has no `page.evaluate` tool), so declare a `storage:` seed and Scout applies it **before the app loads**, for both the AI run and deterministic replay. Like `cookies`/`storageState`, it's a context-creation parameter, never a recorded step — replay re-resolves it fresh from the spec, so it stays deterministic and the agent never needs a "set storage" tool.

It seeds **both** `localStorage` and `sessionStorage` (the latter is something `storageState` can't carry) via an init-script that runs before any page script, and it can `remove` keys to guarantee a clean precondition.

Two forms. In the **frontmatter** (file default) or a **profile** (shared base in `scout.config.json`), `storage:` is an object with `local`, `session` and/or `remove`:

```markdown
---
feature: PWA install prompt
storage:
  local:
    hn_app_open_count: "2"      # file default: two prior opens
  remove:
    - hn_pwa_prompt_dismissed   # start from a non-dismissed state
---

## Below the threshold — no prompt yet
Open the app; the install prompt does not appear.

## At the threshold — prompt appears
storage: local.hn_app_open_count=3, remove=hn_other_flag

Open the app; the install prompt appears.
```

Notes:

- **Inline override form:** the per-`##` override is a single line of comma-separated tokens — `local.<key>=<value>`, `session.<key>=<value>`, or `remove=<key>`. The namespace is spelled inline because a heading override line can't carry a nested YAML object; nested objects belong in the frontmatter/profile.
- **Merge:** a profile's storage is the base; the file frontmatter and then the per-scenario override win, **per key per namespace**. `remove` lists **concatenate and dedupe** across all levels.
- **`remove` clears both namespaces:** a removed key is dropped from `localStorage` **and** `sessionStorage`. Removals apply before the seed, so a declared value always wins over a removal of the same key.
- **Secrets:** a value may use the `$ENV:VAR` placeholder — resolved at launch, so the secret never lands in the committed spec or the agent's context.
- **Fail-fast:** an unknown field (only `local`/`session`/`remove` are allowed), a non-string value, or a malformed inline token is a hard error — a silently skipped storage precondition would produce a misleading verdict.

## Device / user-agent emulation

Some UI is gated on **device or user-agent detection** — an "Add to Home Screen" sheet that only renders under an iOS-Safari UA, a layout branch that keys off touch support. By default Scout launches desktop Chromium with its own UA, so those flows can never pass. Declare a `device:` and Scout emulates it at browser launch, for both the AI run and deterministic replay. Like `cookies`/`storage`/`storageState`, it's a context-creation parameter, never a recorded step — replay re-reads the frontmatter, so it stays deterministic.

`device` names a **Playwright device descriptor** (see the [device registry](https://playwright.dev/docs/emulation#devices), e.g. `iPhone 14`, `Pixel 7`). Individual fields — `userAgent`, `viewport` (`{ width, height }`), `deviceScaleFactor`, `isMobile`, `hasTouch` — compose on top of (or without) the named device; an explicit field always wins over the device's value.

Two forms. In the **frontmatter** (file default) or a **profile** (shared base in `scout.config.json`), `device:` is an object:

```markdown
---
feature: Add to Home Screen
device:
  device: iPhone 14          # a Playwright device name (the base)
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) …"  # optional override
---

## Sheet renders under iOS Safari
Open the app; the Add-to-Home-Screen sheet appears.

## Same flow on Android
device: Pixel 7              # per-scenario inline override: a device name
Open the app; the native install banner appears instead.
```

Notes:

- **Inline override form:** the per-`##` override is a single line naming a device — `device: <device name>`. It carries a device name only; individual overrides (`userAgent`, `viewport`, …) belong in the frontmatter/profile because a heading override line can't carry a nested YAML object.
- **Merge:** a profile's device is the base; the file frontmatter and then the per-scenario override win, **per field** (an inline `device: Pixel 7` keeps a file-level `userAgent`). The `viewport` field is replaced wholesale (it's a width/height pair).
- **Composes over the viewport:** the resolved device layers on top of the run's viewport — its `viewport`/UA/`isMobile`/`hasTouch`/`deviceScaleFactor` win over the viewport's. The named viewport still determines which sizes the scenario fans out in and the run identity (`<slug>@<viewport>`).
- **Not secrets:** these fields are plain values, so there is no `$ENV:VAR` resolution (unlike cookies/storage).
- **Fail-fast:** an unknown field, an unknown device name, or a bad shape is a hard error at parse — a silently ignored device would produce a misleading verdict.

## New tabs / popups

When a click opens a new tab (a `target="_blank"` link or `window.open`), Scout's `browser_click` result flags it. The agent then calls **`browser_switch_tab`** to move control to that tab; with no argument it switches to the newest tab, or pass a `urlGlob` (e.g. `**/booking**`) to target a specific one. The switch waits for the tab to finish loading, then becomes a recorded `switchTab` step that replays deterministically.

Console and network observers are **per-tab**: assertions (`browser_assert_no_console_errors`, `browser_assert_network`, and the console-log assertion) always read the **active tab**, so after switching you assert on the right page. The browser permission policy applies to every tab in the context, including popups.

## Asserting a console log appeared

Beyond *absence* of errors, you can assert a **specific log was emitted** (e.g. a `DEBUG:[...]` line gated behind a debug flag). `browser_assert_console_message` requires a message on the **active tab** that contains **all** of the given substrings **within a single message**, optionally constrained to a `type` (`log`, `debug`, `error`, …). Inspect first (`browser_inspect_logs` now also lists `log`/`debug`/`info` messages), then assert on a **stable** substring — a prefix like `DEBUG:[FEATURE/x]`, never a volatile value — so the check tolerates unrelated console noise. It becomes a recorded step that fails the deterministic replay if the log goes missing.

## Simulating a transient network failure

For resilience scenarios ("a video segment fails to load and playback keeps going", "the API drops once and the app retries"), the agent calls **`browser_fail_network`** right **before** the moment that issues the request, continues the flow, and asserts the recovered state. It records a deterministic `failNetwork` step:

- `urlGlob` — same glob as `browser_assert_network` (`*`, `**`, `{a,b}`), e.g. `**/*.{ts,m4s}` for HLS/DASH segments.
- `mode` — `abort` (network error) or `status` (HTTP error, default `503`).
- Scope, exactly one — `times: N` (the next *N* matches, default `1`) or `durationMs` (every match for that window). Optional `resourceTypes` (`xhr`, `fetch`, `media`, …).

It applies only to requests made after it runs, across every tab, and is removed when its budget or window is used up or the scenario ends. Prove it fired with `browser_assert_network` + `injected: true` (plain network assertions ignore injected requests). Network assertions **wait** for a match (default 10 s, `timeoutMs` to change it), so the proof holds on replay even when the request comes a moment after the previous step. Requests are logged when sent, so a beacon or a request with no response can be asserted (leave `status` out: a status only matches a request that got a response), and `requestIncludes` checks the request body (e.g. an analytics event name). For batched or timer-flushed traffic, set `timeoutMs` to the flush interval plus a margin. `result.json` → `networkFaults` reports how many requests each fault failed; a fault that matched **nothing fails the run** (never a silent pass). If the app registers a **service worker**, add `serviceWorkers: block` to the scenario: a worker answering from its cache bypasses any fault. It is opt-in, so other scenarios keep the default.

## Going offline

For "the connection drops" scenarios (a *check your connection* notice, a paused upload, recovery when it comes back), the agent calls **`browser_set_offline`** with `offline: true`, asserts the offline state, then `offline: false` and asserts the recovery. It records a `setOffline` step (`{ "kind": "setOffline", "offline": true }`) that replays deterministically: the whole browser context goes offline, `navigator.onLine` flips and the page receives the `offline`/`online` events. Use `failNetwork` instead when only some requests should fail.

## Browser language (locale)

`scout.config.json` `locale` sets the browser language for every scenario (default `pt-BR`). When a flow depends on the visitor's language — a "this site is available in Spanish" suggestion, a redirect to a localized path — a scenario can declare its own:

```markdown
---
feature: Language suggestion
locale: en-US                 # file default: an English browser
---

## English browser sees no suggestion
Open the home page. No language suggestion appears.

## Spanish browser is offered the Spanish site
locale: es-ES
languages: es-ES, es

Open the home page. A suggestion in Spanish appears and links to /es.
```

- **`locale`** — one language tag (`en`, `en-US`, `pt-BR`, `es-419`). It sets `navigator.language`, the default `Intl` locale and the `Accept-Language` header.
- **`languages`** (optional) — the preference list, most preferred first, as a YAML list in the frontmatter or a comma-separated override line. It sets `navigator.languages` and a q-weighted `Accept-Language` (`es-ES,es;q=0.9`) on every request, navigations included, in every tab. Without `locale` the first entry is the locale; with both, the list must start with the locale.
- **Precedence:** a per-scenario line replaces the file frontmatter, which replaces `config.locale`. Both are launch parameters (never recorded steps), so the AI run and replay use the same language.
- **Fail-fast:** a malformed tag, an empty list, or a list that doesn't start with the locale is a hard error at parse.
- **Caveat:** with `languages`, the default `Intl` locale can resolve to the base language (`es` rather than `es-ES`). Date and number formats rarely differ; when they matter, set `locale` alone.

## Media features (reduced motion, color scheme, display mode)

Some UI depends on **CSS media features** the user's device reports: a logo that stops animating under *reduce motion*, a dark theme, a splash screen that only runs when the app is installed as a PWA (`display-mode: standalone`). Declare `media:` and scout emulates them at browser launch, for both the AI run and replay. Like `device:`, it's a context-creation parameter, never a recorded step.

| Field | Values | Emulates |
|---|---|---|
| `reducedMotion` | `reduce`, `no-preference` | `prefers-reduced-motion` |
| `colorScheme` | `light`, `dark`, `no-preference` | `prefers-color-scheme` |
| `forcedColors` | `active`, `none` | `forced-colors` |
| `displayMode` | `browser`, `standalone`, `minimal-ui`, `fullscreen` | `display-mode` (see the caveat below) |

Two forms. In the **frontmatter** (file default) or a **profile** (shared base in `scout.config.json`), `media:` is an object; the per-`##` override is one line of `field=value` pairs:

```markdown
---
feature: Installed app
media:
  displayMode: standalone        # file default: running as an installed PWA
---

## Splash plays when the installed app opens
Open the home page. The splash overlay appears, fades out and leaves the page.

## Static logo under reduced motion
media: reducedMotion=reduce, displayMode=browser

Open the home page. The logo is shown without its flame animation.
```

- **Merge:** a profile's media is the base; the file frontmatter and then the per-scenario override win, **per field** (the second scenario above runs with `displayMode=browser` and `reducedMotion=reduce`).
- **`reducedMotion`, `colorScheme`, `forcedColors`** use the browser's native emulation: CSS `@media` rules and `matchMedia()` both see them, in every tab.
- **`displayMode` caveat:** Chromium can't emulate `display-mode`, so scout shims `window.matchMedia()` before any page script (compound queries and change listeners work; `.media` reports your original query) and, for `standalone`, sets `navigator.standalone = true`. **Script checks see it; CSS `@media (display-mode: …)` rules do not.** If the app styles standalone mode in CSS only, assert what its script does instead.
- **Fail-fast:** an unknown field or value is a hard error at parse.

## Touch gestures (tap and swipe)

On a touch viewport (`mobile`, `tablet`, or a `device:` with touch) some UI only listens to **touch**: a vertical video feed driven by `touchstart`/`touchmove`, a tap-to-play layer that ignores `pointerType: "mouse"`, a swipe-to-dismiss sheet. Mouse drag and wheel never reach those handlers. Describe the gesture in the prose; the agent uses **`browser_tap`** and **`browser_swipe`**, which send real touch input:

```markdown
## Swiping up opens the next episode
viewports: [mobile]

Open episode 1 of the example series. Swipe up on the player. The URL
changes to episode 2 right after the swipe.

## Tapping the player pauses without changing episode
viewports: [mobile]

Open episode 1 and let it play. Tap an empty area of the player: the
video pauses and the URL still shows episode 1.
```

What gets recorded:

- **`tap`** — a real touch (`touchstart` → `touchend`, `pointerType: "touch"`, then the click the browser synthesizes). It finds its element through the same selector ladder as a click (`{ "kind": "tap", "target": { "testId": "player-tap-layer", … } }`) or taps viewport coordinates (`{ "kind": "tap", "x": 195, "y": 300 }`), which hits whatever is on top at that point, like a finger.
- **`swipe`** — `touchstart`, several `touchmove` events spread over the gesture (default 10 moves in 300 ms), then `touchend`, sent through Chromium's `Input.dispatchTouchEvent`, so handlers that track the touch delta or velocity see a real gesture. The agent can ask for a direction ("up" = the finger moves up, the next item in a vertical feed); the recording always stores absolute coordinates: `{ "kind": "swipe", "fromX": 195, "fromY": 633, "toX": 195, "toY": 211 }` (optional `durationMs`, `steps`).

Rules:

- **Touch context required.** Both steps fail with a clear error on a context without touch (`desktop`). Use `viewports: [mobile]` or a touch `device:`.
- **Assert right after the gesture.** When a swipe should navigate, the agent asserts the URL immediately after it, so a change caused by something else (an episode auto-advancing, a timer) is never credited to the swipe.
- **No zero-distance drags.** The agent can't "tap" with a drag whose start and end are the same point (a gesture layer may read it as a swipe); it uses `browser_tap` instead. A recorded `swipe` with no distance is rejected.
- **No "force" tap.** Scout deliberately has no option that taps or clicks while skipping Playwright's actionability checks. A forced tap would go through an overlay that blocks a real user, which is a false pass. To reach an element under a transparent gesture layer, tap the layer itself (by `data-testid`) or tap coordinates — both behave like a real finger.

## Keyboard focus

Keyboard and accessibility flows depend on **where the focus is**: a dialog moves focus to its first field, Enter in a field submits the form and focus lands on the result, closing a sheet returns focus to the button that opened it. Describe it; the agent presses keys with **`browser_press`** (optionally ON an element) and records **`browser_assert_focused`**:

```markdown
## Enter submits the sign-up form
Open the sign-up page, type an email and press Enter in the email field.
The confirmation message appears and has keyboard focus.

## Arrow keys move the seek slider
Open episode 1, focus the seek slider and press ArrowRight once. The slider
keeps focus and moves one 5-second step.
```

What gets recorded:

- **`assertFocused`** — `{ "kind": "assertFocused", "target": { "testId": "signup-confirmation", … }, "timeout": 3000 }`. Same semantics as Playwright's `toBeFocused`: the element must be `document.activeElement` (followed through open shadow roots), polled until it holds or the timeout ends (default 10 000 ms). The target comes from the selector ladder, so replay tries the recorded fallbacks when the primary selector no longer resolves. A failure names the element that has focus instead.
- **`press` on an element** — `{ "kind": "press", "key": "Enter", "target": { … } }` focuses that element and presses the key there (a `press` without `target` still goes to whatever has focus).

Focus inside an `<iframe>` is not followed.

## Going back (browser history)

"Go back" in a scenario means the **browser's Back button**, not navigating to the previous URL. That difference matters for client-side routers: Back fires `popstate` and the router may serve its cache, restore scroll or a sheet, or resume where the user was — a hard navigation to the same URL skips all of that. Headless browsers don't navigate on Alt+Left or Backspace, so the agent has a dedicated tool, **`browser_go_back`** (`forward: true` for Forward):

```markdown
## Back from the cast list resumes the same episode
Open episode 3 of the example series, open the cast list, then go back.
The URL shows episode 3 again and playback resumes where it was.
```

This records `{ "kind": "goBack" }` (or `{ "kind": "goForward" }`) on the active tab, replayed with the browser's own history traversal. Rules:

- **Fails loudly when there is nothing to go back to** — the first page of a tab (its initial blank page doesn't count) or the end of the history for forward. A step that silently stayed put would let the next assertion check the wrong page.
- **In-app back arrows are different.** When the scenario names an in-app arrow ("tap the back arrow in the header"), the agent clicks it; "go back" alone means the browser's Back.

## Clicking role-less elements (by `data-testid`)

`browser_click` only takes a numbered `[ref]` from the accessibility snapshot, so an element with **no ARIA role or name** — a gesture/tap layer, an overlay `<div data-testid="…">`, a purely visual control — never gets a `[ref]` and can't be clicked that way. When you hit one, use **`browser_click_selector`**: it clicks by `data-testid` (**preferred** — stabler than a CSS path) or, if there is none, a `css` selector. It records as a plain deterministic `click` step, so replay needs no LLM. Reach for it only for elements the snapshot can't reference; a normal button still goes through `browser_click`.

## How selectors are recorded (the preference ladder)

You never write selectors — Scout derives them at record time. For every interaction step (click, fill, select) it resolves the target element and walks a **preference ladder**, recording the most stable strategy that *uniquely* matches the live element:

1. **`data-testid`** (or the configured testid attribute) — on the element or a close stable ancestor. The sturdiest handle; survives DOM refactors.
2. **`id`** — but only a hand-authored-looking one. Framework-generated ids are rejected (any run of 3+ digits, or a `radix-` / `react-` / `headlessui-` / `mui-` / React `useId` `:r…` prefix), because they change between renders.
3. **role + accessible name** — the accessible name is **computed from the live DOM** at record time (the real ARIA name), never guessed from the visible label. This matters: a button reading "Buy" with `aria-label="Purchase now"` is recorded with name **"Purchase now"** — the computed name — so the selector actually resolves on replay. (Guessing "Buy" from the visible label is exactly the mistake this prevents.)
4. **visible text** — a stable, unique text anchor.
5. **positional CSS path** — the last resort (`main > section:nth-of-type(3) > a:nth-of-type(2)`), used only when nothing above uniquely matched.

The chosen strategy becomes the step's primary selector; the other strategies that *also* uniquely matched are kept as ordered **fallbacks** (below).

**The testid attribute is configurable.** It defaults to `data-testid`; set `"testIdAttribute": "data-test"` (or `data-qa`, …) in `scout.config.json` if the app uses a different convention — the ladder reads it and `getByTestId` resolves it on replay.

### Fragile selectors — a warning at record time, not a failure

When the ladder **bottoms out at a positional CSS path**, the step is marked **fragile**: it replays today but breaks the moment the DOM shifts. Scout makes this visible immediately — `scout go` prints a warning and the run report lists the fragile steps:

> `step 4 (click main > a:nth-of-type(2)) recorded with a positional selector — add a data-testid or a unique role/name to make replay robust.`

This is deliberate: fragility surfaces **at record time**, not days later as a red CI replay. The fix lives in the **app**, not the spec — add a `data-testid` (or a unique, accessible role/name) to the element, then re-record with `scout go --ai -s <slug>`. Don't treat the warning as noise: a suite full of positional selectors is a suite about to rot.

### Fallback selectors — deterministic retry, no LLM

Each interaction step also stores the other ladder strategies that uniquely matched, as an ordered **fallback list**. On deterministic replay, if the primary selector no longer resolves, Scout tries the fallbacks in order **before failing** — a deterministic retry with **no AI involved**, so `--no-heal` semantics are fully preserved (this is *not* healing). When a fallback rescues a step, `scout go` and the report log which one (`step 3: testid "go" → fallback css #real`) — a nudge to re-record and refresh the primary. Scripts recorded before this feature (no fallbacks) keep replaying unchanged — the format is backward compatible.

## Asserting visual/structural state (opacity, class, attribute)

`browser_assert` covers text and URL, but it **can't confirm an element is hidden by `opacity:0`** — Playwright counts an opacity-hidden node (still in the DOM, still laid out) as *visible*, so a `notVisibleText`-style check would false-pass. For show/hide toggles and other purely visual state, use **`browser_assert_state`**: locate the element by `data-testid` (preferred) or `css`, then assert one or more of a class token (`hasClass` / `notHasClass`, e.g. `opacity-0` vs `opacity-100`), an `attribute` (present, or equal to a value like `aria-expanded=true`), or a `computedStyle` (e.g. `opacity` = `0`). It polls until every check holds or the timeout, then records a deterministic `assertState` step. This is what lets a scenario verify a reveal/hide control that stays mounted — describe the toggle in plain prose ("the drawer becomes hidden") and the agent records the class/style check.

## Base URL and secrets

There is a **default base URL** set at `scout init` (in `scout.config.json`). It can be **overridden per run** without editing the file:

- `scout go --base-url https://staging.example.com`
- `SCOUT_BASE_URL=https://staging.example.com scout go`
- Precedence: `--base-url` flag > `SCOUT_BASE_URL` env > `baseUrl` in `scout.config.json`.

Recorded scripts store navigation **relative to the base URL in effect at record time**, so a script recorded against `:3000` replays unchanged against staging.

For credentials and tokens, never put a literal secret in a scenario. Use a **`$ENV:VAR` placeholder** — Scout resolves it from the environment at run time, in both **form fills** and **`browser_navigate` URLs** (e.g. `/renew?token=$ENV:RENEW_TOKEN`). The real value never enters the committed script and never passes through the LLM. Declare the allowed env vars per auth profile in `scout.config.json` (`profiles.<name>.env`).

## Verdicts (what `scout go` reports)

| Verdict | Meaning |
|---|---|
| `verified` ✅ | All expected behavior confirmed by assertions. |
| `failed` ❌ | Broken behavior — the `reason` says exactly what. |
| `partial` ⚠️ | Only part of the expected behavior was confirmed. |
| `blocked` 🚫 | Couldn't reach the flow at all (app down, login broken). |

**Healed:** when a cached script breaks but the AI re-verifies and re-records it, the run is flagged `healed`. The recorded-script diff is the heal diff — review it; a legitimate UI change is fine to commit, an unexpected one is a real regression.

**Runner failure ≠ UI verdict:** an AI run can die without producing a verdict (turn budget exhausted, SDK error). Scout flags that as `runnerFailure` / 💥 — it is an infrastructure failure, **not** a judgment about the app. Rerun it; don't debug the app over it.

## Secondary: helping triage a failed replay

When a replay comes back `failed`/`partial`/`blocked` or `healed`, you can help — but the **human stays in the loop on intent**. Triage flow:

1. Read the `reason` and open the run artifacts under `.scout/runs/<timestamp>-<slug>/` — `report.md` (verdict + recorded script), `trace.zip` (`npx playwright show-trace`), screenshots, and `transcript.md` for AI runs.
2. Decide *with the human* whether this is a **real regression** (the app broke → fix the app) or a **legitimate UI change** (the spec/script is stale → re-verify with `scout go --ai -s <slug>` to re-record, then review the diff).
3. Never silently re-record to make a red suite green. A green verdict must reflect reality.

## Defer to the live CLI for commands and flags

Commands and flags evolve — read them live instead of trusting a copy:

- `scout --help` — all commands.
- `scout <command> --help` — flags for one command (e.g. `scout go --help`).

The core commands you will use: `scout go` (verify/replay), `scout list` (scenarios + status), `scout report` (suite summary, `--check` for a CI gate). `scout init` is the setup/upgrade entry point and also refreshes these onboarding files.
