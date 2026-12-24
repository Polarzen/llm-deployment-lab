# 附录 · 命令与样例索引

[回课程首页](README.md) · [工程版本速查](appendix-file-versions.md) · [来源与验收](sources.md)

这一页给想直接运行仓库示例的读者、作者和复核者。学习者在 Windows 桌面按各章路线，或只用纸笔，就已经能完成课程；这些命令不是学习前提。示例命令按 main `3ace565` 的 `package.json` 与各 `PHASE_*_EXPERIMENTS.md` 核对（2026-12-24）。**示例会写 `dist/` 等目录**：不要在只读副本里执行，先备份自己的 `.llmlab` 原件。

## 首次准备（Windows）

`package.json` 要求 Node `>=24.12.0`（本次在 Node v24.16.0 下核对）。

```powershell
node --version
npm.cmd ci --ignore-scripts --no-audit --no-fund
node node_modules/electron/install.js
npm.cmd run desktop:build
npm.cmd run desktop
```

`ci` 按锁文件安装依赖，`install.js` 单独准备 Electron，首次通常要联网；`desktop:build` 构建桌面资源，改了源码后重做；`desktop` 启动窗口。依赖和 Electron 已就绪时可跳过准备步骤。PowerShell 如遇脚本执行策略限制，用 `npm.cmd` 代替 `npm`。运行期模拟不访问真实模型服务。

## 常用入口

|命令|实际做什么|说明|
|---|---|---|
|`npm.cmd test`|`node --test "tests/*.test.ts"`|单元／领域测试。核对时 main `3ace565` 417/417（合入前 `c54fe0b` 396/396；8b47716 417/417）；不等于完整桌面人工验收|
|`npm.cmd run typecheck`|`tsc -p tsconfig.json`|类型检查|
|`npm.cmd run lint`|`biome check --max-diagnostics=100 .`|格式与静态检查|
|`npm.cmd run check`|依次运行 typecheck、lint、test|提交前的组合入口|
|`npm.cmd run desktop:build` / `desktop`|构建桌面资源 / 启动 Electron 窗口|Windows 桌面路线|
|`npm.cmd run desktop:smoke:*`|一组 Electron 与生产入口的自动实窗脚本|名称以 `package.json` 为准。部分脚本要先运行对应的 `example:phaseXX` 生成 `dist/` 样本，或依赖前置档案（例如 Phase 27 的 `desktop:smoke:gpu-sharding-production` 需要先有 Phase 26 的生产档案）；带 `restart` 的变体重开复核。它们是作者／复核者工具，不是课程必需|
|`npm.cmd run example`、`example:phase3` … `example:phase22`、`example:phase24`|旧阶段的离线算例|阶段号并不连续（没有 `example:phase6`、`example:phase23`、`example:phase25`）；以 `package.json` 为准|

## Phase 26–32 的合成样本

|命令|默认输出|说明|
|---|---|---|
|`npm.cmd run example:phase26`|终端打印复核结果，**不写 `dist/`**|打印 v7 三条记录的复核结果（完成步 6/4、7/5、10/7；恰好满足 7、少 1 B 为 9）。只有加 `-- --fixtures` 才在 `dist/phase26-fixtures/` 写出 `legacy-v6.llmlab`、`reproduction-v7.llmlab`、`reproduction-difference-v7.llmlab`|
|`npm.cmd run example:phase27`|终端打印，**不写 `dist/`**|运行公开的离线分片算例（case M02）与 v8／轨迹断言，不开窗口；其余 M 算例按手册手算或在应用中复做|
|`npm.cmd run example:phase28`|写 `dist/phase28/`|old、shards、mixed、single、difference、four、fifo、long、tie、rejected、reordered、offline、detached、disabled 共 14 个 `.llmlab`，另有 `long.json`、`business.json`。其中 old 为 v7 单卡，shards 为 v8 加旧记录，mixed 为分片基础 v9，single 为普通基础 v9|
|`npm.cmd run example:phase29`|写 `dist/phase29/`|b01 等工程 `.llmlab`、`.llmplan` 与 JSON／Markdown 报告（如 `b01.llmlab`、`b01.llmplan`、`b01.json`、`b01.md`），以及 b09 对照摘要等|
|`npm.cmd run example:phase30`|写 `dist/phase30/`|dual、mixed、shared、shared-pressure、shared-blocked、overlap、fault、four、history-v10 等 `.llmlab` 与对应请求 JSON|
|`npm.cmd run example:phase31`|写 `dist/phase31/`|C01–C10、MAX 等集群工程。加 `-- --reference` 会改写受版本管理的 `examples/phase31-reference/`；除非维护样例，不要这样用|
|`npm.cmd run example:phase32`|写 `dist/phase32/`|PP01–PP10、MAX 等流水线工程（v12）。加 `-- --reference` 会改写 `examples/phase32-reference/`，除非维护样例，不要这样用|

`npm.cmd run example:phase26` 的 `-- --fixtures` 写法是先由 npm 吞掉一个 `--`，再把 `--fixtures` 传给脚本；等价于 `node examples/phase26.ts --fixtures`。Phase 32（main 3ace565 起）另有 `npm.cmd run example:phase32`（写 `dist/phase32/`；加 `-- --reference` 指向 `examples/phase32-reference/`）。

## 可直接打开的工程（不必先运行生成命令）

- `examples/phase30-reference/`：dual、mixed、shared、shared-pressure、shared-blocked、overlap、fault、four、history-v10 共 9 个 `.llmlab` 及对应请求 JSON；建议先打开 `dual.llmlab`。
- `examples/phase31-reference/`：`C01.llmlab` … `C10.llmlab` 与 `MAX.llmlab`，可在集群工作台打开或作参考输入。
- 旧阶段仍在仓库的样例：`examples/phase1-reference-v1.llmlab`、`examples/phase3-resource-reference.llmlab`、`examples/phase4-*.llmplan`、`examples/report-review/pressure-left.json` 与 `pressure-right.json` 等。
- Phase 32（main 3ace565 起）：`examples/phase32-reference/`（PP01–PP10、MAX），以及 `example:phase32`、`desktop:smoke:pipeline`、`desktop:smoke:pipeline-production`、`desktop:smoke:pipeline-restart`、`desktop:smoke:pipeline-ime`。

打开样例前先另存自己的工程。工程版本、哪些格式会被写出、为什么旧客户端打不开，见[工程版本速查](appendix-file-versions.md)。
