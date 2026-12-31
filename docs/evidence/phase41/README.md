# Phase 41 证据索引

- 基线：主线 `1b06d2fdcb7ef4703362b87741e240a4367ba524`，Dot 独立确认远端 main 相同、CI #240 三项成功、722/722、49 TE / 15 TR 逐字节、146/33/37。本机 fetch SSL 失败（exit 128）单独记录，未改网络/证书。
- 领域与样例：`tests/cut-search.test.ts` 固定 §7 锚点；`npm run example:phase41` 再生 20 CS 与 summary 并逐字节比对参考件。
- 自动窗口：`npm run desktop:smoke:cut-search`（四组矩阵，产物 `dist/desktop-smoke/p41-*`）。
- 生产重启：`npm run desktop:smoke:cut-search-restart`；证据校验 `node desktop/cut-search-evidence.cjs`。
- 真人（待在场操作人，未代签）：`npm run desktop:smoke:cut-search-real-scale`、`npm run desktop:smoke:cut-search-ime`。
- 逐项状态见 [验收记录](../../PHASE_41_TEST_REPORT.md)。Windows 本机运行记录与截图在同步后补入本目录。
