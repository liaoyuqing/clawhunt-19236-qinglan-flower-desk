# 独立黑盒 verifier

本目录只通过 HTTP、JSON 状态、静态页面与真实 Chromium 行为验收被测工程，不导入被测项目任何 Python/TypeScript 模块，也不调用被测项目自带测试作为判据。

## 依赖与目标

- Node.js 22.13+；`npm ci` 安装 `playwright-core`（只驱动浏览器，不下载浏览器）。
- 一套装有 `reference/api/requirements.txt` 的 Python 3.12 环境：优先读 `QINGLAN_PYTHON`，否则读仓库根目录 `.venv`，再退回 PATH 中的 `python`。
- 一台本机可用的 Chromium 内核可执行文件：自动发现 Playwright 缓存、Chrome 或 Edge，也可用 `QINGLAN_BROWSER` 指定。UI 套件在找不到浏览器时明确失败，不静默跳过。
- 目标工程由 `--target` 指定（相对 `verify/` 或绝对路径）；API 套件不需要前端构建产物，UI 套件需要目标工程 `web/dist/index.html`。

## 运行

```text
cd verify
npm ci
node run.mjs --suite all --target ../reference --log evidence/verifier-reference-all.log --json evidence/verifier-reference-all.json
node run.mjs --suite api --target ../workspace --files api-baseline --log evidence/verifier-workspace-baseline.log
node run.mjs --suite all --target ../alt-app --log evidence/verifier-alt-all.log --json evidence/verifier-alt-all.json
node mutants/run.mjs
```

`run.mjs` 支持 `--suite api|ui|all`、`--target`、`--files`（逗号分隔测试文件名）、`--log`、`--json`、`--shots`。每个测试文件启动一次全新的临时 SQLite 数据库与一个空闲回环端口，测试进程之间不共享数据。

## 目录

- `run.mjs`：测试入口、脱敏日志与 JSON 摘要。
- `lib/harness.mjs`：临时数据库、回环端口、登录与请求辅助、浏览器发现、脱敏。
- `tests/api-baseline.test.mjs`：7 项旧功能回归。
- `tests/api-scheduling.test.mjs`：7 项排期、并发幂等、截单、取消、权限、挽留留痕与只追加审计。
- `tests/api-inventory.test.mjs`：7 项先到期领用、缺料回滚、流水、盘盈亏、并发不超卖与角色隔离。
- `tests/api-delivery.test.mjs`：9 项路线、司机隔离、出发、签收码、一次性签收、拒收改约补送与越权。
- `tests/api-gifts.test.mjs`：4 项赠礼卡创建、可见范围、撤回重发、出发后限制与审计隐私。
- `tests/ui-smoke.test.mjs`：6 项真实浏览器交互：键盘登录与周历过滤、挽留默认不预选与显式确认、客服只读视角、赠礼卡长度错误保留输入、花艺师配料刷新、司机路线出发。
- `mutants/specs.mjs` 与 `mutants/run.mjs`：从参考解临时副本注入 9 个缺陷并逐一确认被拒绝。
- `rubric.md`：权重、映射与判定门禁。
- `REVIEW.md`：独立复核记录与已知边界。
- `evidence/mutants/`：9 个变体的真实 TAP 日志与 JSON 摘要（由 `node mutants/run.mjs` 生成）。

## 判定

- 退出码 0 且 TAP 中 `tests == pass`、`fail == 0`：通过。
- 任一失败、跳过、超时、测试进程异常或浏览器缺失：不通过。
- 缺陷变体：每个变体退出码必须非 0 且失败数大于 0；任一未被拒绝即整体失败。
- 等价实现 `alt-app` 必须通过全部测试；根脚本 `check:discrimination` 还会运行其 API 套件。
- 日志会把本机仓库路径、临时路径与回环地址脱敏为 `<target>`、`<tmp>`、`<loop>`，保留测试名、断言与计数；不修改断言内容。
