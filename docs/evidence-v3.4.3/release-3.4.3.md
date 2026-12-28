# v3.4.3 发布闭环（2026-12-28）

用户当轮明确指令：`push`。按既有发布口径完成本地提交、main 推送、annotated tag、Actions、GitHub Release 与三资产核验。

## Git

- 功能提交：`166c75d46fa09da3d358f25b20ef488cb6a4c90f`（`feat: v3.4.3 —— DSH 0.4.0-rc.1 适配与 workspace v3 恢复修复`）
- `main`：`0befa17..166c75d`，`git push origin main` exit 0
- annotated tag：`3.4.3`，tag 对象 `77ec33e6f7ccf90dce87a26912262aaaaee514b6`，指向提交 `166c75d46fa09da3d358f25b20ef488cb6a4c90f`；`git push origin 3.4.3` exit 0
- 远端 `git ls-remote`：`refs/heads/main=166c75d…`、`refs/tags/3.4.3^{}=166c75d…`

## GitHub Actions

- Workflow：`Release obsidian plugin`，run **52209731834**（run_number **126**），event=`push`，head_branch=`3.4.3`，head_sha=`166c75d…`
- 状态：`completed/success`；job `build` 全部关键步骤 success（setup-node、npm ci、typecheck、check-review-lint、lint:review、build、Verify release assets、attest、Create release）
- URL：https://github.com/hjxcloud-tech/dsh-harness/actions/runs/52209731834
- 原始运行记录：`actions-run-52209731834.json`

## GitHub Release

- Release id **500258819**，tag_name=`3.4.3`，draft=`false`，prerelease=`false`
- created=`2026-12-28T02:28:27Z`，published=`2026-12-28T02:29:53Z`
- URL：https://github.com/hjxcloud-tech/dsh-harness/releases/tag/3.4.3
- 原始 API 响应：`github-release-3.4.3.json`；release notes 首段为 `What's new in 3.4.3` 四条（适配 rc.1、workspace v3 恢复、RPC args/requestId、冷启动回执）

## 三资产核验（下载 Release 资产后）

| 资产 | 远端字节 | 本地产物 | 结论 |
|---|---:|---|---|
| `main.js` | 1,187,668 | sha256 `ce8d9e4c3b0f6cbb8005765dc81c7dc9bd9ab75fec4ea3d9ad44167b07450b95` | 与本地/安装目录逐字节一致 |
| `manifest.json` | 348 | sha256 `ac52837606f89f788869f43f6da5811ecf391f63ddb53746d3ef8da569b825fb` | 与本地/安装目录逐字节一致；version=3.4.3 |
| `styles.css` | 27,248 | 本地 28,220 B（CRLF），SHA256 `0dcec6f5…`；GitHub 文本存储归一为 LF 后 SHA256 `cd43682c2af13e76bc5a370aeee4029ef0d4b8afb50bded4b00221d355ea27e7` | 本地 CRLF→LF 归一后与远端逐字节一致（与历次发版相同） |

机器可读核验结果：`release-assets-verify.json`（`ok=true`、`stylesLfEqual=true`、三项 `installedEqualToLocal=true`）。
