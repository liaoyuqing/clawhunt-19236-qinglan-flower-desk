# 青岚鲜花周配送台 · FastAPI + React 功能开发题

> 本题为原创合成的 AI 训练与评测用全栈功能开发题，不是给真实花艺工作室开发的业务系统。文中人物、订户、花材批次、方案与订单均为虚构合成数据。

## 1. 任务背景

虚构的「青岚」花艺工作室已经有一套能运行的订阅底台：本地登录、方案浏览、订户周历、周单详情、库存只读列表和基础审计。现在要在此基础上补齐五个互相关联的功能闭环，并保证旧功能不回退：

1. 订阅排期的生成、暂停、跳过、恢复与确认退出；
2. 花材到货、配料领用、损耗、盘盈亏与库存流水；
3. 每周配送路线编排、指派、出发、签收、拒收、改约与补送；
4. 电子赠礼卡与退出挽留；
5. 服务端 RBAC 与只追加审计。

产品形态为单仓双端：`api/` 是 Python 3.12 + FastAPI + Pydantic 2 + SQLite（标准库 `sqlite3`），`web/` 是 React 18 + TypeScript + Vite。`workspace/` 是待完成的初始工程，`reference/` 是完整参考解，`alt-app/` 是用另一套核心并发/幂等算法实现的等价正确工程。两份正确实现都必须通过同一组黑盒验收。

## 2. 运行环境与启动

需要 Python 3.12、Node.js 22.13 及以上。浏览器交互验收需要本机可用的 Chromium 内核可执行文件；验收集用 `playwright-core` 驱动它，不额外下载浏览器。

在题包根目录执行（命令行路径以 Windows 为例，其他平台换成对应分隔符）：

```text
python -m venv .venv
.venv\Scripts\python -m pip install -r reference\api\requirements.txt
cd reference\web
npm ci
npm run build
cd ..\api
..\..\.venv\Scripts\python -m uvicorn app.main:app --port 8000
```

启动后访问本机回环地址的对应端口即可看到 React 页面；`/api/health` 返回 `{"status":"ok","service":"qinglan"}`。把 `reference` 换成 `workspace` 即可启动初始工程，换成 `alt-app` 可启动等价实现。`reference/web/dist` 由 Vite 构建，由 FastAPI 在根路径托管。

环境变量：`QINGLAN_DB` 指定 SQLite 文件路径；`QINGLAN_DATA` 指定数据目录；Vite 开发代理可用 `QINGLAN_API` 指定后端地址。首次启动会自动建表并写入固定种子。业务时间存在数据库 `settings.business_now` 中，初始值为 `2026-12-28T09:00:00+00:00`，只能由主理人通过 `POST /api/admin/clock` 调整，供截单与过期测试使用。除本机回环端口外，运行时不访问任何外部服务。

## 3. 合成账号与初始数据

所有账号的合成演示口令均为 `qinglan-demo`（仅用于本地演示，不是有效外部凭证）。

| 账号 | 姓名 | 角色 |
| --- | --- | --- |
| owner | 林栀 | owner 主理人 |
| florist1 / florist2 | 苏棠 / 顾禾 | florist 花艺师 |
| support | 温言 | support 客服 |
| dispatcher | 宋乔 | dispatcher 调度 |
| driver1 / driver2 | 陈骁 / 许舟 | driver 配送员 |
| sub1..sub6 | 沈星、陆昭、白露、江澄、叶舒、阮宁 | subscriber 订户 |

种子包含：4 个方案（晨光小束 6800 分、午后花园 9800 分、四季丰盈 12800 分、主理人选定 16800 分）及配方；10 种花材；13 个到货批次（含 1 个过期批次 W-2700 与 1 个受潮隔离批次 R-2703）；6 户订户各有 1 个生效订阅、覆盖 `2027-W01` 至 `2027-W09` 共 54 张状态为 `scheduled` 的周单。

周次为 ISO 周 `2027-W01`..`2027-W09`。每周截单时间为该周周一 00:00 UTC 之前 3 天 6 小时，即前一周周四 18:00 UTC；配送日为周一后的周六。例如 W01 截单 `2026-12-31T18:00:00+00:00`，W02 截单 `2027-01-07T18:00:00+00:00`。批次在业务日期当天仍可用，业务日期晚于 `expires_on` 即过期。

## 4. 必须保留的旧功能（回归范围）

- 本地登录、登出、当前用户；口令错误返回 401，未登录访问业务接口返回 401。
- 方案浏览：4 个方案及价格。
- 周历：订户只看到自己的周单；支持 `week` 与 `status` 过滤；周单详情包含订户名、方案名、状态、配送日；订户不能读别人周单。
- 库存只读：花艺师与主理人可看批次、可用量、状态，过期或 `blocked` 批次标记为不可领用，花材汇总可用量只统计可领用批次。
- 基础审计：只有主理人可查，至少包含种子审计项。
- 员工（florist、support、dispatcher、owner）可读所有周单；配送员最终只能看到自己被指派路线上的周单。

## 5. 待实现规则

### 5.1 订阅排期与暂停、跳过、退出

- `POST /api/schedules/generate`（dispatcher 或 owner）为指定周生成周单。只有生效订阅、周次位于订阅起止周内、该周没有 hold 的订户才有资格；同一订户同一周最多一张有效周单（数据库唯一约束）。截单前可补生成；截单后不新建、不补造错过的周次。重复与并发调用必须幂等。
- `POST /api/holds`（仅 subscriber 本人）用 `from_week`、`to_week`、`kind`（`pause`/`skip`）记录一段暂停或跳过。所有涉及周次必须未截单且位于本人订阅周期内；若该周已有 `scheduled` 周单则删除该未执行周单；若周单已配料或已进入配送则 409 `order_locked`。
- `DELETE /api/holds?from_week=&to_week=`（仅本人）解除 hold，涉及周次有任意已截单则整体 409 `cutoff_passed`。解除后只有未截单周可再次生成；已截单周不补造。
- `POST /api/subscriptions/cancel`（仅 subscriber 本人）必须显式传 `confirm: true`，否则 400 `confirmation_required`。确认后订阅置为 `cancelled`，只把本人该订阅下 `scheduled` 或 `prepared` 且截单时间晚于业务时间的周单取消并保留记录；已截单的历史周单状态不变。
- 客服只能查询挽留视图、记录沟通与发站内提醒，不能代订户暂停、跳过、选择挽留或确认退出。
- `POST /api/subscriptions`（仅 owner）可为没有生效订阅的订户新建订阅；`start_week` 必须尚未截单，默认取最早未截单周；已有生效订阅则 409 `active_subscription_exists`。

### 5.2 花材库存、领用与损耗

- `POST /api/orders/{id}/pick`（仅 florist）按方案配方为 `scheduled` 周单配料。按批次 `expires_on` 升序、同到期日按 `id` 升序使用可用批次；只使用 `status=ok` 且未过期且可用量大于 0 的批次。
- 任意一项花材不足时整单回滚，返回 409 `insufficient_stock`，错误详情 `shortages` 列出所有缺项（`flower_id`、`name`、`required`、`available`）；不得自动替换花材。
- 同一周单只过账一次；第二次返回 409 `already_prepared` 且库存不变。并发领用不同周单时不能超卖或出现负库存；周单状态、批次可用量与库存流水必须一致。
- `POST /api/inventory/inbound`（仅 florist）到货入账：`flower_id`、`batch_no`、`expires_on`、`qty`、`reason`；数量必须大于 0，原因非空，批次号唯一。
- `POST /api/inventory/waste`（仅 florist）修剪损耗或报废：`batch_id`、`qty`、`reason`；不得超出批次可用量。
- `POST /api/inventory/adjust`（仅 florist）盘盈盘亏：`batch_id`、`delta`、`reason`；`delta` 非 0，调整后不得为负。盘盈亏只追加调整流水，不修改或删除历史流水。
- 所有到货、领用、损耗、调整都在同一事务内写 `stock_ledger`，记录 `actor_id`、原因、增减量与时间；每个批次的可用量恒等于该批次全部流水增减量之和。

### 5.3 配送路线与签收

- `POST /api/routes`（仅 dispatcher）：`week`、`driver_id`、`order_ids`；只能编排该周状态为 `prepared` 且尚未编入路线的周单，顺序按传入 `order_ids` 保存；重复编入或未配料时 409。`PATCH /api/routes/{id}/order` 允许调度在出发前对原路线全部周单重新调序，集合不一致返回 400 `stop_set_mismatch`，已出发后 409 `route_departed`。
- 配送员只能访问自己被指派的路线与被指派路线上的周单；读、出发或签收他人路线/周单返回 403 并记拒绝审计。`GET /api/routes/mine` 只返回本人路线；`GET /api/orders` 对配送员只返回本人路线上的周单。
- `POST /api/routes/{id}/depart`（仅被指派司机）：只允许 `planned` 路线出发，出发后所有 `prepared` 周单变为 `out_for_delivery`，再出发 409 `route_departed`。
- 订户本人可在周单 `out_for_delivery` 时读取一次性六位签收码（`GET /api/orders/{id}/signature-code`）；其他角色或其他订户读取 403。签收码不得进入审计、响应日志或页面共享给他人。
- `POST /api/orders/{id}/deliver`（被指派司机）：提交订户的一次性签收码。码错误 403 `invalid_code` 且不改变数据，拒绝记审计；码正确且在待签收状态下完成签收。
- `POST /api/orders/{id}/confirm`（仅该周单订户本人）：`confirmed: true` 表示本人确认签收，未明确确认返回 400 `confirmation_required`。
- 同一周单只能签收一次：司机提交与订户确认并发时也只有一个成功，其余 409；重复签收不得多写凭条。凭条仅存合成称谓、时间、签收方式和演示笔迹 `QINGLAN-DEMO-MARK`，不存真实签名或门牌照片。
- `POST /api/orders/{id}/reject` 与 `/reschedule`（被指派司机）必须有非空原因（不超过 300 字），分别置为 `rejected`、`rescheduled`；`POST /api/orders/{id}/redeliver`（仅 dispatcher）把 `rejected` 或 `rescheduled` 的同一条周单重新置为 `out_for_delivery`，必须填写补送原因；不得新建周单。

### 5.4 电子赠礼卡与退出挽留

- 卡面固定为四个原创名称：`晨露`、`晚霞`、`山茶`、`星愿`。赠礼卡不储值、不支付、不提现，响应中不得出现余额、金额、支付或提现字段。
- `POST /api/gift-cards`（仅 subscriber）：`order_id`、`recipient_id`、`design`、`message`。周单必须属于发卡人本人且状态为 `scheduled` 或 `prepared`（未出发）；受赠人必须是订户（可以给自己）。留言去首尾空白后 1..120 字，超过 120 字返回 400 `message_too_long`。
- `GET /api/gift-cards`（仅 subscriber）返回本人发出的全部卡与发给本人且仍为 `sent` 的卡；`GET /api/gift-cards/{id}` 只允许发卡人或（仍为 `sent` 时的）受赠人读取，第三人 403。已发出的卡不提供任何修改接口（PATCH 返回 404/405）。
- `POST /api/gift-cards/{id}/revoke`（仅发卡人）把 `sent` 改为 `revoked`，受赠人随后不可见。`POST /api/gift-cards/{id}/resend`（仅发卡人，仅 `revoked` 卡）创建一条新的 `sent` 卡记录并带 `prev_card_id`，旧卡保持 `revoked`；周单已出发时不能重发。
- 挽留视图选项固定为 `pause`、`skip`、`change_plan`、`confirm_cancel`，`default_choice` 必须为 `null`；页面不预选任何选项，确认退出另需显式勾选确认框。
- `GET /api/retention/me`（订户）与 `GET /api/retention/{subscriber_id}`（support 或 owner）每次展示都记录 `retention.view`，并区分本人查看与客服查看。客服 `POST /api/retention/{subscriber_id}/contact` 记录 `retention.contact`，`/remind` 写站内通知并记录 `retention.remind`。
- `POST /api/retention/choose`（仅订户本人）记录 `retention.choice`；`confirm_cancel` 必须 `confirm: true`，并在同一事务内完成与 `subscriptions/cancel` 等价的停发。客服调用任何挽留选择或退出接口都返回 403。

### 5.5 RBAC 与只追加审计

权限由服务端按角色、资源归属和动作校验，前端隐藏按钮不能代替授权。任何 403 越权尝试都必须写一条 `outcome=denied` 的审计记录。审计记录字段至少包含：`actor_id`、`actor_role`、`action`、`object_type`、`object_id`、`before`、`after`、`outcome`、`request_id`、`created_at`（服务器 UTC 时间）。请求编号取请求头 `X-Request-Id`，没有则生成短编号。

审计只追加：`audit_log` 上有禁止 UPDATE/DELETE 的数据库触发器，HTTP 层不提供修改或删除审计的接口；`DELETE`/`PATCH /api/audit` 返回 404 或 405 且不改变记录。审计不得包含会话令牌、口令、签收码或赠礼卡留言正文。

## 6. HTTP 契约

所有业务接口以 `/api` 开头，JSON 请求与响应。登录后请求头 `X-Qinglan-Session` 传会话令牌。错误统一为 `{"detail":{"code":"...", "message":"..."}}`；库存不足的 detail 额外带 `shortages`。未列出的字段可自由增加，但上文字段名和状态码须一致。

- 认证与基础：`POST /api/auth/login` `{username,password}` → `{token,user}`；`POST /api/auth/logout`；`GET /api/auth/me` → `{user}`；`GET /api/health`；`GET /api/meta` → `{weeks, business_now, cutoffs}`；`GET /api/plans`；`GET /api/users?role=`（订户目录任意登录用户可读；driver 目录 dispatcher/owner 可读；全量仅 owner）；`POST /api/admin/clock` `{now}`（owner）。
- 周单：`GET /api/orders?week=&status=`；`GET /api/orders/{id}`；`GET /api/orders/{id}/signature-code`；`POST /api/orders/{id}/pick`；`POST /api/orders/{id}/confirm` `{confirmed}`；`POST /api/orders/{id}/deliver` `{code}`；`POST /api/orders/{id}/reject` `{reason}`；`POST /api/orders/{id}/reschedule` `{reason}`；`POST /api/orders/{id}/redeliver` `{reason}`。周单响应至少含 `id, subscriber_id, subscriber_name, plan_id, plan_name, plan_price_cents, week, delivery_date, status, status_reason, route_id, prepared_at, departed_at, delivered_at, receipt`；`receipt` 为 `null` 或 `{order_id, subscriber_id, received_name, received_at, method, mark}`；响应不得含 `signature_code`。
- 排期：`POST /api/schedules/generate` `{week}` → `{week, created_order_ids, revived_order_ids, skipped_late, total_orders}`（`revived_order_ids` 可为空列表）；`GET/POST/DELETE /api/holds`；`POST /api/subscriptions` `{subscriber_id, plan_id, start_week?, end_week?}`；`POST /api/subscriptions/cancel` `{confirm, reason?}`。
- 库存：`GET /api/inventory` → `{today, flowers:[{id,name,unit,available,batch_count}], batches:[{id,flower_id,flower_name,unit,batch_no,expires_on,received_qty,available_qty,status,usable,created_at}]}`；`GET /api/inventory/ledger`；`POST /api/inventory/inbound`、`/waste`、`/adjust`。
- 路线：`GET /api/routes?week=`；`GET /api/routes/mine`；`POST /api/routes`；`GET /api/routes/{id}`；`PATCH /api/routes/{id}/order` `{order_ids}`；`POST /api/routes/{id}/depart`。路线响应含 `id, week, driver_id, driver_name, status, stops:[{order_id,sequence,subscriber_id,subscriber_name,week,status,delivery_date,status_reason}]`。
- 赠礼卡：`GET /api/gift-cards/designs` → `{designs}`；`GET/POST /api/gift-cards`；`GET /api/gift-cards/{id}`；`POST /api/gift-cards/{id}/revoke`；`POST /api/gift-cards/{id}/resend` `{design?, message?}`。卡片响应含 `id,order_id,sender_id,recipient_id,design,message,status,prev_card_id,sender_name,recipient_name,week,created_at,updated_at`。
- 挽留：`GET /api/retention/me`；`GET /api/retention/{subscriber_id}`；`POST /api/retention/{subscriber_id}/contact` `{channel,note}`（channel 为 phone/wechat/email）；`POST /api/retention/{subscriber_id}/remind` `{note}`；`POST /api/retention/choose` `{choice, confirm?, reason?}`；`GET /api/notifications/me`。
- 审计：`GET /api/audit?limit=&action=&outcome=`（仅 owner），返回按 `id` 倒序的数组，每项带解析后的 `before`、`after` 对象。

## 7. React 交互契约

页面必须使用下列 `data-testid`，保证黑盒交互验收可稳定定位；标签和界面文案可自行设计。登录页：`login-username`、`login-password`、`login-submit`、`login-error`，登录后头部显示 `current-user`。导航按钮：`nav-orders`、`nav-schedule`、`nav-gifts`、`nav-retention`、`nav-inventory`、`nav-routes`、`nav-audit`。订户周历：`orders-filter-week`、`orders-filter-status`、`order-row-{id}`、`order-status-{id}`；花艺师配料：`pick-button-{id}`、`pick-success`、`pick-error`。赠礼卡：`gift-message`、`gift-recipient`、`gift-submit`、`gift-error`、`gift-success`、`gift-card-{id}`，超 120 字时保留输入并显示包含「120」的错误，不创建卡片。挽留（订户）：四个 `input[type=radio][name="retention-choice"]`，各自 `data-testid="retention-choice-{key}"`，初始全部未选中；确认退出时显示 `confirm-cancel-checkbox`，未勾选前 `retention-choice-submit` 禁用；提交结果写入 `retention-message`。挽留（客服/主理人）：`retention-view` 中不得出现订户的选择控件，联系记录用 `retention-contact-note`、`retention-contact-submit`、`retention-message`。配送：`route-row-{id}`、`depart-button-{id}`、`route-message`、`deliver-code-{id}`。

## 8. 验收标准与验证方式

1. **完整四件套**：本文件（任务说明）、`workspace/`（初始工程）、`reference/`（参考解）、`verify/`（独立 verifier）齐全；根脚本 `npm run check:bundle` 核对入口、依赖锁与结构，并写 `reports/pack.json`。
2. **独立启动与稳定复现**：`npm run check:repro` 在干净临时目录用固定种子和空闲回环端口启动初始工程两次，确认旧功能可用而新功能端点尚未实现，写 `reports/repro.json`。
3. **独立 verifier 覆盖功能与回归**：`verify/` 是不导入被测算法的黑盒测试集，包含 API 功能、并发、RBAC、审计和真实 Chromium 交互；`npm run check:acceptance` 对参考解运行全部 39 项并写 `reports/acceptance.json`。
4. **不完整实现被拒绝、不同正确实现均通过**：`npm run check:discrimination` 生成 9 份缺陷变体并确认每份至少被一项验收拒绝，同时让 `alt-app` 通过 API 验收，写 `reports/discrimination.json`。
5. **来源与授权**：`npm run check:rights` 核对 `rights/PROVENANCE.md`、`LICENSE`、`LICENSE-DATA` 与 `THIRD_PARTY.md`，写 `reports/rights.json`。

题目范围之外：真实支付或退款、真实短信或邮件发送、真实地图导航与门牌地址、打印配送单、云部署与生产运维。
