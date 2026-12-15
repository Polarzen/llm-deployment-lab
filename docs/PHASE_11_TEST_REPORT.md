# Phase 11 测试报告

## 环境与命令

核实 PR #13 已合并，Windows/Ubuntu 主线 CI 49568912388 成功，从 main 78536b9ff6160d727ce4c6503b790c5314039f8f 独立建工作树。本地 Windows Node 24.16.0、npm 11.13.0、Electron 45.7.0，使用原锁文件。Ubuntu 远端只执行核心和离线示例，不宣称 Linux GUI 验收。基础阶段本地 153 项通过，零失败零跳过；8 个旧示例、构建、配置序列与切换四个正常/独立重启入口均成功。

- `npm.cmd ci --ignore-scripts --no-audit --no-fund`、`node node_modules/electron/install.js` 按原固定依赖准备，不改系统安全设置。
- `npm.cmd run check` 执行 TypeScript、Biome 与 Node 测试；`npm.cmd run example` 和 `example:phase3/4/5/7/8/9/10/11` 执行 9 个离线例程。
- Windows 执行 `desktop:build` 与 GOAL 中 14 条窗口入口；`npm.cmd run desktop` 使用生产入口验证，不注入预期值。
- 相同隔离资料下启动独立 Electron 进程，验证不恢复临时分析；正常与重启两份 JSON 和前置回归两份可见 JSON 分别比较完整确定性字段。正常窗口验证 1040×760 DIP、125% 缩放、可见焦点及 A/B 工作区保存字节。
- 精确整数阈值由独立常数推导，再用物理未修改的 Phase 10 参考实现按点交叉核验。不得用一次新分析的输出作为它自己的期望值。图表百分比只用于显示；字节、正负和位置通过可见 DOM 读取，再与原计算核对。

## 已处置的验证问题

- 首轮独立测试误认为相邻分析应裁剪 `sequence`，后修正参考：完整旧序列元数据不变，只对两端点与切换的路径账单做原编号对照。
- 首轮窗口将 CSSOM 序列化前后的百分比直接以过紧容差比较，导致已正确的整数比例被判失败；用独立计算的比例通过同一 CSSOM 序列化再精确比较，并同时检查可见整数区间。此问题不影响字节计算。
- 真实鼠标用例使焦点回到窄窗时处在鼠标模式；通过 Tab / Shift+Tab 恢复键盘模式，仍严格要求可见焦点。重复新开面板、范围切换和键鼠改值时等待真实渲染提交，再断言所选范围、未知状态和草稿。最终本机两轮新窗口与独立重启均通过。远端初轮 Windows 在旧切换测试恢复动作后读到尚未提交的行数；改为先等待实际渲染达到期望，再用同一断言及焦点、切换和重算证据核对，未放宽验收。旧 12 条入口保留。生产窗口对展开型按钮使用原生 ExpandCollapse 模式，不注入状态。

## 可复核结果

本机 166 项核心通过，0 失败、0 跳过。独立只读复核使用另一份已锁定 Phase 10 源与 13 项新增测试，并对 40 组配置的 295 个点交叉检查。范围、精确/下界峰值、排序和预算状态一致。

- 两个 Phase 11 JSON 字节一致，SHA-256 `220780504447cc3ca795a50c33f9b98a26c8abda4ab2358e0ae564dc36bddaa4`。
- 两个加强的 Phase 10 可见证据 JSON 字节一致，SHA-256 `d82a34bbbd639f49df7ad36601d1119f3ec5f5753fc5402bcaf4619fc2adf8c3`。
- p11-full-path.png、p11-adjacent-intervals.png、p11-threshold.png、p11-unknown.png、p11-narrow-keyboard.png、p11-returned.png 分别记录整条路径、局部区间、首超账单、未知、窄窗键盘和返回。生产命令的真实 Windows 窗口验证通过：完整路径从 0 MiB 确定已超、原 5→6、两个可行阈值、320 MiB 预览、关闭和返回均从可访问控件验证。最终 CI 与 Windows 归档见草稿 PR。

详见[20 项验收索引](PHASE_11_EXPERIMENTS.md)。远端以[草稿 PR #14](https://github.com/Polarzen/llm-deployment-lab/pull/14) 所记确切最终提交和双平台 CI 实际终态为准。
