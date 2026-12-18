# v3.3.8 验证证据索引

日期：2026-12-18　环境：DSH `0.3.0-rc.4`、headless Chrome（`C:/Program Files (x86)/Google/Chrome/Application/chrome.exe`）、隔离临时 DSH home（不触碰本机 3080）。

## 修复前（复现）

- `repro-before.md`：真实 `@active-file` 选中生成 reference chip；框选触发 `fill` 后 `chips 1→0`、ACK `note=setdraft`；取消后只余纯文本 label。对照证明仅禁用 setDraft 时现有 DOM 路径不写隐式行；诊断证明 `InputActions.insertText` 可保 chip 完成插入/清除。

## 修复后（最终工作树）

| 文件 | 结果 |
|---|---|
| `unit-tests.log` | `npm test`：**875 passed / 3 skipped**（40 passed + 1 skipped 文件；较 3.3.7 的 866 +9 例） |
| `lint.log` / `typecheck.log` / `check-review.log` / `lint-review.log` | 全部 exit 0 |
| `build.log` | `npm run build` 成功，安装到 `D:\Software\Obsidian\.obsidian\plugins\dsh-harness` |
| `smoke.log` | `SMOKE OK: onload + onunload 通过（DSH_HOME 隔离）` |
| `verify-at-source-e2e-rc4.log` | **29/29 PASS**（新增 H9–H12：基线原生 chip → 框选 → 重选 → 取消；H12 `draft` 与基线逐字相等、chip=1、offset 回 0；H10–H12 `activeIsEditor=false`） |
| `verify-setdraft-e2e-rc4.log` | **17/17 PASS**（纯文本 setDraft 快路径回归） |
| `memory-ingest.log` / `memory-health.log` | `memory-ingest` exit 0；`memory_health.py check` PASS（Token 3,701/10,000，活跃领域 16/16） |

`verify-at-source-e2e` 观察值：`draftRev 6→7→8→9`；occurrenceId 恒为 1；occurrence offset `0→105→107→0`；ACK `{ok:true,note:"inserttext",sd:false,had:false}`；`nBridge=1`（重选后仅 1 条隐式行）。

## 已安装产物（与仓库三资产哈希一致）

- `manifest.json`：version `3.3.8`，无 BOM（首字节 123,10,32）。
- `main.js`：1,086,073 B，SHA256 `ccf48eae14c97ab28877303311b7fb3142b91b7a71525ca0aa1697e8baef485a`。
- `manifest.json`：SHA256 `62b13e3897e83390ba2f1d4e3fe48959d8be2f96aff101cb4e67fbec24d02946`。
- `styles.css`（本地仓库 raw CRLF）：SHA256 `5552939185f40f0b0a82ddb1dc19700498156661666c4b9e47bb48d821eb9285`；Release 资产为 LF（27,198 B），SHA256 `c9f31fe23d07c4b8c26e452d90e8662056ca0023258bbd947aae8581759048c6`，与本地 CRLF→LF 归一化后的哈希一致。

## 发布闭环（2026-12-18，用户「push吧」授权）

- 主仓库 commit `ca733fe9bb1f434eaf92af32a440d9bee82fb6ad`，main 已推 `f127d6a..ca733fe`；annotated tag `3.3.8`（对象 `f3f18cef7811014ed420f869ddb55396eb8ccd00` → commit `ca733fe…`）。
- Actions run `50258477405`（run_number 119）completed / success；Release `487602464` 非 draft/prerelease，published `2026-12-18T08:39:00Z`。
- 三资产核验见 `release-assets-verify.txt`、`github-release-3.3.8.json`、`actions-run-50258477405.json`、`remote-refs-3.3.8.json`。
- 商店：发布后 16:45 初查商店页 Current version 仍为 3.3.7（历史约 30 分钟收录），等待同步为 3.3.8；旧 `hjxcloud-tech/obsidian-releases` fork 按 2026-12-15 确认无需更新。

## 边界

未重启 3080；未做真实 Obsidian 本体 UI 手工回归（E2E 为真实 DSH 0.3.0-rc.4 + headless Chrome iframe 面板模拟）。
