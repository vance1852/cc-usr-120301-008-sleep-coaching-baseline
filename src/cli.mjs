#!/usr/bin/env node
// 命令行入口：
//   node src/cli.mjs demo                 运行完整双用户合成场景并输出报告
//   node src/cli.mjs replay <scenario.json> 回放契约资料信封（去重/冲突）
//   node src/cli.mjs serve [--port 8787] [--seed]  启动本地 HTTP 服务
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runScenario, replayLegacyFixture, PROJECT_ROOT } from "./scenario/run-scenario.mjs";
import { createServer } from "./api/server.mjs";
import { SleepService } from "./domain/sleep-service.mjs";
import { MASTER_DATA } from "./scenario/scenario-script.mjs";

const argv = process.argv.slice(2);
const command = argv[0] ?? "demo";

function argValue(name, fallback) {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}

function ts() {
  return new Date().toISOString();
}

async function cmdDemo() {
  const artifactsDir = path.join(PROJECT_ROOT, "data");
  console.log("=".repeat(78));
  console.log("睡眠管理服务 · 本地合成场景：林晚（手环→借用戒指→新戒指+口径升级+东京出差）");
  console.log("                       陈默（WatchFit + 轮班/生病 + 计划暂停与恢复）");
  console.log("=".repeat(78));
  console.log(`开始执行：${ts()}　产物目录：${artifactsDir}`);

  const { reports, legacy, trace } = await runScenario({
    artifactsDir,
    logger: (line) => console.log(line),
  });

  console.log("\n" + "█".repeat(78));
  console.log("第一幕报告 A：林晚（截至 2026-12-03 23:40）");
  console.log("█".repeat(78));
  console.log(reports.linAct1.markdown);

  console.log("\n" + "█".repeat(78));
  console.log("第一幕报告 B：陈默（截至 2026-12-03 23:40）");
  console.log("█".repeat(78));
  console.log(reports.chenAct1.markdown);

  console.log("\n" + "█".repeat(78));
  console.log("第二幕报告 A：林晚（推进至 2026-12-07：新基线确认 + 改约 v2 早期信号）");
  console.log("█".repeat(78));
  console.log(reports.linAct2.markdown);

  console.log("\n" + "█".repeat(78));
  console.log("第二幕报告 B：陈默（轮班结束，计划恢复）");
  console.log("█".repeat(78));
  console.log(reports.chenAct2.markdown);

  console.log("\n" + "█".repeat(78));
  console.log("附：预置消息契约 fixtures/scenario.json 回放");
  console.log("█".repeat(78));
  console.log(legacy.markdown);

  console.log("\n" + "=".repeat(78));
  console.log(`完成。执行轨迹 ${trace.length} 步；完整报告：${path.join(artifactsDir, "demo-report.md")}`);
  console.log(`状态快照：${path.join(artifactsDir, "state-snapshot.json")}`);
  console.log(`消息留痕：${path.join(artifactsDir, "messages", "inbound-device-phone.jsonl")} / outbound-service.jsonl / legacy-contract-replay.jsonl`);
  console.log("=".repeat(78));
}

function cmdReplay() {
  const fixture = argv[1] && !argv[1].startsWith("--") ? argv[1] : path.join(PROJECT_ROOT, "fixtures", "scenario.json");
  const { markdown, inboxStats, conflicts } = replayLegacyFixture(path.resolve(fixture), { artifactsDir: path.join(PROJECT_ROOT, "data") });
  console.log(markdown);
  console.log(`\n统计：accepted=${inboxStats.accepted} duplicate=${inboxStats.duplicate} conflict=${inboxStats.conflict} invalid=${inboxStats.invalid}`);
  if (conflicts.length) console.log(`冲突明细：${conflicts.map((c) => `${c.messageId}@${c.envelopeId} vs ${c.existingEnvelopeId}`).join("；")}`);
}

async function cmdServe() {
  const port = Number(argValue("--port", "8787"));
  const seed = argv.includes("--seed");
  let svc;
  if (seed) {
    const result = await runScenario({ quiet: true, includeLegacy: false });
    svc = result.svc;
    console.log(`已载入合成场景（林晚/陈默完整时间线）：nights=${svc.store.nights.size} baselines=${svc.store.baselines.size} plans=${svc.store.plans.size}`);
  } else {
    svc = new SleepService();
    svc.seedMasterData(MASTER_DATA);
  }
  const server = createServer(svc);
  svc.port = port;
  server.listen(port, "127.0.0.1", () => {
    console.log(`睡眠服务 HTTP API 已启动：http://127.0.0.1:${port}`);
    console.log("试试：curl http://127.0.0.1:%s/api/users/u-lin/brief", port);
    console.log("      curl http://127.0.0.1:%s/api/users/u-chen/report", port);
  });
}

function main() {
  switch (command) {
    case "demo":
      cmdDemo().catch((err) => {
        console.error("演示执行失败：", err);
        process.exit(1);
      });
      break;
    case "replay":
      try { cmdReplay(); } catch (err) { console.error("回放失败：", err); process.exit(1); }
      break;
    case "serve":
      cmdServe().catch((err) => { console.error("服务启动失败：", err); process.exit(1); });
      break;
    case "--help":
    case "-h":
    case "help":
      console.log("用法：node src/cli.mjs <demo|replay [fixture.json]|serve [--port 8787] [--seed]>");
      break;
    default:
      console.error(`未知命令：${command}（支持 demo / replay / serve）`);
      process.exit(2);
  }
}

main();
