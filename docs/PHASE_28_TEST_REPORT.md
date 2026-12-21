# Phase 28 · 验收记录

## 手动拼音与证据索引

[手动输入记录](evidence/phase28/manual-ime-2f92b13.json)对应 `2f92b138ee8fabaeffc579c705a7c262d328fd78`。在 Windows 正常启动的 Electron 保存实验表单，用户用微软拼音输入 shiyan，选中“实验”并按一次 Tab。监听器只观察名称框，没有注入按键、粘贴文字或伪造组合事件。组合开始、更新到 shi'yan 和“实验”、最终 insertCompositionText、Tab 的 isTrusted 均为 true。compositionend 的值是“实验”，isTrusted 为 false，故不声称全部事件可信。焦点移至“随记录保留当前观察点”。控件点击及原生文件对话框由测试自动化操作。v9 文件内名称精确为“实验”，记录右侧 B、g1、t=0。同进程重新打开，按该名称选中记录，复算显示“已复核一致”。独立进程交接和连续键盘操作另见前轮证据。

下表按[任务书](roadmap/PHASE_28_GOAL.zh-CN.md)与[十组算例](PHASE_28_EXPERIMENTS.md)索引到下方逐项矩阵。交叉引用表示有相关证据，各操作的实测范围以原记录为准。

|任务|算例与矩阵|可核查内容|
|---|---|---|
|01 来源|Q04、Q08、Q09 · P28-01–05|单卡回归、异常准入、层序、权重与预算，见准入补测|
|02 共同准入|Q01–Q03 · P28-06–12|整数拆分、逐步 FIFO、边界和并列阻塞，见 [业务数据](evidence/phase28/19dd42f/business.json)及 [测试](../tests/gpu-sharding.test.ts)|
|03 三类对照|Q05–Q07、Q09 · P28-13–19|工作预算、KV 三时点、命中、页与长轴，见 [窗口数据](evidence/phase28/19dd42f/p28-layout.json)|
|04 工作台|Q02、Q08 · P28-20–21、28|定位、回焦、账本隔离、四组窗口和手动输入|
|05 复现|Q10 · P28-22–26|[合成文件](evidence/phase28/19dd42f/samples)、按卡抵消、预检与历史复算|
|06 回归|Q01–Q10 · P28-01、26–27|[332 项测试与 24 个示例](evidence/phase28/checks-c8a569f.txt)、[桌面退出码](evidence/phase28/19dd42f/desktop.txt)|
|07 交付|Q10 · P28-28–30|手动输入、[独立进程重启](evidence/phase28/19dd42f/p28-native.json)、[草稿 PR #33](https://github.com/Polarzen/llm-deployment-lab/pull/33)|

证据限制：P28-09 的 S=381 恰满有原生记录，G1 增加 1 B 再改施于 G0 的完整切换仅核实到工作区。P28-25 的改稿失效有窗口记录，不能由此推断所有目标修订变更均已实窗复测。P28-30 的 Ubuntu 公共检查、Windows 完整桌面与调度专项在 2f92b13 均通过，证据提交后的检查和工件需按新 SHA 核对。

## 准入补测

提交 `c8a569f573b16b234b7c2e98abbbd9cb711b42ae` 的 [Windows 窗口记录](evidence/phase28/admission-c8a569f.json)和[回归退出码](evidence/phase28/checks-c8a569f.txt)分别保存。执行 `$env:P28_SHA=git rev-parse HEAD` 和 `npm.cmd run desktop:smoke:admission`。测试构建仅替换初始参考工作区工厂，通过工作区动作准备输入，加载完整工作台渲染器。Electron 窗口可见且禁止聚焦，脚本点击控件。不使用系统按键，不计入正常入口键盘、拼音或独立重启。

- P28-02 覆盖双卡 llama.cpp 16 + 15 层部分卸载、空闲引擎在 g1 残留 23 B、暂停中的双卡部署、全层 llama.cpp 和未应用方案。五项均显示具体原因、禁用比较、可定位部署设置，操作前后工作区快照完全一致。最初运行中的部署自动推进使来源失效，复测使用暂停状态固定修订。
- SGLang 自身不允许应用 31/32 层。工作区测试确认错误配置被拒，旧的 32 层设置保留。残留分配通过 ALLOCATE 构造，调度拒绝后由 RELEASE 释放才能恢复。空闲时 Stop 不释放残留，提示已改为打开无残留工程或加载参考实验。
- 本轮重新执行类型检查、Biome、332 项测试、桌面构建和 24 个示例。相对 19dd42f，产品变更仅在调度来源的拒绝原因。此前的布局、正常入口和重启结果保留原 SHA。完整桌面、调度专项及 Ubuntu 公共作业仍需在最终候选运行，不能用本地补测替代。

## 19dd42f 复验（历史记录）

本轮测试提交为 `19dd42f45077191c97b9834164e49f7ba9924434`。旧证据保留原版本。详见[公共检查和 24 个示例](evidence/phase28/19dd42f/checks.txt)、[业务结果](evidence/phase28/19dd42f/business.json)、[窗口记录](evidence/phase28/19dd42f/p28-layout.json)和[正常入口键盘记录](evidence/phase28/19dd42f/p28-keyboard-60440.json)。

- P28-02 实窗打开 offline、detached、disabled，重新读取后分别提示 g1 不可用、未连接、已禁用，比较按钮不可用。其余异常仍按下表标注。
- P28-20、25 在四种窗口条件复测布局。左侧定位后返回原按钮，保存表单观察侧仍为左。另以同名设备和异构预算测试，g1 从第 2 位 10 层 4294967296 B 变为第 3 位 11 层 4293918720 B。原 g2 和新增 g3 分列，历史保留 g2 且无设备定位按钮。预检后修改 S 为 381，旧确认被拒绝，S 保留，焦点返回载入按钮。
- P28-28 运行 `$env:P28_SHA=git rev-parse HEAD`、`npm.cmd run desktop:build`、`npm.cmd run example:phase28` 和 `node desktop/prefix-production-smoke.cjs --p28-keyboard`。Electron 正常入口用 CDP 键盘事件操作，Win32 文件对话框由自动化填路径。Tab 和 Shift+Tab 切换请求 B、g1、阻塞与账单，定位后回焦。数字 28 命名，收录后复算、另存并重新打开复算成功。保存的观察点为右侧 B、g1、t=0。文件路径自动化及数字命名均不计为人工拼音。
- [微软拼音未通过](evidence/phase28/19dd42f/p28-keyboard-19616.json)的测试版本为 `3463ec9f8b021d115d5ed63c0abfbe465b9724fb`。追加 `--p28-ime` 启动。出现“保存实验”时，需让该测试窗口处于前台且光标在空白实验名称框，微软拼音处于中文模式。60 秒内前台 PID 未匹配，系统按键发送数为 0。没有组合事件，不能判定中文提交和移焦通过。

[桌面退出码](evidence/phase28/19dd42f/desktop.txt)对应本轮 7 项，均为 0。Phase 26 reproduction 和 Phase 27 gpu-sharding-layout 使用 `--force-device-scale-factor=1`，另复测 scheduling、prefix、四窗口、多卡原生重启及键盘路径。[原生重启](evidence/phase28/19dd42f/p28-native.json)由进程 60396 保存，38004 只从文件重开。其他桌面任务沿用首轮结果，不计入本轮复跑。

## 首轮环境与证据

- Windows 10.0.26300.0，Node v24.16.0，npm 11.13.0，Electron 45.7.0。独立工作树从 main 46a73b24c56852d4e191474541ae37c4d729b399 创建。锁文件与基线一致。Phase 27 的既有 CI 不计作本阶段通过。
- [基线](evidence/phase28/baseline.json)记录锁文件 SHA-256、原多卡拒绝、单卡三视角、E03/E04、M08/M10。旧分片测试 13 项通过。先增加 Q01，旧版在 captureSchedulingFacts 以仅支持一张已选 GPU 拒绝。
- [业务证据](evidence/phase28/domain.json)由 `npm run example:phase28` 从真实工作区动作生成，标记代码提交 0f337fa83610d4a5d3fb318aa04842cf40f66293。包含有序来源、队列、峰值、阻塞、记录复算和正式分配前后对照。输入均为合成值。没有真实推理、GPU 探测、延迟或吞吐测量。
- 本地 `npm.cmd run check` 的类型检查、Biome 和 331 项 Node 测试通过。Biome 有非阻断提示。默认 example 及 phase16、17、18、19、20、21、22、24、26、27、28 通过。桌面代码另用 desktop:build 和 Electron 运行，tsconfig 只覆盖 src、examples 和 tests。
- [首次原生交接](evidence/phase28/native-first.json)通过常规 `npm.cmd run desktop` 启动，进程 17640 保存 83,199 B 工程并退出，58464 仅打开该文件。单卡 10 / 7、双卡恰满 10 / 7、少 1 B 11 / 9、预填充 7 / 5、批次 6 / 4。用自动化驱动真实 Win32 对话框。第一进程以合成混合工程为输入，新增批次记录；并非全部记录手工录入。

## Windows 最终专项

[回归清单](evidence/phase28/regression.json)列出 36 个按工作流顺序运行的旧桌面入口，退出码均为 0。另有原调度和 Phase 26 原生交接通过，原两项布局测试按下文的缩放条件复测通过。它们分阶段运行，不能视作最终提交 CI。以下两个新入口均在代码提交 0f337fa 上执行。

- `npm.cmd run desktop:smoke:multi-gpu-scheduling` 通过。[窗口数据](evidence/phase28/p28-layout.json)记录窗口 DIP、页面缩放、Electron 报告的显示比例及逐卡行。1380 × 900 / 100%，1040 × 760 / 100% 和 125%，960 × 680 / 100% 均使用强制设备比例 1。测试使用真实 Electron 窗口、自动化控件和模拟文件选择。Tab、Shift+Tab、Space、Escape、定位与返回、中文 insertText、历史跳转及跨布局确认均有程序断言。未验证人工中文输入法组合、纯键盘走完全部操作或其他显示器。
- `npm.cmd run desktop:smoke:multi-gpu-scheduling-restart` 调用同一 production 脚本，一次执行覆盖写入与独立重启。[原生结果](evidence/phase28/p28-native.json)记录 62160 → 33496。真实原生取消另存后文件不存在，随后保存 83,199 B，第二进程恢复 idle 和六条未复核记录，五项复算符合独立预期。损坏副本使用重复绑定，原档字节和当前记录保持。实验名称自动填入，不作为人工输入法证据。
- 窗口截图包括[四卡窄窗](evidence/phase28/p28-four-960-1.png)、[双卡同时不足](evidence/phase28/p28-tie.png)、[等待时的 1 B 缺口](evidence/phase28/p28-mixed.png)、[分块写入](evidence/phase28/p28-coverage-202752.png)。完整本地产物位于 dist/desktop-smoke/p28-*，合成样本和业务 JSON 位于 dist/phase28/。在工作流中由 windows-scheduling-evidence 上传。

## 验收矩阵

编号对应[原任务书](roadmap/PHASE_28_GOAL.zh-CN.md)。下列项目列出本地覆盖，不代替远端最终 SHA 的检查。领域断言见 [gpu-sharding.test.ts](../tests/gpu-sharding.test.ts) 与 [phase28.ts](../examples/phase28.ts)。窗口脚本见 [布局](../desktop/multi-gpu-scheduling-smoke.cjs) 和 [独立重启](../desktop/prefix-production-smoke.cjs)。

|编号|本地结果和复查线索|
|---|---|
|P28-01|显式 g1 单卡 M10 保持 12 GiB 单卡来源，旧 E03 10 / 7。原单卡调度和重启通过。|
|P28-02|2–4 卡工作区可比较。引擎忙碌和参与卡不可用受阻。部分卸载、残留分配、暂停、框架和未应用已补测，见准入补测。|
|P28-03|Q04 的 G1 18 层权重入口拒绝，17 层 8192 槽全拒绝，短行可成功。|
|P28-04|Q09 三项扣减 100 + 23 + 294,745,989 B。有效预算 4,000,221,184 B，复算后外部所有者保持 23 B。未选 g2 不可用不影响队列。|
|P28-05|Q08 三卡与四卡按绑定顺序核对，同名长卡通过 ID 定位。|
|P28-06|M07 独立累计取整与溢出，MLA 每卡 18,432 B/槽，GQA 每卡 65,536 B/槽。|
|P28-07|Q01 完成 6 / 4、等待 5 / 0、输出 8。逐步参考测试核对每步队列、活动行和账单。|
|P28-08|Q02 的 S=380 时 G1 缺 18,432 B，两侧步 8 结束，实际每卡 4,150,994,944 B。|
|P28-09|S=381 时 G1 余量 0，给 G1 加 1 B 连续侧变 8，改压 G0 恢复 4。压力切换由工作区验证。|
|P28-10|两卡不足各 18,432 B，连续侧全局与各卡阻塞均 6 步。|
|P28-11|Q03 的 B 试算差 18,376,704 B，C 不绕行。X 拒绝，队首阻塞 2 步，总等待 4。|
|P28-12|仅 X 在步 9 到达，最后边界 9，完成与峰值为空，整段侧仍适用。|
|P28-13|Q05 输入 9、解码 5、输出 8，每步分配和未用之和 4，峰值差 294,912 B。|
|P28-14|T=3 时整段不适用，分块 6。T=5 时均为 5。永久拒绝行不决定最低 T。|
|P28-15|分块 t=2 每卡已写 147,456 / 202,752 / 184,320 B。新进程重开核对 G1 写入后值。|
|P28-16|Q06 总输入 18 / 10，空闲每卡 KV 73,728 B，终点 10 / 7。|
|P28-17|Q07 仅多 1 B 时 C 等待 2 步，仍命中 4，复用侧完成由 7 到 9。|
|P28-18|vLLM 的 S=381 双行不通过。Q09 的 S=15/16/17 命中 0/16/16，空闲每卡 0/294,912/294,912 B。|
|P28-19|批次终点 20,480。分块 282,560，单、双、四卡各 66 个边界。在 20,481、282,049、终点及回跳时为 8703、8703、0、8703 槽。四卡 long.llmlab 为 36,881 B。|
|P28-20|四卡定位 g1 后通过返回来源恢复原按钮焦点。历史卡只显示，不绑定到当前同名卡。|
|P28-21|对比和复算前后正式快照、账本一致。来源修订和草稿签名保护保留。|
|P28-22|基础 6 和 8 的 v9 均重开，删多卡记录后分别返回 v7 与 v8，带轨迹时保留 v6。|
|P28-23|混存工程重开 6 条未复核记录，当前普通单卡的历史多卡可独立复算。|
|P28-24|两张卡预期峰值相反变动 1 B，仍打开，复算指出 gpu 和 required。|
|P28-25|旧 E03 与分片场景通过载入预检、取消和确认。历史与当前值单列，确认后才替换输入。|
|P28-26|8 条与 9 条、UTF-8 1 MiB 与多 1 B、错误版本、重复卡、错层数和无效观察点均有断言。|
|P28-27|普通基础 v9 绑定 v4 计划返回 ready、ready、failed 和 v4 报告，分片基础拒绝。相邻能力见桌面回归。|
|P28-28|四卡长名称窗口测试采用 Electron 强制 100% 设备比例。数字键盘路径与人工拼音分轮验证，见顶部记录。|
|P28-29|独立进程先查 idle、未复核，再按原条件复算并载入当前场景。|
|P28-30|文档、生成器和工作流已接入。已开草稿 PR #33，最终提交作业与工件待核查。|

## 失败和复测

- 参考算法最初在无新事件时重置固定批次的等待原因，少计一步。修正参考过程，保持最后一次决策直到到达或释放，再用两个框架、五档 S、两侧策略逐步比对。另修正一个最短输入小于 S 的无效测试行。
- 首次布局抓图遇到显示表面未就绪，改成等待连续绘制并有限重试。Electron sendInputEvent 只发 Enter 的按下与释放没有触发按钮，改用 Space 复测定位与返回。
- 原 Phase 26 和 27 独立布局测试在默认桌面返回 1381 × 901 DIP，严格断言预期 1380 × 900。使用 `--force-device-scale-factor=1` 复测两项通过，未修改系统设置。页面缩放 125% 与系统缩放 125% 分开记录。
