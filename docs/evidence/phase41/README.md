# Phase 41 证据索引

- 基线：主线 `1b06d2fdcb7ef4703362b87741e240a4367ba524`，Dot 独立确认远端 main 相同、CI #240 三项成功、722/722、49 TE / 15 TR 逐字节、146/33/37。本机 fetch SSL 失败（exit 128）单独记录，未改网络/证书。
- 领域与样例：`tests/cut-search.test.ts` 固定 §7 锚点；`npm run example:phase41` 再生 20 CS 与 summary 并逐字节比对参考件。
- 自动窗口：`npm run desktop:smoke:cut-search`（四组矩阵，产物 `dist/desktop-smoke/p41-*`）。
- 生产重启：`npm run desktop:smoke:cut-search-restart`；证据校验 `node desktop/cut-search-evidence.cjs`。
- 真人（在场操作人实测通过）：`npm run desktop:smoke:cut-search-real-scale`、`npm run desktop:smoke:cut-search-ime`。
- 逐项状态见 [验收记录](../../PHASE_41_TEST_REPORT.md)。Windows 本机运行记录与截图见 [8e64cae 归档](8e64cae/manifest.json)。原始报告，仅原生及拼音 JSON 的本机临时 DevTools 地址已脱敏；原始 SHA-256 保留，截图和保存件逐字节复制。


- 四份本机报告：[自动矩阵](8e64cae/p41-windows-35900.json)、[生产重启](8e64cae/p41-native-52004.json)、[真实 125%](8e64cae/p41-real-scale-25204.json)、[真实微软拼音](8e64cae/p41-ime-44736.json)。全部通过且同一构建，Windows 10.0.26300 / Electron 45.7.0。两项真人独立退出码 0。P41-30 远端三项 CI 和两份 ZIP 尚待。
