# 第三方依赖与许可

本题包不复制、不内嵌第三方源代码或素材；第三方依赖由包管理器按锁版安装，保留各自许可证。以下为直接依赖及许可（版本以锁文件与 `requirements.txt` 为准）：

| 依赖 | 版本 | 用途 | 许可 |
| --- | --- | --- | --- |
| fastapi | 0.115.6 | API 框架 | MIT |
| uvicorn | 0.32.1 | 本地 ASGI 服务 | BSD-3-Clause |
| pydantic | 2.10.4 | 请求模型与校验（FastAPI 依赖） | MIT |
| starlette | 随 FastAPI 锁定 | ASGI 工具（传递依赖） | BSD-3-Clause |
| pytest | 8.3.4 | Python 测试工具（开发依赖） | MIT |
| httpx | 0.28.1 | 测试客户端（开发依赖） | BSD-3-Clause |
| react | 18.3.1 | 前端界面 | MIT |
| react-dom | 18.3.1 | 前端渲染 | MIT |
| vite | 5.4.11 | 前端构建 | MIT |
| typescript | 5.6.3 | 类型检查 | Apache-2.0 |
| @vitejs/plugin-react | 4.3.4 | Vite React 插件 | MIT |
| @types/react | 18.3.12 | React 类型声明（开发依赖） | MIT |
| @types/react-dom | 18.3.1 | React DOM 类型声明（开发依赖） | MIT |
| playwright-core | 1.66.1 | 驱动本机 Chromium 做交互验收 | Apache-2.0 |

完整传递依赖树由 `reference/web/package-lock.json`、`workspace/web/package-lock.json`、`alt-app/web/package-lock.json` 与 `verify/package-lock.json` 锁定；各包目录随安装提供其 LICENSE 文件。`playwright-core` 不随题包分发浏览器，验收使用本机已有的 Chromium 内核可执行文件（可用 `QINGLAN_BROWSER` 指定路径）。

## 原创素材

题面、场景、人物、花材名称与配方、卡面名称（晨露、晚霞、山茶、星愿）、合成算法与全部代码均为本题包原创，作者与生成方式见 `rights/PROVENANCE.md`。无外部字体文件、图标库、图片、音频、视频或真实客户资料。
