# Phase 12 · 测试报告

[实验与 P0 索引](PHASE_12_EXPERIMENTS.md) · [交付报告](PHASE_12_FINAL_REPORT.md)

## 启动基线

- 目标 `Polarzen/llm-deployment-lab`；PR #14 已合并，main `7ffdbb8efd37b4bac0434673dd7bbee563f6e480`，文件树 `fb12594f1fffe886b1235a9819e35bdd89b2ae6e`。任务书记载的基线与实际一致。独立分支从该提交建立；前一阶段工作树不修改。
- [基线 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49575834313) 核实 Windows 与 Ubuntu 都已成功。查阅贡献规范、资源架构、旧实验索引、锁文件和相关实现。Node 24.16.0，Windows 使用锁文件安装；Electron 仅用于验证。
- 基线真实窗口复现：空节点使有效 271 MiB 显示成「当前输入：未知」；非法暂存下从假设 320 MiB 键盘定位切换 6 → 7，节点选中后焦点落到 `body`。Phase 11 证据脚本的静态审查发现采集函数返回了预期字段。修复后采集实际数值、文本、路径位置和 Chromium 计算的 role/name。

## 新验证层次

- `npm run check`：类型、Biome、全核心回归。容量新增 11 个场景，固定期望独立于待测结果。覆盖 128 GiB 上界、0 预算、±1 B、未知下界、重复峰和两布局两方法。
- `npm run example:phase12`：仅 TypeScript 的离线入口；输出完整/相邻/未知、两种分配顺序的回代以及上限四态。其余九个示例保持原入口。
- `npm run desktop:smoke:capacity` 和 `npm run desktop:smoke:capacity-restart`：仅对隔离合成项目使用真实 Electron、实际鼠标键盘和 DOM/AX 观测。重启是第二个进程，使用正常运行生成的同一隔离资料目录；先查无残存草稿，再操作、采集，并对业务 JSON 做逐字节比较。进程资料另存。实际系统或 GPU 运行性能不在验证范围内。
- `npm run desktop`：生产入口与窗口证据独立于自动化 Electron 启动方式；不使用它作为远端 CI 的替代。

## 执行结果

Windows Node 24.16.0：Phase 11 基线 166/166，Phase 12 核心 177/177（失败 0、跳过 0），全部 10 个离线示例成功。Phase 12 真实窗口及独立进程重启通过。两次同工作树运行验证了 1040×760 DIP / 125% 放大、键盘定位、范围、未知、双顺序 ±1 B 回代与项目快照不变。Phase 11 证据脚本的正常及重启入口也已通过；本机完整 16 条 Windows 桌面入口已通过，审查修正后新入口再次复测。正常/重启的业务快照逐字节一致。生产入口 `npm.cmd run desktop` 已使用独立临时资料和 Windows UI Automation 打开实际窗口，独立读取完整/局部四个最小容量、首次越界和局部缺口，并观察 8,628,215,807 / 8,628,215,809 B 两个相邻点、回到诊断和双方案。

正常与独立重启运行的本机业务 JSON SHA-256 同为 `90a283644505e2b14d9cdfeef1863ab591a05a43166e922ab291ed90ab6fc1a0`；隔离项目保存前后同为 46,036 B，SHA-256 `110057be87e8ec4c04fb87ffc6f6d32302574c1d2ed6a73a4e98e0a8fd97ebec`，51 项双方案输入控件值和 3 个工作区状态标签相同。

本机复验中，Phase 9/10 的旧窄窗焦点断言曾间歇失败；保留旧入口和断言，相同代码独立重跑及远端双平台检查通过。另一次 Phase 12 本机复验确认为关闭面板后，测试未等待「新建」按钮重新出现在真实 DOM 就查找该按钮；现按可见、可用、实际焦点三个条件等待，保持所有功能断言。

首轮 GitHub Windows CI 在新窗口用例输入 271 MiB 时未观察到编辑提交，Ubuntu 与旧 Windows 桌面入口已通过。处理：先等待 320 MiB 和已知状态实际渲染，再验证真实输入的文本已选中后发送编辑事件。保留原数值/焦点断言，不延长固定睡眠。审查也补齐了下界三点回代、125% 并列和错误显示、重启前检查及编辑/重排后的实际重新计算。

最终 SHA、双平台结果及证据包以[草稿 PR #15](https://github.com/Polarzen/llm-deployment-lab/pull/15)的最新检查为准，不把未运行环境记作通过。