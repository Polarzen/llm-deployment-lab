# Windows 工作台导航冒烟回归修复

- 基线：main `dbd781f66200629ac6c553f22b5b97fd5eefadcd`（Phase 36 与教学 PR 已合入）。
- 失败：[主线 CI 52036955187 第一次](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52036955187/attempts/1) 中 `desktop:smoke:capacity-restart` 的真实 Electron 窗口，P12_WINDOW_READY 后报 `Could not navigate to workbench-tools`（共享导航辅助函数）；Windows 专项及 Ubuntu 成功，相同提交第二次全量成功。
- 旧辅助函数先设置 DOM 焦点，再获取 WebContents 焦点，未核对原生窗口、WebContents、document 与按钮焦点是否就绪，就发送 Space。新增确定性延迟焦点夹具在旧函数上复现同一报错。CI 历史日志没有采集故障瞬间操作系统焦点，故此为能稳定复现该异常的时序缺陷，不将历史一次失败的瞬间焦点状态描述为已测量事实。

## 修复边界

使用 Electron 的 BrowserWindow.fromWebContents 取得所属窗口，依序请求窗口及 WebContents 焦点；等待原生和文档焦点、按钮可交互并确认为 activeElement，之后才通过 sendInputEvent 发送一次 Space 按下与抬起。以有界状态等待确认真实面板存在且打开；如果条件不满足，失败并输出实际状态。已打开时不重复操作。不得用 DOM click、直接改变 hidden 或重新发送已交付的键盘输入来绕过验收。

只修改测试导航辅助函数、对应测试及 npm test 入口。产品渲染器、资源与仿真逻辑、已有功能断言、离线安全边界、教学内容均保持不变。

## 2026-12-27 本地验证

- 旧函数：新增迟到焦点测试失败，报错与 CI 一致。
- 最终函数：迟到焦点、已打开不重复输入、已交付但面板未打开必须失败且不重复输入，3/3。
- `npm run check`：类型检查、Biome 与 572/572（原有569项及新增3项）通过。
- Windows 真实 Electron：Phase 12 原生初次与独立重启先通过一次，再连续执行 5 对（10 个进程）均通过；既有报表复核、采样、Adapter、序列、切换、敏感性、架构测试各运行初次与独立重启，共14次，完整桌面烟测1次。最终同一修复版本的重复矩阵25/25；此前单独首轮不重复计入25。
- 所有判断均由脚本真实退出码与原有断言决定，未添加跳过。CI 终态以本修复 PR 的最新提交为准。

## Phase 42 联合搜索导航验收

从「实验工具 → 专家并行 → TP+PP+EP 混合推理 → 联合搜索」走原生窗口的可交互路径。运行 JW12 后用键盘检查矩阵首末格 (1,1)、(15,8)，从 (8,8) 进入 H 第 8 位置第 16 层的追踪，返回后核查列、坐标、筛选、滚动和焦点。冒烟与真人验证分别记录窗口和输入来源。真实系统 125%、页面 100% 时，依次查看 JW01 四格、JW04 容量临界、JW01 的 1,744 B 推荐和 JW12 末交付，前台各按一次 F8 并松开。微软拼音「联合实验」另起一次真人验收，完成候选取消、上屏及收录后，用独立进程重开并复算。[JW12 操作](PHASE_42_EXPERIMENTS.md#jw12--最大规模) · [Phase 42 验收要求](roadmap/PHASE_42_GOAL.zh-CN.md)
