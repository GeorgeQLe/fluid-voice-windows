import assert from "node:assert/strict";
import test from "node:test";
import { createRecordingControls } from "../src/recording-controls.ts";

const finish = { action: "finish", recordingId: "active" };
const cancel = { action: "cancel", recordingId: "active" };

function fixture(overrides = {}) {
  const calls = [];
  const controls = createRecordingControls({
    currentId: () => "active",
    finish: async () => ({ finalText: "Keep this", insertionError: "failed", historyId: null }),
    cancel: async () => { calls.push("cancel"); },
    begin: action => calls.push("start " + action),
    stopped: result => calls.push(result ?? "stopped"),
    refresh: async () => { calls.push("refresh"); },
    failed: error => calls.push(error.message),
    done: () => calls.push("done"),
    ...overrides
  });
  return { calls, controls };
}

test("a finish from the overlay keeps the only transcript and ignores duplicate actions", async () => {
  const { calls, controls } = fixture();
  await Promise.all([controls.request(finish), controls.request(cancel)]);
  await controls.request(finish);
  assert.deepEqual(calls, [
    "start finish", { finalText: "Keep this", insertionError: "failed", historyId: null },
    "refresh", "done"
  ]);
});

test("only the current recording can be cancelled", async () => {
  const { calls, controls } = fixture();
  await controls.request({ ...cancel, recordingId: "older" });
  await controls.request(cancel);
  assert.deepEqual(calls, ["start cancel", "cancel", "stopped", "done"]);
});

test("transcription failures refresh recording state and reach the main view", async () => {
  const { calls, controls } = fixture({
    finish: async () => { throw new Error("transcription failed"); }
  });
  await controls.request(finish);
  assert.deepEqual(calls, ["start finish", "refresh", "transcription failed", "done"]);
  assert.equal(controls.pending(), false);
});
