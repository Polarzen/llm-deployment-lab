# Phase 13 · 测试记录

## 版本与范围

- Polarzen 上的 Windows、Node 24.16.0、Electron 45.7.0。独立工作树，分支 codex/phase-13-deployment-diagnosis。基线 6aa48e9ed2379e46f8528740a97488eff6145e4e 与 Phase 12 PR #15 的最终 head 共享树 e474e36f67269bfe8ca677226bdf136e71364dc9。[基线 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49693432013) 双平台成功。原工作树的独立任务书保留。未找到适用 AGENTS.md，执行 CONTRIBUTING.md。
- 安装使用锁文件与 npm ci --ignore-scripts --no-audit --no-fund，然后 node node_modules/electron/install.js。未改变依赖或锁文件。核心 TypeScript 和示例为 ESM，桌面打包走原 esbuild，窗口脚本沿用 CommonJS。tsconfig 只覆盖核心、示例和测试，桌面以实际构建和 Electron 操作验证。
- 基线用 WorkspaceShell 复现 8192 显存不足、4096 显存压力、0 GPU 层与 4 GiB RAM 不足及断开 LOADS。分别观察 GPU 需求 9,073,741,824 B、压力后可用 8,522,825,728 B、RAM 需求 8,536,870,912 B、缺线 revision 17 → 17。三组失败均无新增分配。

## 本地执行

|入口|结果|
|---|---|
|npm run check|最终 190 通过，0 失败、0 跳过、0 取消。原 177 项保留，增加 13 项部署诊断测试。|
|npm run example 与 example:phase3/4/5/7/8/9/10/11/12/13|11 个均退出 0。每个编号独立运行。|
|npm run desktop:build、npm run desktop|生产包启动成功。只为检查窗口开启 Windows 可访问性和独立用户数据目录。通过 UI Automation 修改上下文、应用、Run、定位 GPU、改容量、应用、Run、展开对照、Stop。检查实际可访问性树所得的原始数字与下表一致。|
|desktop:smoke 与 restart|主工作区、旧配置、故障、A/B、重放、文件错误、批量与重启通过。负面用例打印预期的文件拒绝。|
|desktop:smoke:review、sampling、adapter、sequence、transition、sensitivity、capacity 及各自 -restart|14 个全部通过。容量隔离前后工程均为 46,036 B，直接读取未写入文本和选区，按钮禁用状态依次为 false / true / true。|
|desktop:smoke:diagnosis 与 diagnosis-restart|两次通过。正常进程 3912，独立重启 77068。窗口 1040×760 DIP，缩放 1.25，文档宽和滚动宽均为 821 CSS px。每轮 4,979 B 工程前后相等。|
|git diff --check|通过。Windows Git 提示检出时行尾转换。|

两份本地业务 JSON 的 SHA-256 均为 `c32c4286385b55aaa898b88885f12a53abf73f2bd238fd836aa9d6b18193d160`。原始进程 JSON 保留窗口、时间、PID、角色到 UUID、实际边和 owner，归一化时将边 ID 映射为类型及有向端点，按本轮校验过的设备角色替换 UUID。未按设备名去重。时间和 PID 不进入跨进程相等断言。

|账目（B）|8 GiB · failed|12 GiB · ready|Stop 后|
|---|---:|---:|---|
|权重 / KV|8,000,000,000 / 1,073,741,824|8,000,000,000 / 1,073,741,824|历史保留|
|需求|9,073,741,824|9,073,741,824|未重新检查|
|检查可用|8,589,934,592|12,884,901,888|当前可用 12,884,901,888|
|预算差|−483,807,232|+3,811,160,064|不回写历史|
|本轮新增|0|9,073,741,824|当前引擎分配 0|

## 失败与复测

- 范围外第 1 行微批为 0 时，基线抛出 nodes[1].microBatch，null 则得到两项门槛。最初直接截两行破坏七行上下文，随后又触及 Phase 11 的严格输入断言。改为保留合法全序列上下文，容量草稿遇到非法行才独立校验选中区间。Phase 11 对完整草稿依然严格，两个回归各复测通过。
- 容量脚本两次未能聚焦折叠的虚拟草稿，改为先明确展开并等待打开状态。未知存储样本初次误用 32 层，改成模型支持的 28 层。修正测试类型缩窄后 typecheck 通过。
- 诊断窗口调试定位了多次未通过的运行。涉及折叠控件、Windows 高 DPI 边界取整、标题抢先命中、目标触边、Tab 竞态和对照开关。改为确定 DIP 原点、基于实际节点范围居中、等待真实焦点变化、显式对照按钮。未用固定等待代替目标断言。生产窗口通过 ExpandCollapse 模式打开对照。
- 本地汇总脚本首次继承 PowerShell 的停止模式，Biome 的提示写入 stderr 后中断，改按 npm 退出码记录并重跑全套。最终完整批次 31 个脚本入口退出 0（check、11 个示例、构建、18 个窗口），之后增加三项隔离与一致性测试并复跑核心。开发过程的失败未计为最终通过。

## 远端复核

[ad24ac1 的复测](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49724714544) 中 Ubuntu 成功，Windows 在点击「清除筛选」前失败一次，故后续重启和上传未执行。诊断日志显示旧的 requestAnimationFrame 在筛选变化后把焦点移到事件标题。改为随选择提交同步聚焦，并断言隐藏提示、反查后的实际焦点及清除筛选后的六条事件。修复后的双平台终态及证据包以 PR 最新提交为准。

[功能提交 71f3faa 的 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49723984952) 在 Windows 和 Ubuntu 均成功，[首轮窗口证据](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49723984952/artifacts/16965098933)。该轮 187 项测试。增加三项核心测试及验收文档后，最终 SHA、最新运行、证据包和审查状态以 [PR #16](https://github.com/Polarzen/llm-deployment-lab/pull/16) 对应 head 为准，避免因报告自引用不断生成新提交。Ubuntu 仅验证核心和示例，未测试 Linux 图形窗口、macOS、真实模型、硬件、性能或外部服务。
