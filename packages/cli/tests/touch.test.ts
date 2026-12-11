import assert from "node:assert/strict";
import { test } from "node:test";
import { swipeCoordinates } from "../src/runner/agent-tools.js";
import { describeStep } from "../src/runner/script-runner.js";
import { parseSteps } from "../src/runner/step-schema.js";

test("parseSteps accepts tap by target or by point, and a swipe with distance", () => {
  const steps = parseSteps([
    { kind: "tap", target: { testId: "layer", description: "layer" } },
    { kind: "tap", x: 10, y: 20 },
    { kind: "swipe", fromX: 1, fromY: 500, toX: 1, toY: 100, durationMs: 250, steps: 5 },
  ]);
  assert.equal(steps.length, 3);
  assert.equal(describeStep(steps[1]), "tap at (10, 20)");
  assert.equal(describeStep(steps[2]), "swipe from (1, 500) to (1, 100) over 250ms");
});

test("parseSteps rejects ambiguous or empty taps and zero-distance swipes", () => {
  assert.throws(() => parseSteps([{ kind: "tap" }]), /exactly one of "target" or "x"\/"y"/);
  assert.throws(
    () => parseSteps([{ kind: "tap", x: 1, y: 2, target: { css: "a", description: "a" } }]),
    /exactly one/
  );
  assert.throws(() => parseSteps([{ kind: "tap", x: 1 }]), /"x" and "y" must both be numbers/);
  assert.throws(
    () => parseSteps([{ kind: "swipe", fromX: 5, fromY: 5, toX: 5, toY: 5 }]),
    /same point; use a tap step/
  );
  assert.throws(() => parseSteps([{ kind: "swipe", fromX: 5, fromY: 5, toX: 5 }]), /"toY" must be a number/);
  assert.throws(
    () => parseSteps([{ kind: "swipe", fromX: 5, fromY: 5, toX: 5, toY: 50, steps: 1 }]),
    /"steps" must be an integer >= 2/
  );
});

test("swipeCoordinates maps a finger direction to absolute, clamped coordinates", () => {
  const vp = { width: 390, height: 844 };
  assert.deepEqual(swipeCoordinates("up", vp), { fromX: 195, fromY: 633, toX: 195, toY: 211 });
  assert.deepEqual(swipeCoordinates("left", vp, { distance: 200, y: 300 }), {
    fromX: 295,
    fromY: 300,
    toX: 95,
    toY: 300,
  });
  // Clamped inside the viewport, never off-screen.
  const far = swipeCoordinates("down", vp, { distance: 5000 });
  assert.ok(far.fromY >= 2 && far.toY <= vp.height - 2);
});
