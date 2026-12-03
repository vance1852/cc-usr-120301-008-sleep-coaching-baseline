import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "../src/api/server.mjs";
import { runScenario } from "../src/scenario/run-scenario.mjs";

const { svc } = await runScenario({ quiet: true, artifactsDir: null, includeLegacy: false });
const server = createServer(svc);

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}`;

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

test("HTTP 健康检查与状态", async () => {
  const h = await fetch(`${base}/api/health`).then((r) => r.json());
  assert.equal(h.ok, true);
  const state = await fetch(`${base}/api/state`).then((r) => r.json());
  assert.ok(state.nights >= 100);
  assert.ok(state.baselines >= 4);
  assert.ok(state.plans >= 3);
});

test("用户 Brief 与 Markdown 报告按用户隔离", async () => {
  const brief = await fetch(`${base}/api/users/u-lin/brief?at=2026-12-07T02:00:00Z`).then((r) => r.json());
  assert.equal(brief.user.actorId, "u-lin");
  assert.equal(brief.caliberGroups.length, 4);
  assert.ok(brief.decisions.some((d) => d.kind === "baseline_active"));

  const chen = await fetch(`${base}/api/users/u-chen/brief?at=2026-12-07T02:00:00Z`).then((r) => r.json());
  assert.equal(chen.caliberGroups.length, 1);
  assert.equal(chen.caliberGroups[0].caliberId, "cal-chen-watch-sa190");

  const md = await fetch(`${base}/api/users/u-lin/report`).then((r) => r.text());
  assert.ok(md.includes("林晚"));
  assert.ok(md.includes("可比较"));
  assert.ok(!md.includes("陈默"));
});

test("HTTP 办理：复盘生成；非法确认返回 400 领域错误", async () => {
  const rv = await fetch(`${base}/api/reviews`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ userId: "u-chen", at: "2026-12-07T02:00:00Z", title: "API 复盘" }),
  }).then((r) => r.json());
  assert.ok(rv.reviewId);
  assert.equal(rv.brief.user.actorId, "u-chen");

  const bad = await fetch(`${base}/api/plans/no-such-plan/confirm`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ actorId: "u-lin" }),
  });
  assert.equal(bad.status, 400);
  const body = await bad.json();
  assert.equal(body.error.code, "PLAN_NOT_FOUND");

  const notFound = await fetch(`${base}/api/nope`);
  assert.equal(notFound.status, 404);
});

test("HTTP 消息入口接收信封并去重", async () => {
  const envelope = {
    envelopeId: "http-env-1", messageId: "http-msg-1", deviceId: "phone-lin",
    reportedBy: "u-lin", operation: "timezone_changed",
    observedAt: "2026-12-07T03:00:00.000Z", receivedAt: "2026-12-07T03:00:01.000Z",
    payload: { tzId: "Asia/Shanghai", previousTzId: "Asia/Tokyo" },
  };
  const r1 = await fetch(`${base}/api/messages`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(envelope),
  }).then((r) => r.json());
  assert.equal(r1.results[0].status, "accepted");
  const r2 = await fetch(`${base}/api/messages`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(envelope),
  }).then((r) => r.json());
  assert.equal(r2.results[0].status, "duplicate");
  const ledger = await fetch(`${base}/api/messages/ledger`).then((r) => r.json());
  assert.ok(ledger.envelopes.some((e) => e.envelopeId === "http-env-1"));
});
