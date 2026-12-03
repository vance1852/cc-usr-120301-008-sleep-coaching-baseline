import test from "node:test";
import assert from "node:assert/strict";
import { Store } from "../src/store/store.mjs";
import { MessageInbox, validateEnvelope, envelopeFingerprint } from "../src/ingest/inbox.mjs";

function env(over = {}) {
  return {
    envelopeId: "env-1",
    messageId: "msg-1",
    deviceId: "dev-1",
    reportedBy: "u-1",
    operation: "night_summary",
    observedAt: "2026-11-10T23:00:00.000Z",
    receivedAt: "2026-11-10T23:01:00.000Z",
    payload: { schema: "sleep-night/v1", nightId: "n-1", score: 80 },
    ...over,
  };
}

test("信封校验：缺字段/坏时间/坏 payload 被拒", () => {
  assert.deepEqual(validateEnvelope(env({ envelopeId: "" })), ["信封缺少字段：envelopeId"]);
  assert.ok(validateEnvelope(env({ observedAt: "not-a-date" })).length > 0);
  assert.ok(validateEnvelope(env({ payload: [] })).length > 0);
  assert.deepEqual(validateEnvelope(env()), []);
});

test("相同 messageId 相同指纹的重投去重，不产生第二份信封", () => {
  const store = new Store();
  const inbox = new MessageInbox(store);
  const first = inbox.submit(env());
  assert.equal(first.status, "accepted");
  const retry = inbox.submit(env({
    envelopeId: "env-1-retry",
    receivedAt: "2026-11-10T23:03:00.000Z",
  }));
  assert.equal(retry.status, "duplicate");
  assert.equal(store.envelopes.length, 1);
  assert.equal(inbox.stats.duplicate, 1);
  assert.equal(store.events.filter((e) => e.type === "message.duplicate").length, 1);
});

test("相同 messageId 但内容指纹不同 → 冲突隔离，不受理第二份事实", () => {
  const store = new Store();
  const inbox = new MessageInbox(store);
  inbox.submit(env());
  const conflict = inbox.submit(env({
    envelopeId: "env-2",
    operation: "wear_quality",
    payload: { syntheticValue: 26 },
  }));
  assert.equal(conflict.status, "conflict");
  assert.equal(store.messageConflicts.length, 1);
  assert.equal(store.envelopes.length, 1);
  assert.equal(inbox.stats.conflict, 1);
  // 指纹稳定性：仅 envelopeId/receivedAt 不同不影响指纹
  const f1 = envelopeFingerprint(env());
  const f2 = envelopeFingerprint(env({ envelopeId: "other", receivedAt: "2026-11-11T00:00:00Z" }));
  assert.equal(f1, f2);
});

test("无效信封进入 unresolved 且不中断处理", () => {
  const store = new Store();
  const inbox = new MessageInbox(store);
  const r = inbox.submit({ envelopeId: "bad" });
  assert.equal(r.status, "invalid");
  assert.equal(store.unresolved.length, 1);
  assert.equal(inbox.submit(env()).status, "accepted");
});
