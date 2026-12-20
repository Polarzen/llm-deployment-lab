# Phase 26 · 测试索引（进行中）

环境：Linux、Node 24.24.0、npm 11.21.3，使用项目锁定依赖。下表只有列明的自动测试证据，未标通过的组合不得提升为整个 P0 通过。[提交 3b6a1ef 的 Windows 调度工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50457466880/artifacts/17297486704) 已下载核对：常规入口进程 7488 与 3592，原生文件 39,341 UTF-8 B，四条重开复算右侧终点 4／5／7／9。打开未复核，不恢复当前队列，原件未变；合法 1 B 差异显示 8,000,442,369 → 8,000,442,368 B，重复键失败保留原复核。实窗脚本以 Tab、Shift+Tab、Enter、Space 和 Escape 完成比较、收录、打开列表、复算和取消载入。外窗 DIP 为 1380×900、1040×760 和 960×680；其中 1040×760 另做页面 125% 缩放，Windows 显示缩放均为 100%。302 项本地检查中的测试全部通过。该提交的 Ubuntu 和 Windows 调度作业通过；Windows 全量首次在既有修复场景的重启焦点步骤失败，不能计为通过。

[Windows 归档生命周期工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50459617513/artifacts/17298442275)（18b5b4e）：PID 972 → 1552，43,566 B；恢复 B 后历史仍算到第 9 步；带轨迹文件独立重放一致（7 事件、9 动作），不带轨迹文件仍可复算；改名、取消删除和删空回 v6 通过。此提交 Ubuntu 与 Windows 调度通过；Windows 全量卡在旧版 Phase 11 第二次打开分析的展开按钮。

[提交 f417df1 的全绿 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50465086190) 覆盖 Ubuntu、Windows 全量、Windows 调度。已下载核对[同提交 Windows 工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50465086190/artifacts/17300761445)：独立进程 7092 → 9136，43,566 B，四条右侧终点 4／5／7／9。三个窗口尺寸与页面 125% 检查通过；工件明确系统缩放为 100%，未验证系统中文输入法。

[提交 7dd23f2 的三项 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50470409682) 均通过。已下载核对[原生 Windows 工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50470409682/artifacts/17303076313)：PID 904 → 4944，合法差异工程另存再次打开为未复核，实算仍命中同一 1 B 路径，原件未变。

[提交 1e703cd 的三项 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50473193769) 均通过。已下载核对[原生 Windows 工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50473193769/artifacts/17304001962)：重复请求 ID、超界 T、非法观察点侧别、不支持的规则和基础版本均独立被拒；原工作区、记录、待保存状态、活动场景、上一次复核和磁盘原件均保持。

[提交 da7bc62 的 Windows 调度工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50476107419/artifacts/17304744527) 已下载核对：到达步、同到达行序、命中和观察点均各自定位差异，路径分别为 `expected.left.summary.totalQueue`、`expected.left.requests[1].start`、`expected.right.reuse.lookups[1].hit`、`expected.checkpoint.written`。四个工件内实际值分别为 1 → 0、6 → 5、5 → 4、4 → 3。Ubuntu 和 Windows 调度通过；Windows 全量首次在旧版 Phase 11 第 6 行选择处失败，已重跑失败作业。

[提交 e579af2 的 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50478651584) 中，Windows 全量和 Ubuntu 均通过；Windows 调度到达实际关窗步骤，但原生自动化未定位到警告框，未计通过。前序归档断言均已执行，包括额外三种坏档、原生打开恰好 1 MiB 和拒绝多 1 B；本次将归档证据单独落盘，再验证关窗。上一提交的 Windows 全量重跑通过。

[提交 03797d9 的 Windows 工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50481573282/artifacts/17307241941) 已下载核对：8 类坏档原生拒绝，1,048,576 B 工程能打开并复算，1,048,577 B 拒绝并保留当前复核及原件。Windows 全量、Ubuntu 通过；专项关窗步骤观察到本机模态窗口，未确认「继续编辑」。

[提交 24e14f8 的 Windows 日志](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50484108865/job/155772318822) 只找到通用 Electron 的 OK / Cancel；它不能作为项目提示通过的证据。窗口不再依赖 Chromium 的离页提示：受信主框架只同步一个未保存标志，未改动时正常关闭，有改动时由应用显示明确的「继续编辑 / 退出并放弃」。独立重启先确认落盘已清除未保存状态；真实未保存关窗使用按进程和窗口标题核验的原生关闭事件，结果以最新 Windows 工件为准。

[提交 dc60cae 的真实 Windows 工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50485794585/artifacts/17309351003) 已下载核对：独立进程 PID 5780 → 3468；未保存时触发窗口关闭，选择「继续编辑」保留改名、工作台与磁盘原件。Windows 调度和 Ubuntu 通过；全量 Windows 仅因旧冒烟测试断言工程文件接口恰好含 open/save 而失败。关窗标志已单独隔离为只接受布尔值的接口，工程文件接口维持原状，等待新提交的全量回归。

[提交 031d1c1 的最终状态 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50487117152) 已核对 Ubuntu 全量、Windows 全量和 Windows 调度专项均通过。[同提交工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50487117152/artifacts/17309730734) 已下载并核对 SHA-256：`e97cca5c2ea68be81eb4f6c0fabdeab132b1ba038b62b3d7c23fca9355a361e9`。常规入口独立进程 PID 8864 → 5272，原生未保存关窗选择继续编辑后保留原件。拒写测试仅控制选址，使用实际 Windows 文件系统和生产 IPC，确认原件、当次复核及待保存改动保留，并清理临时文件；延迟保存回调只写入之前的快照，异步期间的新改名仍显示待保存。工件仍只覆盖 100% 系统缩放、125% 页面缩放和直接插入中文文本，未覆盖系统级 125% 或真实中文输入法。

[提交 8851fa2 的 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50488873675)：Ubuntu 通过；Windows 调度脚本在模拟迟到的选址时让 Electron 返回了函数，触发结构化克隆错误；Windows 全量的 Phase 11 独立进程在 320 MiB 预览按钮未进入可点击区域时失败。这两项均不能计为通过。后续修正版让脚本返回可克隆的结果，并对 Phase 11 独立进程使用真实键盘激活同一按钮，保留首次进程的指针覆盖以及相同的计算断言；另补充确认载入只替换实验输入、不自动计算、不改来源和历史的实窗断言。修正版仍须核对同提交 Windows 作业和工件。

[提交 a70998d 的 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50490012385)：Ubuntu 成功；Windows 专项的原生重启步骤完成，布局脚本新增的空白请求因 1 Token 小于实验前缀而被正确拒绝，尚未到达确认载入步骤。改用删除已有请求构造合法的三行临时队列，检查恢复原四行，不改变产品规则。Windows 全量的独立灵敏度步骤失败，待精确日志和重跑；指针测试仅在元素确实获得命中时发送原生输入，元素重排后重新滚动到可见区域。

[提交 ef434f5 的三项 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50490586039) 已核对全部通过；[对应实窗工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50490586039/artifacts/17309839840) 核对 SHA-256 `ddc4a0f3ed18c5e668885265e2ecdd261b48acb8561a3ca73cf82c9266eb57a2`。确认载入只替换临时实验输入，切换场景后迟到的打开结果不会覆盖当前场景；独立 PID 700 → 8176 重开四条记录并定位 1 B 差异。该工件的系统缩放为 100%，且没有采用真实中文输入法。

## 当前验收基线：`3ee1e18`

[实际 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50590408098) 已终态：Ubuntu、Windows 全量、Windows 调度三项均通过。Windows 全量实际执行并通过 Phase 11 指针操作及独立进程回归、Phase 24／25 原生保存与重开。[Windows 调度日志](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50590408098/job/156102907303) 记录常规入口原生文件与独立重启通过（末次 PID 1820）、页面布局与键盘脚本通过、Windows 实际文件系统拒写后保护原件；[调度工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50590408098/artifacts/17350809225) 和[全量桌面工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50590408098/artifacts/17351454454) 属于同一提交。本条核对的是 GitHub 作业、日志和工件元数据。

- P26-02／21／23：同次 Windows 默认布局流程已实际通过临时前缀变更后禁止收录旧结果、重命名 Escape／取消／提交后的焦点返回，以及正式前缀 384 不被临时输入或载入覆盖。未覆盖的行／预算／来源组合和预检失败仍分别留验。
- P26-16／19／20／22／28：调度专项运行实际原生保存与重开、双方案的 C 准入与完成步、合法 1 B 差异、坏档保留、替换及关闭取消；证据见脚本与上述作业，不能替代未纳入脚本的跨路径组合。
- P26-27：较早本机验证在真实系统 150% 下使用微软拼音输入「实验」，并实际重启验证保留；该证据不是当前提交，也不是 125% 矩阵。另一次本机 125% 测得 1040×762 DIP，距 1040×760 DIP 标准差 2 DIP，不能计为通过。CI 的页面缩放不等于系统缩放。
- 本地实窗补验：使用含 `d93cd3f` 的检出和已构建的桌面。记录初始系统缩放。在 Windows 显示设置选 100%，在 PowerShell 设置 `$env:LLMLAB_P26_WINDOWS_SCALE='100'`，运行 `npm.cmd run desktop:smoke:reproduction`；改为系统 125%，把同一变量设为 `'125'` 再运行。脚本核验实际显示器缩放、页面 100% 和精确外窗 DIP。每轮保存 `dist/desktop-smoke/system-100` 或 `system-125` 的 JSON 与截图，另录实际中文输入法及键盘链路。完成后还原系统缩放并删除环境变量。
- 进入审查前，仍须核对上述实窗条件，并为 P26-04 增删复制、P26-10 两正式前缀、P26-12 的 S=0 与 P26-13 的 T=5 独立重启、P26-14 三时点和 P26-24 同名工程隔离补齐定向证据。其他组合按下表逐项复核。最终交付仍为 PARTIAL，不能以 CI 全绿代替全部 P0。

|P0|当前证据|未验证部分|
|---|---|---|
|01|Windows 独立进程打开旧版无记录；删空后原生保存为 v6|见工件|
|02|来源版本与临时输入更改使比较失效|真实窗口输入路径|
|03|0/1/32/33 行及重复 ID，严格输入校验|非法组合完整清单|
|04|同到达顺序变化、完成总步相同仍检查逐行|Windows 手工增删|
|05|两引擎、GQA 与 MLA、目录精确修订、自定义模型均完成独立来源重建|显式 GPU / 模型绑定切换的完整矩阵|
|06|有效预算少 1 B；已知／未知文件字节独立核验，合法目录几何不被误拒绝|完整预留、占用及文件矩阵|
|07|原迁移回归和 v6 落盘|v1–v6 独立夹具索引|
|08|三个视角同存、独立进程重开四条记录并复算、删除至空|见工件|
|09|带／不带轨迹均能原生往返复算；带轨迹独立重放一致|参见工件|
|10|前缀 0/384 的 A/B 复制回归|Windows 真实操作|
|11|v7 基础 v6，v4 计划三点执行和 v4 报告复读|旧计划文件的组合索引|
|12|固定 / 连续 6 / 4|S=0 重启证据|
|13|7/5、不可用侧及预算门槛|T=5 和完整重启证据|
|14|领域观察点、长例坐标|实窗三时点|
|15|冷/暖输入 18/10，完成 10/7|原生窗口与重启|
|16|有效预算 8,000,442,367 B 时 C 准入 7、完结 9，原生窗口重启验证完结 9|3ee1e18 的调度专项执行并通过两条记录 C 准入、完成断言|
|17|vLLM S=15/16/17 的 v7 往返，命中 0/16/16，完成 9/7/7|Windows 的引擎切换对照|
|18|继承调度拒绝回归|v7 空值完整取证|
|19|实窗定位总需求 1 B 差异，工件包含精确字节；原生另存、重开及同一差异复核已通过|四个独立领域断言及原生变体验证见上述工件|
|20|工程校验拒绝坏文件；原生打开重复键文件后旧复核保留|8 类拒绝和状态保留均见 03797d9 工件|
|21|已核对名称边界、原生改名、取消删除、确认后删空及回写 v6|3ee1e18 实窗通过 Escape、取消和确认重命名后的焦点返回|
|22|原生取消另存后仍提示未保存；已有关闭确认实现|真实关窗、实际文件系统拒写、延迟保存均已核对；完整替换矩阵待补|
|23|取消后焦点及现有比较保留已实窗核对|确认载入及需显式重跑已在 ef434f5 实窗验证；正式前缀与临时输入分离矩阵待核|
|24|场景切换保留工程记录实现|场景切换后迟到打开回调已在 ef434f5 实窗验证；同名工作区完整矩阵待核|
|25|8/9 条、上限及 +1 B、20,480 和 282,560、紧凑证据|原生打开的字节边界及 Windows 写入失败保护已核实；8/9 条为领域与工程证据|
|26|严格子集和文件边界；无新增通用 IPC|关窗警告及受控选址后的实际拒写已实窗核实|
|27|Windows 真实窗口尺寸、125% 页面缩放、连续键盘导航及焦点返回已下载核实|系统级 100%／125% 精确矩阵待补；真实微软拼音已有较早 150% 单例，不替代矩阵|
|28|提交 7dd23f2 的 Windows 常规入口原生往返与独立重启通过，PID 和输出见上|031d1c1 已复验；交付提交须重核|
|29|7dd23f2 的 Windows 全量、原生路径及 Ubuntu 回归均通过|031d1c1 已复验；交付提交须重核|
|30|任务书、示例、说明和报告|最终提交工件、完整 P0 和双平台 CI|
