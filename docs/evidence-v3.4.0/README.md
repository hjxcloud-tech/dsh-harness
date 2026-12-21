# v3.4.0 证据

日期：2026-12-21。**已发布：main `d39b06c` / tag `3.4.0` / Actions `50741650234` success / Release `490783257`。**

- `release-check.log`：`npm run release:check` exit 0；46 passed files + 1 skipped file；**923 passed / 3 skipped**；lint / typecheck / check:review / lint:review 均通过（仅既有定案项 `src/settings.ts:240`）。
- `build.log`：`npm run build` exit 0；`installed to D:\Software\Obsidian\.obsidian\plugins\dsh-harness`。
- `smoke.log`：`SMOKE OK: onload + onunload 通过（DSH_HOME 隔离）`。
- `artifacts.txt`：main.js **1,132,749 B** sha256 `d3a7decc9bae87a57845798a9a68ac203097d097c83ae3f85ead7b9943b953f4`；manifest **348 B** sha256 `83307bddd5f140bed477e4443d64d62805a286fbdbd6a479bd5926addf7c44c1`（version 3.4.0，无 BOM）；styles.css 28,168 B sha256 `5552939185f40f0b0a82ddb1dc19700498156661666c4b9e47bb48d821eb9285`。仓库与安装目录三文件哈希一致。

功能边界（详见验收清单）：

- 外部实例：需已加载本插件桥接并提供启动 token（`dsh web` 打印的带 token 链接）；未实现反代/cookie 签名。扫描只读，不启动/不结束外部进程。
- 每库隔离：仅托管模式可用；复制 `.credentials.yaml`、`settings.yaml`、`.env`、`.anonymous-user-id` 中存在的文件到独立 DSH_HOME；后续不自动同步共享库的新凭据。
- 未做词级 diff 内联。

## 发布闭环

- 提交与标签：`main` = `d39b06c47f9f6a82d49fc2d230f8732f7f17363b`（`feat: v3.4.0 —— 已有 DSH 连接、每库隔离与多实例选择`）；annotated tag `3.4.0` 对象 `a3ac8eaaf53feceae84eaf5b11658c0e78aa898a`。
- Actions：run **50741650234**（#123，event=push，branch=3.4.0）completed / **success**；见 `actions-run-50741650234.json` / `-jobs.json`。
- Release：id **490783257**，tag/name `3.4.0`，draft=false / prerelease=false，published **2026-12-21T06:18:26Z**，https://github.com/hjxcloud-tech/dsh-harness/releases/tag/3.4.0 ；Release 正文含 `What's new in 3.4.0`。
- 三资产核验：main.js 1,132,749 B sha256 `d3a7decc9bae87a57845798a9a68ac203097d097c83ae3f85ead7b9943b953f4` 与本地逐字节一致；manifest 348 B sha256 `83307bddd5f140bed477e4443d64d62805a286fbdbd6a479bd5926addf7c44c1` 逐字节一致；styles.css release 27,198 B sha256 `c9f31fe23d07c4b8c26e452d90e8662056ca0023258bbd947aae8581759048c6` 与本地 CRLF 版转 LF 一致。见 `release-assets-verify.txt`、`remote-refs-3.4.0.json`、`github-release-3.4.0.json`。
