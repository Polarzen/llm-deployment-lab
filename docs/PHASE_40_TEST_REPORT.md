# Phase 40 · TP+PP+EP 验收记录

**受测提交 `0e41e82` 验收通过，30/30。** P40-01 至 P40-28 本地自动检查通过。P40-29 两项人工验收通过。P40-30 受测头 [CI #235](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52689789802) 及两份工件已核验。归档头的三项检查与工件单独登记在[草稿 PR #52](https://github.com/Polarzen/llm-deployment-lab/pull/52)。

[任务书](roadmap/PHASE_40_GOAL.zh-CN.md) · [实验手册](PHASE_40_EXPERIMENTS.md) · [架构](architecture/TRIPLE_PARALLELISM.md) · [自动检查及实窗数据](evidence/phase40/local-automation.json) · [参考工程与逐列实测](../examples/phase40-reference/summary.json)

## 环境和受测范围

以 [Phase 39 PR #51](https://github.com/Polarzen/llm-deployment-lab/pull/51) 的 `c03f5839652c9d4e8a87bcaf630493849e616fd0` 为基线。上游 [CI #234](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52584138081) 三项成功。开发前 701 项测试通过。本期使用 Windows 10.0.26300、Node.js 24.16.0、npm 11.13.0、Electron 45.7.0。依赖锁 SHA-256 为 `f85571f298770e6af6e593983c047272cafe43bdb04cdfbb2e4a56ee9a173b18`。

提交前记录以构建 SHA-256 标识。运行清单包含失败和复测，取相同入口的最后一次运行。重启入口调用同阶段 production 脚本。完整检查用时 40.42 秒，类型、静态与 722 项测试全部通过，零跳过。Phase 39 的示例、四组窗口和原生重启已通过。Phase 40 的 15 份 v20 参考件和清单均逐字节一致。新窗口矩阵耗时 4.86 秒，原生重启耗时 20.73 秒。两项自动报告使用同一构建。自动倍率控制不计入真人项。

## 逐项核对

下表末列对应可执行断言或自动记录。来源指[来源测试](../tests/triple-source.test.ts)，排程指[调度测试](../tests/triple-scheduling.test.ts)，文件指[工程测试](../tests/triple-project.test.ts)与[归档测试](../tests/triple-record.test.ts)，样例指[再生校验](../examples/phase40.ts)，窗口指[实窗驱动](../desktop/triple-smoke.cjs)，原生指[生产重启](../desktop/triple-production.cjs)。

|编号|结果|实测与判据|证据|
|---|---|---|---|
|P40-01|通过|基线 701 项通过，TE 49 件、四组窗口及重开通过|运行清单|
|P40-02|通过|样例深拷贝，预览 Esc 恢复焦点，确认后才替换|来源、窗口|
|P40-03|通过|八个 R 与两段、两组、两通道一一对应，独立和共享主机分别核对|文件、排程|
|P40-04|通过|TR04 切点 1 的独立流水为 223，切点 2 为 192。切点 4 被拒并定位|窗口|
|P40-05|通过|非法权重及重复专家拒绝，TR03 切换 B 的归属改变分发方向|来源、样例|
|P40-06|通过|TR01 每卡 704+112=816 B，每个归属行增量 80 B|排程、样例|
|P40-07|通过|TR05 R1 的 975 B 少 1 B，三列全阻断。976 B 时恢复 136/99/99|排程、窗口|
|P40-08|通过|窗口 1 峰值 896 B，故障步 0 未分配，短行按批持有，终态释放|排程、文件|
|P40-09|通过|单层 31 步、96 B TP 与 64 B EP。TR11 慢卡三列 180/143/140|来源、样例|
|P40-10|通过|TR02 三列 68/68/65。独立交接两包区间 [31,34)、[34,37)|排程、窗口|
|P40-11|通过|TR01 交付 2 行，串行 136，独立流水 99|排程、窗口|
|P40-12|通过|共享列 S1 分发就绪 42，起止 45/48，S0 前包在 45 结束。反向变体 96|窗口、排程|
|P40-13|通过|TR04 的 S1 每微批 93 步，串行 260，独立流水 223|样例|
|P40-14|通过|TR06 的独立流水回到 136，峰值降至 896 B|窗口、样例|
|P40-15|通过|TR10 单独续跑 A 第二位置，独立流水 99+68=167|排程、窗口|
|P40-16|通过|TR08 交接单包需 17 步，同向排队，三列 192/130/110|排程、样例|
|P40-17|通过|TR09 方向缺失，三列无交付、结束步为空|样例、文件|
|P40-18|通过|TR07 步 33 的实际 PP 为 8/8/16 B，独立首包尚未提交|窗口、排程|
|P40-19|通过|步 37 交接完成但无位置交付，步 68 的 A 交付保留|排程、样例|
|P40-20|通过|TR01 每列 TP/EP/PP 384/256/64 B。中断仅记已发与已等待部分|排程、样例|
|P40-21|通过|TR12 交付 64 个位置、1024 层实例和 2048 B 交接，独立列 17904 步|排程、窗口|
|P40-22|通过|编辑切点后旧结果显示过期且不可收录，重跑与冻结记录隔离|窗口、文件|
|P40-23|通过|交接、方向前包、返回恢复同包和触发焦点，末事件 H/8/S1/16|窗口|
|P40-24|通过|1380×900、1040×760、960×680 页面 100%，另加 1040×760 页面 125%。设备倍率固定 1，均无根页溢出，Tab 可见|窗口|
|P40-25|通过|TE11 由 v19 升 v20，删除新增资料恢复 520589 B 原字节，旧批量资格不变|文件、原生|
|P40-26|通过|双入口拒绝错误链、超限、交接多记字节和过早交付，1 MiB 临界覆盖|文件|
|P40-27|通过|合法排队差异可打开并复算定位字段。未修改记录，两条正常历史均由未复核转为一致|文件、原生|
|P40-28|通过|取消另存未改原件，PID 46256 保存 529785 B，47292 重开，第三条被拒，两个进程正常退出|原生|
|P40-29|通过|系统 125% 下四次前台 F8，微软拼音「流水实验」收录并重开，两条均复算一致|[两份记录与八张截图](#人工记录)|
|P40-30|受测头通过|受测头 CI #235 及两份 Windows ZIP 已复核。归档头按实际运行另列|[工件与复测](#远端验证) · [PR #52](https://github.com/Polarzen/llm-deployment-lab/pull/52)|

## 首轮问题与复测

1. 初次联调时组件与样式尚在写入，结果组件括号缺失。补齐后构建通过。
2. 首次收录第三条时按钮禁用，生产脚本无法验证拒绝原因。现在保留可操作入口，超过两条时给出删除建议，原工程不变。原生重启通过。
3. 共用窗口检查抽取后漏掉 Electron 的 app 导入，首次尺寸检查中断。恢复导入后两阶段窗口均通过。另发现原生截图可能滞后一帧，改在两帧布局稳定后采集并核对 960×680 末位置画面。
4. 审查发现 v20 草案会接受 TR07 串行交接实发 31 B 和 TR02 第 63 步交付。补充交接延迟、双通道串行与实际可发上界后，两入口均拒绝这两份反例。全套由 721 项增加至 722 项，通过后重跑样例和桌面流程。
5. [CI #235 首轮 Windows 全量](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52689789802/job/163063558582) 在 Phase 25 等待 `unsaved virtual file` 超时，后续重启缺少成功记录。具体原因未确定。同头本地工作台及重启分别用时 109.45、95.37 秒，均通过。[仅重跑失败作业](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52689789802/job/163070457856) 后成功，排除首轮失败工件 `18216646397`。

## 人工记录

2026-12-30 在干净的 `0e41e82c07d954bcab89aebf6c4234214663319b` 上执行 `npm.cmd run desktop:build`。Windows 10.0.26300，Electron 45.7.0。两份记录的渲染器和主进程校验包摘要与 CI #235 一致。记录分别保留原报告 SHA-256、构建、环境、事件时间、退出码及原图摘要。省略调试连接日志、无关组件版本和本机工程副本。

### 真实系统 125%

[缩放记录](evidence/phase40/manual-0e41e82/real-scale.json) · [共享窗口检查](../desktop/parallel-window.cjs) · [观察点断言](../desktop/triple-smoke.cjs)

系统比例和 DPR 均为 1.25，页面倍率 1，未强制设备倍率。目标 1040×760 DIP，实测 1041×762 DIP，在脚本允许的 ±2 DIP 内。像素边界 (704, 548, 1302, 953)。四处均无根页横向溢出，窗口、页面及文档在前台。每处收到非重复 F8 按下和释放后重新读取数值并截图。耗时 9,084 ms，退出码 0。

|观察点与原图|独立预期|现场复核|
|---|---|---|
|[TR05 容量](evidence/phase40/manual-0e41e82/p40-real-scale-26036-capacity.png)|R1 所需峰值 976 B，容量 975 B，缺 1 B|常驻 816 B，剩余 159 B，所需峰值与容量相差 1 B|
|[TR01 独立流水](evidence/phase40/manual-0e41e82/p40-real-scale-26036-handoff.png)|A 首次交接为步 31 至 37，首包 16 B|交接起止相符，首包从步 31 到 34，实发 16 B|
|[TR01 同向争用](evidence/phase40/manual-0e41e82/p40-real-scale-26036-conflict.png)|共享列 S1 分发等待 3 步|A 的包 28 在步 42 就绪，步 45 开始，步 48 完成，同向前包为 25|
|[TR12 末位置](evidence/phase40/manual-0e41e82/p40-real-scale-26036-last.png)|独立流水的 H 第 8 位置、第 16 层在步 17,904 完成|S1 最后合并从步 17,903 到 17,904，已提交|

### 微软拼音与原生重开

[输入记录](evidence/phase40/manual-0e41e82/ime.json) · [中文上屏](evidence/phase40/manual-0e41e82/p40-ime-43752-ime-committed.png) · [保存前](evidence/phase40/manual-0e41e82/p40-ime-43752-before-save.png) · [重开未复核](evidence/phase40/manual-0e41e82/p40-ime-43752-reopened-unverified.png) · [独立复算](evidence/phase40/manual-0e41e82/p40-ime-43752-reopened-and-verified.png)

[生产入口](../desktop/triple-production.cjs)记录名称框的 95 个事件。两次 `liu` 候选中依次按 Esc、Enter，清除残留后选出「流水实验」，直接按 Tab。末次 `compositionend` 的原始可信标记为 false，按[任务书 §11.2](roadmap/PHASE_40_GOAL.zh-CN.md#112-人工验证单独执行)核对同一前台输入框中紧邻的可信候选更新、可信组合态 `insertCompositionText` 和可信非组合 Tab。提交片段、输入值及最终值一致。组合中无点击，比较与历史未变。

核对通过后，操作人分别点击「收录完整比较」和「确认」各一次。进程 43820 原生保存 529,783 B 的 v20 工程，进程 46052 重开。`TR01 reference` 与「流水实验」各出现一次，从「未复核」变为「复算一致」。取消另存未改原件，第三条收录被拒，降版后与 TE11 v19 原件 520,589 B 逐字节一致。驱动耗时 44,984 ms，两个进程及驱动均以 0 退出。

### 现场脚本与复现

人工受测时设置 `$env:P40_SHA = (git rev-parse HEAD).Trim()`，运行 `electron dist/p40-checks/triple-smoke.cjs --real-scale` 及 `node dist/p40-checks/triple-production.cjs --ime`。现场副本先聚焦页面，再观察 F8 按下与释放，避免拦截按下事件导致收不到释放。拼音入口对整个焦点相等判断取反，确保 Tab 后焦点已移出名称框。

上游 Phase 39 从 `c03f583` 更新到 `131a8e8`。同步提交 `53f6368` 沿用共享窗口入口，保留上游脚本修正和归档。正式脚本与现场通过的判定逻辑一致。TR05 提示改用表头「容量」与「所需峰值」，原始记录仍保留当时的提示。未改动产品代码。脚本修正后 `npm.cmd run check` 耗时 37.21 秒，722 项通过。正式输入判据复核原事件通过，移除 Esc、Enter、Tab 或取消末次组合输入的可信标记均被拒绝。

复现时在归档提交的干净工作树设置当前 `P40_SHA` 并重新构建。保持系统 125%、页面 100%，分别运行 `npm.cmd run desktop:smoke:triple-real-scale` 和 `npm.cmd run desktop:smoke:triple-ime`。输出在 `dist/desktop-smoke/`。本次人工记录绑定 `0e41e82`，未在归档头重新采集。

## 远端验证

[草稿 PR #52](https://github.com/Polarzen/llm-deployment-lab/pull/52) 从 `codex/phase-40-tp-pp-ep` 指向 `codex/phase-39-tensor-expert`。受测头 `0e41e82` 的 [CI #235](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52689789802) 使用 GitHub 测试合并引用 `e87a26726fdf88dfbc04bb9aad3a287c04b62476`。Ubuntu 和调度专项首轮通过，Windows 全量同头复测通过。两份 ZIP 均核对 SHA-256、CRC、49 份 TE、15 份 TR 及清单。

- [Windows 全量 #18217570337](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52689789802/artifacts/18217570337) 采用复测工件。
- [Windows 调度专项 #18214699435](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52689789802/artifacts/18214699435) 采用首轮工件。两份自动报告、11 张截图、受测构建与 529,785 B 的 v20 保存件核对通过。进程 5828 和 7792 正常退出，两条复算一致，降版恢复原字节。

归档头的提交、测试合并引用、[三项检查](https://github.com/Polarzen/llm-deployment-lab/pull/52/checks)与两份新工件按实际运行写入 [PR #52](https://github.com/Polarzen/llm-deployment-lab/pull/52)。保留草稿，不改投主线。
