# 实跑记录摘要（2026-12-29）

环境：Node v22.22.2、npm 11.12.1、Python 3.12.10、FastAPI 0.115.6、Uvicorn 0.32.1、Pydantic 2.10.4、React 18.3.1、Vite 5.4.11、TypeScript 5.6.3、playwright-core 1.66.1，本机 Chromium 内核。Python 依赖安装在题包根目录外的虚拟环境，通过 `QINGLAN_PYTHON` 指向。

| 命令（在题包根目录） | 退出码 | 真实结果 | 证据 |
| --- | ---: | --- | --- |
| `node scripts/check-bundle.mjs` | 0 | 12/12 通过；33 API + 6 UI 测试、9 变体、四件套齐全、锁版 | `reports/pack.json`、`evidence/bundle-check.log` |
| `node scripts/check-repro.mjs` | 0 | 两次独立干净临时启动各 6/6 通过；旧功能可用、新功能 404 | `reports/repro.json`、`evidence/repro.log` |
| `node scripts/check-rights.mjs` | 0 | 11/11 通过；MIT + CC-BY-4.0、13 项直接依赖、无密钥 | `reports/rights.json`、`evidence/rights-check.log` |
| `node scripts/check-acceptance.mjs` | 0 | 参考解 API 33/33、UI 6/6，合计 39/39 | `reports/acceptance.json`、`reports/verifier-reference-api.json`、`reports/verifier-reference-ui.json`、`evidence/verifier-reference-api.log`、`evidence/verifier-reference-ui.log`、`evidence/screenshots/` |
| `node scripts/check-discrimination.mjs` | 0 | 9/9 缺陷变体被拒绝；alt-app API 33/33 通过 | `reports/discrimination.json`、`verify/evidence/mutants/summary.json`、`verify/evidence/mutants/`、`evidence/verifier-alt-api.log` |
| `node run.mjs --suite all --target ../alt-app` | 0 | 等价实现全量 39/39 通过（真实浏览器与 API） | `evidence/verifier-alt-all.json`、`evidence/verifier-alt-all.log` |
| `node run.mjs --suite api --target ../workspace --files api-baseline` | 0 | 初始工作区旧功能基线 7/7 通过 | 见根交付复核包记录（日志在本地工作目录，含绝对路径不公开） |

说明：公开仓库中的日志已由 verifier 运行器脱敏仓库绝对路径、临时目录与回环地址；未修改测试名、断言与计数。浏览器截图见 `evidence/screenshots/`（6 张）。`verify/evidence/mutants/` 含 9 个变体的独立 TAP 日志与 JSON。
