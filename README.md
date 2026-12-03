# 睡眠穿戴接入 · 个人基线 · 干预办理（Node.js 本地服务）

一套**零第三方运行依赖**、可离线运行的睡眠管理服务参考实现。它把设备/手机消息模拟、
睡眠观察、个人基线、临时阶段、干预计划与复盘解释做成一条可复现的本地流水线，
并内置两个用户、三类设备口径、东京旅行、轮班、生病、设备借用/更换、固件算法升级、
补传/重试/双路由、一次例外与正式改约的完整合成剧本。

> 所有人员、设备、时间与健康数值均为本地合成，不连接任何真实服务，不含真实健康信息。
> 消息信封沿用 `docs/message-contract.md` 与 `fixtures/scenario.json` 的契约约定
> （`envelopeId` / `messageId` / `observedAt` / `receivedAt` / `deviceEpoch` 等），
> 原有契约校验与测试保持通过。

## 快速开始

```bash
npm test          # node:test 全套（32 个测试，含端到端剧本断言与 HTTP 测试）
npm run check     # 校验 fixtures/scenario.json 契约结构
npm run demo      # 运行完整双用户剧本，打印四份中文报告，并落盘 data/ 产物
npm run replay    # 单独回放 fixtures/scenario.json：去重 + 冲突隔离台账
npm run serve     # 启动 HTTP API（自动载入完整合成场景），默认 127.0.0.1:8787
```

`npm run demo` 产物（`data/` 已在 `.gitignore`，可随时重新生成）：

- `data/demo-report.md` —— 四份复盘报告（林晚 Act1/Act2、陈默 Act1/Act2，含陈默首周中点复盘）+ 旧契约回放台账；
- `data/state-snapshot.json` —— 终态存储快照（实体 + 600+ 条领域事件）；
- `data/messages/inbound-device-phone.jsonl` —— 设备/手机入站消息留痕（352 条受理信封）；
- `data/messages/outbound-service.jsonl` —— 服务办理后发往手机的回执消息（22 条）；
- `data/messages/legacy-contract-replay.jsonl` —— 预置契约资料的回放记录。

## 领域规则（本实现的核心纪律）

1. **比较域 = 用户 × 口径 `caliberId`**。口径由「设备型号 + 固件计算口径 + 算法代际」
   共同决定（如 `cal-lin-band-sa230`、`cal-lin-ring-sa320`）。设备更换、临时借用、
   固件/算法升级都会产生新口径；**新口径夜晚绝不自动延长旧基线**。
2. **睡眠归属夜 `bedDate`**：夜间睡眠按「入睡所在傍晚」归属——凌晨 01:12 入睡仍记到
   前一个自然日；轮班后的白天睡眠（`sessionKind:'daytime'`）按入睡自然日归属。
   时区用 Node 内置 `Intl` 换算（含 DST），每条夜晚保留 `tzId`、偏移、UTC 起止瞬间与当地钟点。
3. **基线样本门槛**：同一口径下 ≥ `MIN_BASELINE_NIGHTS = 7` 个「佩戴合格
   （覆盖率 ≥ 85%、质量档非 low、时长 ≥ 300 分钟、有评分）+ 无旅行/轮班/生病阶段
   + 非用户声明例外」的夜晚，才生成 `candidate`；顾问 `confirm` 后成为**不可变快照**
   （锁定夜晚 ID 与统计），用户再 `acknowledge`。样本不足时确认动作返回
   `BASELINE_NOT_READY`（剧本中有一次被拦截的演示）。
4. **临时阶段不删数据**：旅行/轮班/生病只给夜晚打 `phaseIds`，把它们移出基线与效果样本；
   原始观察完整保留，报告解释其时区/作息含义。带 `tzId` 的旅行阶段只标注「在该时区记录的
   睡眠夜」，避免跨时区 UTC 跨日误伤出发前/返程后的本地夜晚。阶段可重叠（陈默轮班+感冒）。
5. **例外 ≠ 改约**：`exception.mark` 只把某一夜标记为一次性偏离，计划目标不变、单独列示；
   `amendment.request → coach proposeAmendment → member confirm` 才产生计划新版本
   （`v2`），旧版本置 `amended`，其目标周期、**当时引用的基线快照**与全部执行评估永久保留。
6. **效果评估双轴**：
   - *依从性*：质量合格、在本版本生效区间内、无阶段/例外的夜晚，对照钟点目标
     （就寝轴做午夜连续化与环形差值，容差可配；时长门槛）。跨口径夜晚计为
     `cross_caliber_reference`（可看行为依从，不进效果趋势）；
   - *效果趋势*：只统计与计划依据**同口径**的夜晚，≥ `MIN_TREND_NIGHTS = 5` 才给
     `positive / mixed / negative` 判定，否则一律 `insufficient_sample`（仅早期信号）。
     计划换口径后，复盘会额外对照「同口径的新确认基线」给出参照（林晚 v2 对照
     `cal-lin-ring-sa320` 的 4 夜：22:55 中位比新基线 23:15 早 20 分钟，但 4<5 不下结论）。
7. **消息可靠性**：`envelopeId` 标识一次接收封装，`messageId` 标识原始消息。
   相同 `messageId` + 内容指纹（不含接收封装/接收时间）= 重试去重；同 ID 不同指纹 =
   冲突隔离进 `messageConflicts` 并交支持运维；`observedAt` 与 `receivedAt` 分别保留，
   晚到 >30 分钟标记 `backfilled`；设备直报与手机汇总按 `nightId` 合并，手机汇总为权威路由，
   来源全部留痕。

## 剧本怎么读（`src/scenario/scenario-script.mjs`）

**林晚 `u-lin`（主剧本，上海 / 东京）**

| 时间 | 事件 | 系统行为 |
| --- | --- | --- |
| 10/12–11/08 | BandLite-7（fw2.4.1 + 算法 2.3.0，`cal-lin-band-sa230`）28 夜，含 10/19 低佩戴、10/26 重投、11/03 补传、11/01 起双路由 | 27 个合格夜 → 11/10 顾问确认 **BL-林晚-旧手环**（评分中位 81、时长 7h28、就寝 23:42），用户知悉 |
| 11/10 | 顾问提议 P1（23:30±20、≥7h，11/11–12/07），林晚确认 | 计划 active，依据锁定 BL1 的 27 夜快照 |
| 11/12–11/18 | 东京出差，标记 travel（Asia/Tokyo）+ 两次时区变更；6 个东京夜（含 00:47 应酬差夜 61 分） | 全部保留并标 phase_excluded；不考核上海钟点目标 |
| 11/11、11/18、11/19 | 上海家中 3 个同口径正常夜 | P1 同口径效果样本 n=3，全部达标、就寝中位 23:31 → 样本不足，仅积极信号 |
| 11/20 夜 | 生日聚会凌晨 01:12 睡 | 林晚登记**一次例外**；目标不变，偏离单列（+102 分钟） |
| 11/21–11/23 | 旧手环解绑；临时借用同事王磊的 RingGo-Mini 两夜（`cal-borrow-ring-sa180`，临时绑定） | 独立口径组 n=2，不建基线；借用结束后采集档冻结；王磊的原绑定历史保留（身份/数据不串） |
| 11/23 | 自购 RingAir-2 绑定，口径 `sa310`（算法 3.1.0，新评分量表） | 新口径独立计数；11/24 覆盖率 71% 排除 → 合格仅 4 夜 |
| 11/28 | 固件 4.1.0 + 算法 3.2.0 升级，口径重标定为 `sa320` | `sa310` 采集档被对账冻结；`sa320` 重新计数 |
| 12/01 | 新通勤需 06:30 起床，林晚发起**正式改约**（22:50 目标，12/02–12/20） | 请求→顾问拟 v2→用户确认；v1 归档 amended（生效至 12/01），依据保留 |
| 12/02 | v2 第 1 夜：22:58 入睡、7h50、91 分 | 即时正反馈；跨口径行为依从记录 |
| 12/03 深夜（Act1） | 复盘：`sa320` 仅 5/7；顾问尝试提前确认被 `BASELINE_NOT_READY` 拦截 | 报告回答全部五个问题，队列指向「再需 2 个同口径夜」 |
| 12/07（Act2） | 补入 12/03–12/05 三个 `sa320` 夜 → 8 夜候选 | 顾问确认 **BL-林晚-Ring-v3.2**（11/28–12/05，8 夜），用户知悉；v2 对照新基线 4 夜全达标、早 20 分钟，仍判早期信号（4<5） |

**陈默 `u-chen`（第二用户，WatchFit-S2 / `cal-chen-watch-sa190`）**

- 10/08–11/15 共 39 夜（2 夜低佩戴、1 次重投、1 次补传）→ 37 夜基线 11/16 确认；
  P-陈默（23:00±25、≥7h，11/17–12/14）11/16 确认。
- 11/17–11/24 八个正常夜全部达标（就寝中位 23:04，较基线 23:19 早 15 分钟）→
  11/25 中点复盘判 `positive_signal`，**支持继续**。
- 11/24 标记轮班阶段（11/25–12/05，22:00–06:00 夜班，睡眠改白天）；11/28–11/30
  叠加感冒生病阶段；10 个白天睡眠夜（评分 58–75、心率升高）全部保留但排除出考核。
- 11/26 顾问**暂停**计划（夜间目标不适用，基线与依据不变）；12/07 轮班结束、
  12/06 首个正常夜 22:56/7h45/88 分 → 顾问**恢复**计划；评估样本升至 9 夜，积极信号。

**契约资料回放**：`fixtures/scenario.json` 的 8 个信封经同一 Inbox：
受理 7（`msg-003` 的第二次出现指纹冲突被隔离）、原样重投 `env-001` 判重 1 次；
其中 `syntheticValue` 占位负载只做信封级留痕，不伪造健康事实。

## 代码结构

```
src/
  core/            time.mjs（时区/归属夜/就寝轴）、util.mjs（统计/PRNG/指纹）
  domain/
    constants.mjs  角色、状态机、阈值、DomainError
    comparability.mjs  佩戴质量、阶段标注、口径分组、基线统计
    phases.mjs      阶段办理
    baselines.mjs  候选计算/确认/知悉/冻结/口径对账/依据快照
    plans.mjs       提议/确认/例外/改约版本/暂停恢复/双轴评估
    feedback.mjs    每夜即时反馈（不越界下趋势）
    review.mjs      Brief 聚合 + 下一步决定队列 + 跨基线对照
    report-text.mjs 中文 Markdown 报告/台账渲染
    sleep-service.mjs  门面装配
  ingest/
    inbox.mjs          信封校验、messageId 去重/冲突、JSONL sink
    ingest-service.mjs 语义摄取 → 绑定/口径/夜晚/阶段事实
  sim/
    message-factory.mjs  确定性设备/手机消息构造（时间戳时区自洽）
  scenario/
    scenario-script.mjs  双用户剧本数据表与步骤
    run-scenario.mjs     执行器（CLI 与测试共用）+ 旧契约回放
  api/server.mjs   node:http JSON API
  cli.mjs          demo / replay / serve
  check-scenario.mjs、scenario-validator.mjs   原有契约校验（保留）
test/              time / ingest-dedupe / baseline-rules / plan-workflow /
                   scenario-e2e / http-api / scenario（原有）共 32 个测试
fixtures/scenario.json、docs/message-contract.md   预置契约资料（原样保留）
```

## HTTP API（`npm run serve` 后）

```bash
curl -s http://127.0.0.1:8787/api/health
curl -s http://127.0.0.1:8787/api/state
curl -s "http://127.0.0.1:8787/api/users/u-lin/brief?at=2026-12-07T02:00:00Z" | jq .
curl -s http://127.0.0.1:8787/api/users/u-chen/report            # Markdown 解释报告
curl -s http://127.0.0.1:8787/api/users/u-lin/nights
curl -s http://127.0.0.1:8787/api/messages/ledger

# 办理示例（领域错误返回 400 + {error:{code,message,details}}）
curl -X POST localhost:8787/api/phases -H 'content-type: application/json' -d '{
  "userId":"u-lin","kind":"travel","startDate":"2026-12-10","endDate":"2026-12-12",
  "tzId":"Asia/Tokyo","label":"再出差","actorId":"u-lin","at":"2026-12-09T12:00:00Z"}'
curl -X POST localhost:8787/api/baselines/bl:u-lin:cal-lin-ring-sa320/acknowledge \
  -H 'content-type: application/json' -d '{"actorId":"u-lin"}'
curl -X POST localhost:8787/api/plans/pf-lin-routine-v2/pause \
  -H 'content-type: application/json' -d '{"actorId":"coach-zhou","reason":"测试暂停"}'
curl -X POST localhost:8787/api/reviews -H 'content-type: application/json' \
  -d '{"userId":"u-lin","at":"2026-12-07T02:00:00Z","title":"API 复盘"}'
```

其余端点：`POST /api/messages`（单信封或 `{messages:[...]}`）、
`POST /api/baselines/recompute`、`POST /api/baselines/:id/confirm|acknowledge`、
`POST /api/plans`、`POST /api/plans/:id/confirm|pause|resume`、
`POST /api/exceptions`、`POST /api/amendments`、`POST /api/amendments/:id/propose`。

## 设计取舍

- **确定性**：场景数值由显式数据表 + 种子 PRNG 生成，时间戳全部可由
  「归属夜 + 当地钟点 + IANA 时区」复算；测试与演示不依赖网络或系统时钟。
- **保守结论**：任何趋势/生效判定都受口径一致性与最小样本约束；系统宁可说
  「证据不足，还需 N 夜」，也不用少量不可比夜晚制造连续趋势。
- **可审计**：计划依据是快照、复盘是不可变记录、所有办理进事件流、消息有信封台账；
  报告里每个结论都能追到具体夜晚、口径、计数与排除原因。
- **无依赖**：仅使用 Node 内置模块（`node:http`、`node:fs`、`node:test`、`Intl`、`crypto`），
  Node ≥ 20 即可运行。
