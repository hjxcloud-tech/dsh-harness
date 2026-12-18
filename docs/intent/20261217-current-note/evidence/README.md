# 证据日志索引

- `ac-run-v335.log`：**当前**正式目标实现验收执行（2026-12-17 14:12:39 +08:00），8 passed / 0 failed，exit 0（v3.3.5 工作树；`evidence.yaml` 的全部 `results` 引用此文件）。
- `ac-run-final.log`：首轮验收执行（2026-12-17 11:33:30 +08:00），7 passed / 1 failed；AC-008 为 README 默认值文档缺陷。保留用于追溯，已被 `ac-run-v335.log` 取代。
- `ac-run-1.log`、`ac-run-2.log`：更早的开发期验收运行；首次 AC-007 失败源于测试把 `candidate.value` 当作原始 JSON 串做未转义子串匹配（修正为解析 JSON 后取 `path`/`mention`），非产品缺陷。保留日志用于追溯。
- `variant-AC-001.log` ～ `variant-AC-006.log`：P0 错误变体反查；每个副本只注入一条与误读一致的错误实现，同一条 AC 测试断言失败。`variants-summary.json` 为 runner 的结构化摘要。
- `existing-suite.log`：首轮排除新增 `tests/intent-current-note.test.ts` 的项目既有套件（834 passed / 3 skipped，exit 0）。v3.3.5 全量日志另见 `docs/evidence-v3.3.5/unit-tests.log`（851 passed / 3 skipped）。
- `lint.log`、`typecheck.log`、`check-review.log`、`lint-review.log`、`smoke-load.log`：首轮补充静态/加载门禁。v3.3.5 日志见 `docs/evidence-v3.3.5/`。
- 当前 gate：`gate-result.json` 为 `merge=PASS` / `release=PASS`，`evidence_sha256` 对应本目录的 `evidence.yaml`。
