# 青岚鲜花周配送台 · FastAPI + React 全栈功能开发题包

原创合成的全栈功能开发题：在已有订阅底台之上补齐订阅排期与暂停退出、花材库存与损耗流水、配送路线与一次性签收、电子赠礼卡与退出挽留，以及服务端 RBAC 和只追加审计。初始工程可运行旧功能，待完成的新功能以黑盒契约和独立 verifier 约束。

所有人物、订户、方案、批次、订单、留言与卡面均为虚构合成数据；不含真实生产数据、有效凭证或个人隐私。详见 [rights/PROVENANCE.md](rights/PROVENANCE.md)。

## 目录

| 路径 | 内容 |
| --- | --- |
| `TASK.md` | 唯一任务说明：背景、规则、HTTP 契约、React 交互契约、AC 与验证方式 |
| `workspace/` | 初始工程：可运行的旧功能，新功能端点尚未实现 |
| `reference/` | 参考解：完整实现，唯一约束 + 事务 + 条件更新 |
| `alt-app/` | 等价正确实现：按周汇总式生成、SQL 汇总库存检查 + 精确比较交换更新、先写唯一凭条后状态更新、排他事务锁；前端与参考解共用同一套 React 源码 |
| `verify/` | 独立黑盒 verifier：33 项 API 测试 + 6 项真实 Chromium 交互测试、9 个缺陷变体的补丁定义与生成器、rubric |
| `rights/`、`LICENSE`、`LICENSE-DATA`、`THIRD_PARTY.md` | 来源、合成方式、许可证与第三方依赖说明 |
| `scripts/`、`reports/`、`evidence/` | 根检查脚本、最近一次实跑报告与脱敏原始日志、浏览器截图 |

## 快速开始

需要 Python 3.12 与 Node.js 22.13 及以上。在题包根目录：

```text
python -m venv .venv
.venv\Scripts\python -m pip install -r reference\api\requirements.txt
cd reference\web
npm ci
npm run build
cd ..\api
..\..\.venv\Scripts\python -m uvicorn app.main:app --port 8000
```

浏览器打开本机回环地址的对应端口即可使用 React 页面。`workspace` 与 `alt-app` 使用同样的启动方式；`workspace` 的页面只含旧功能。开发模式可在 `web/` 运行 `npm run dev`，Vite 代理到本机后端，后端地址可用 `QINGLAN_API` 覆盖。

演示账号共 13 个，口令统一为 `qinglan-demo`：`owner`、`florist1`、`florist2`、`support`、`dispatcher`、`driver1`、`driver2`、`sub1`..`sub6`。各角色可见页面与接口权限以 `TASK.md` 为准。

## 验证与命令

先把 Python 依赖装进根目录 `.venv`（或设置 `QINGLAN_PYTHON` 指向已装依赖的解释器），并完成 `reference/web` 的 `npm ci && npm run build`。然后从根目录运行：

```text
npm run check:bundle          # 四件套、锁版、测试与变体数量、卫生扫描 → reports/pack.json
npm run check:repro           # 初始 workspace 两次干净启动与新旧功能判定 → reports/repro.json
npm run check:rights          # 许可、来源、依赖与密钥卫生 → reports/rights.json
npm run check:acceptance      # 参考解 33 API + 6 UI = 39 项黑盒验收 → reports/acceptance.json
npm run check:discrimination  # 9 个缺陷变体全部被拒 + alt-app API 全部通过 → reports/discrimination.json
```

`npm run check:all` 依次运行五项。也可在 `verify/` 内直接运行 `node run.mjs --suite all --target ../reference --log evidence/verifier-reference.log`。`verify/README.md` 给出文件、判定与重跑方法；`verify/rubric.md` 给出测试映射、反规避设计与权重。

最近一次真实运行的结果摘要见 `reports/acceptance.json`、`reports/discrimination.json` 与 `evidence/`。`verify/evidence/mutants/` 保存 9 个变体的逐份 TAP 日志与 JSON 摘要；`evidence/screenshots/` 保存真实浏览器截图。

## 旧功能、待完成功能与验收

- 旧功能：登录/会话、方案、订户周历（周次/状态过滤）、周单详情、库存只读、基础审计。初始工作区 `npm` 构建通过，基线 API 测试 7/7 通过。
- 新功能：排期生成与 pause/skip/确认退出；先到期批次领用、缺料整单回滚、到货/损耗/盘盈亏流水与并发不超卖；路线指派与调序、司机范围隔离、一次性签码/本人确认、拒收改约与同单补送；120 字赠礼卡、撤回重发、挽留留痕且默认不预选；服务端 RBAC 与只追加审计。完整契约见 `TASK.md`。
- 验收标准逐条对应见 `TASK.md` 第 8 节；实跑命令、版本、字符数与 AC 对照另见交付复核包。

## 设计边界

SQLite 以 `BEGIN IMMEDIATE` 串行化写事务，参考解用唯一约束与条件更新维护账实一致；`alt-app` 用排他事务、SQL 汇总、精确比较交换更新与先凭条后状态更新实现同一契约。两套后端均不依赖外部数据库、云账号或网络服务。前端不引入第三方 UI 组件库，不引用外部字体、图片或图标。

范围外：真实支付与退款、真实短信或邮件、真实地图与门牌地址、打印、线下运维、云部署。

## 许可证与来源

原创源代码、脚本、测试与配置采用 MIT（`LICENSE`）；题面、说明文档、合成数据与原创卡面名称采用 CC-BY-4.0（`LICENSE-DATA`）。两项许可均允许用于 AI 模型训练、评测、修改、改写加工与再分发；CC-BY-4.0 需保留署名。第三方运行与开发依赖保留各自许可，见 `THIRD_PARTY.md`。素材来源、作者、合成方式与修改记录见 `rights/PROVENANCE.md`。
