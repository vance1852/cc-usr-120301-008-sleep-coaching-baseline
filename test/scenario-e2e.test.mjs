import test from "node:test";
import assert from "node:assert/strict";
import { runScenario, replayLegacyFixture, PROJECT_ROOT } from "../src/scenario/run-scenario.mjs";
import path from "node:path";

const result = await runScenario({ quiet: true, artifactsDir: null });
const { svc, reports, trace, legacy } = result;

test("完整双用户场景执行成功，轨迹包含纪律拦截与关键办理", () => {
  const rejected = trace.find((t) => t.stepId === "lin-a-confirm-too-early");
  assert.ok(rejected, "应包含提前确认被拦截步骤");
  assert.equal(rejected.ok, false);
  assert.equal(rejected.rejected, "BASELINE_NOT_READY");

  const actions = trace.filter((t) => t.kind === "action");
  const ok = (id) => actions.find((t) => t.stepId === id)?.ok === true;
  assert.ok(ok("lin-a-confirm-bl1"));
  assert.ok(ok("lin-a-confirm-p1"));
  assert.ok(ok("lin-a-amend-confirm"));
  assert.ok(ok("lin-a-exception"));
  assert.ok(ok("chen-a-confirm-bl"));
  assert.ok(ok("chen-a-confirm-p1"));
  assert.ok(ok("chen-a-pause"));
  assert.ok(ok("chen2-a-resume"));
  assert.ok(ok("lin2-a-confirm-bl2"));
});

test("两个用户的夜晚数量与隔离正确", () => {
  assert.equal(svc.store.nightsOfUser("u-lin").length, 53);
  assert.equal(svc.store.nightsOfUser("u-chen").length, 58);
  assert.equal(svc.store.nights.size, 111);
  const linGroups = svc.baselines.groupsFor("u-lin");
  for (const key of linGroups.keys()) assert.ok(key.startsWith("u-lin::"));
  const chenGroups = svc.baselines.groupsFor("u-chen");
  assert.equal(chenGroups.size, 1);
  assert.ok(chenGroups.has("u-chen::cal-chen-watch-sa190"));
});

test("林晚基线：旧手环 27 夜快照确认、新 v3.2 8 夜确认、两个过渡口径冻结", () => {
  const bl1 = svc.baselines.forCaliber("u-lin", "cal-lin-band-sa230");
  assert.equal(bl1.status, "confirmed");
  assert.equal(bl1.snapshot.nightIds.length, 27);
  assert.equal(bl1.snapshot.stats.bedtimeMedian, "23:42");
  assert.equal(bl1.acknowledgedBy, "u-lin");

  const bl320 = svc.baselines.forCaliber("u-lin", "cal-lin-ring-sa320");
  assert.equal(bl320.status, "confirmed");
  assert.equal(bl320.snapshot.nightIds.length, 8);
  assert.equal(bl320.confirmedBy, "coach-zhou");

  const bl310 = svc.baselines.forCaliber("u-lin", "cal-lin-ring-sa310");
  assert.equal(bl310.status, "frozen");
  assert.match(bl310.frozenReason, /口径已升级/);
  const blBorrow = svc.baselines.forCaliber("u-lin", "cal-borrow-ring-sa180");
  assert.equal(blBorrow.status, "frozen");
  assert.match(blBorrow.frozenReason, /绑定已结束/);
});

test("陈默基线 37 夜确认；轮班/生病 10 个阶段夜保留但不进基线", () => {
  const bl = svc.baselines.forCaliber("u-chen", "cal-chen-watch-sa190");
  assert.equal(bl.status, "confirmed");
  assert.equal(bl.snapshot.nightIds.length, 37);
  const annotated = svc.baselines.annotatedNights("u-chen");
  const phaseNights = annotated.filter((n) => n.phaseIds.length > 0);
  // 轮班覆盖 11/26–12/05 的 10 个白天睡眠夜（11/28–30 同时挂生病标签，仍按夜计）
  assert.equal(phaseNights.length, 10);
  assert.ok(annotated.every((n) => n.phaseIds.length === 0 || !bl.snapshot.nightIds.includes(n.nightId)));
  assert.equal(svc.store.phases.size, 3);
});

test("林晚干预：v1 被改约替代但依据保留；v2 目标 22:50；例外独立", () => {
  const v1 = svc.plans.get("pf-lin-routine-v1");
  const v2 = svc.plans.get("pf-lin-routine-v2");
  assert.equal(v1.status, "amended");
  assert.equal(v1.effectiveEndDate, "2026-12-01");
  assert.equal(v1.basis.nightIds.length, 27);
  assert.equal(v1.basis.baselineId, "bl:u-lin:cal-lin-band-sa230");
  assert.equal(v2.status, "active");
  assert.equal(v2.version, 2);
  assert.equal(v2.amendsPlanId, "pf-lin-routine-v1");
  assert.equal(v2.target.bedtimeLocal, "22:50");
  assert.equal(svc.store.planFamilies.get("pf-lin-routine").currentPlanId, "pf-lin-routine-v2");
  assert.equal(svc.store.exceptions.size, 1);
  const ex = [...svc.store.exceptions.values()][0];
  assert.equal(ex.bedDate, "2026-11-20");
  assert.equal(ex.kind, "one_off_late_bed");
  const req = svc.store.amendmentRequests.get("amr-lin-commute-20261201");
  assert.equal(req.status, "confirmed");
});

test("陈默计划经历 积极继续 → 阶段暂停 → 结束恢复", () => {
  const p = svc.plans.get("pf-chen-shiftcare-v1");
  assert.equal(p.status, "active");
  assert.ok(p.pause && /夜班|轮班/.test(p.pause.reason));
  assert.ok(p.resume && p.resume.at);
  const mid = reports.chenMid.brief.families[0].versions[0].evaluation;
  assert.equal(mid.verdict, "positive_signal");
  assert.equal(mid.counts.effectSample, 8);
  const act1 = reports.chenAct1.brief.families[0].versions[0].evaluation;
  assert.equal(act1.counts.phaseExcluded, 8);
});

test("复盘快照包含可比较性、基线覆盖与下一步队列", () => {
  const lin1 = reports.linAct1.brief;
  assert.equal(lin1.caliberGroups.length, 4);
  const band = lin1.caliberGroups.find((g) => g.caliberId === "cal-lin-band-sa230");
  assert.equal(band.eligibleNights, 30); // 27 快照夜 + 确认后 11/11、11/18、11/19 三个正常夜
  const sa320 = lin1.caliberGroups.find((g) => g.caliberId === "cal-lin-ring-sa320");
  assert.equal(sa320.eligibleNights, 5);
  const collect = lin1.decisions.find((d) => d.kind === "collect_baseline_nights" && d.title.includes("sa320"));
  assert.ok(collect);
  assert.equal(collect.detail.match(/还需 (\d+)/)[1], "2");

  const lin2 = reports.linAct2.brief;
  const v2 = lin2.families[0].versions.find((v) => v.planId === "pf-lin-routine-v2");
  const cmp = v2.baselineComparisons.find((c) => c.caliberId === "cal-lin-ring-sa320");
  assert.ok(cmp);
  assert.equal(cmp.effectSample, 4);
  assert.equal(cmp.effectAdherent, 4);
  assert.equal(cmp.deltaVsBaselineMin, -20);
  const newCalDecision = lin2.decisions.find((d) => d.id.includes("newcal"));
  assert.ok(newCalDecision);
  assert.ok(newCalDecision.trigger.includes("4/5"));
  assert.match(newCalDecision.detail, /还需 1 个/);
});

test("消息模拟：重试去重、补传、双路由合并、旧契约冲突隔离都有留痕", () => {
  assert.equal(svc.inbox.stats.duplicate, 2); // 林晚 10/26 + 陈默 10/26
  assert.equal(svc.store.messageConflicts.length, 0); // 富场景流无冲突
  const backfill = svc.store.nights.get("n:u-lin:2026-11-03");
  assert.ok(backfill.backfilled);
  assert.equal(backfill.routes.length, 2); // dual
  assert.ok(backfill.messageIds.length >= 2);
  const legacyPath = path.join(PROJECT_ROOT, "fixtures", "scenario.json");
  const replay = replayLegacyFixture(legacyPath);
  assert.equal(replay.inboxStats.accepted, 7);
  assert.equal(replay.inboxStats.duplicate, 1);
  assert.equal(replay.inboxStats.conflict, 1);
  assert.equal(replay.conflicts[0].messageId, "msg-003");
  assert.ok(replay.markdown.includes("冲突隔离"));
});
