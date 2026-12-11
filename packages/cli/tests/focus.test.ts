import assert from "node:assert/strict";
import { test } from "node:test";
import { describeStep } from "../src/runner/script-runner.js";
import { parseSteps } from "../src/runner/step-schema.js";

test("assertFocused and press-on-target parse and describe", () => {
  const [press, focus] = parseSteps([
    { kind: "press", key: "Enter", target: { testId: "email", description: "email field" } },
    { kind: "assertFocused", target: { testId: "result", description: "result" }, timeout: 500 },
  ]);
  assert.equal(describeStep(press), "press Enter on email field");
  assert.equal(describeStep(focus), "assert focus on result (timeout 500ms)");
});

test("assertFocused needs a target and a valid timeout", () => {
  assert.throws(() => parseSteps([{ kind: "assertFocused" }]), /"target" is required/);
  assert.throws(
    () => parseSteps([{ kind: "assertFocused", target: { css: "a", description: "a" }, timeout: -1 }]),
    /"timeout" must be a non-negative integer/
  );
});
