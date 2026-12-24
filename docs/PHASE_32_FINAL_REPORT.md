# Phase 32 · 最终交付报告（候选）

本地验收：应用候选 f4f572f 通过真实 Windows 系统125%与微软拼音，后续仅增加验证脚本、测试及证据。最终状态以 [草稿 PR #37](https://github.com/Polarzen/llm-deployment-lab/pull/37) 的最新 CI 及交付说明为准；以下保留历史候选记录。
当前结论 PARTIAL。基线 c54fe0b，Phase31 PR #36 已合并且主线 CI 3/3。分支 codex/phase-32-pipeline-parallelism。本阶段实现跨主机层表、逐卡共同准入、激活缓冲、串行/流水线依赖、链路与故障事件、工程 v12 及历史复算。手动和最终 CI 证据待归档；详见测试报告。不自动合并，不自动开始下一阶段。

## 正确性与用户路径
由 C06 完整副本失败开始，进入流水线调度，按连续层表分段，两边各驻留 4,000,000,000 B；PP01 34 步、PP02 68/50、PP10 8,560,640 步。对照列使用同源冻结事实。输入法、真实缩放、原生保存和最终回归独立记录。所有结果是离线整数与条件性估算，不代表真实硬件。工程 v12 保留旧历史及单机工具。

## 11:18 最终应用版本实测与补充回归

- 最终应用候选 f4f572f7c5c6da94dffaa93dc88714df3d7958e0，PID16688 exit 0：411/411 check、编译、18项 Windows 自动实窗、真实 Win32 原生 41704→54112。
- 用户配合真实系统 125%：PID47772 / Electron48684 exit 0，1039×759 DIP（目标1040×760），系统/DPR 1.25、页面 100%、无强制设备比例、无横向溢出，18项全部通过。
- 真微软拼音：PID48832 exit 0，真实生产进程 44340→55648；可信 compositionstart、组合 Enter（Process/229）、insertCompositionText 实验、Tab、无意外触发并显式收录，四个状态 osImeTested/imeCompositionEnterObserved/imeNoAccidentalAction/pass 全 true，独立 Node 校验。证据 [f4f572f](evidence/phase32/f4f572f/)。
- 此后仅补测试/验收脚本、文档/证据，应用代码不变。额外五项独立领域测试覆盖 RAM/未知及已知存储、静态压力一次扣减、GPU unavailable、vLLM 247808 B、拒绝原子性、非法引用及总输出、晚故障和非末轮反馈截断。416/416 check PASS PID14756；新增18→20项自动实窗含删除最后配置/记录回旧格式、A/B 切换中取消旧回调，PID55268/Electron52688 PASS；新增实际键盘方向键、Win32 PP09 双记录各自复核并另存，13536→37016 PID48752 PASS。最后测试-only提交重新跑CI。
- PR [#37](https://github.com/Polarzen/llm-deployment-lab/pull/37)，最终远端检查以其最新提交的 Windows/Ubuntu/Windows调度三项终态为准；候选旧CI 9da58f9 的 Windows 两项失败、实际本地复现初始化误脏，1a60333 修复后 Phase29–32 原生都通过。

## 11:39 独立合并前审查修复

审查 30c9a67（最终 CI 51499365425 三项成功）后复现 P32-26 文件边界：PP01 冻结输入实际时钟上界 34，而历史观察方向结束步 10000 被宽泛产品上界接受。修复：readExpected 使用 pipelineTiming(source).bound，拒绝终态为空、未知观察事件、重复观察泳道、超过本次方向载荷及计算区间非零字节。合法范围内的观察结束步 17→18 仍可打开并在独立复算中定位差异。新增回归断言；PID7528 417/417 check、PP01–PP10/MAX 参考工程全部通过。应用计算与实窗交互逻辑不变；真实125%和微软拼音已在 f4f572f 归档，本次重新验证历史读取、GUI及原生重启，并等待最终修复 CI。第一版失败 CI 51497458097 的旧窗口报错为 Render frame was disposed before the request completed 和 Production window did not reach reopened active B；初始化误脏修复后 1a60333、f4f572f、30c9a67 三轮 CI 全通过。合并只在最新审查修复终态 CI通过后执行。
