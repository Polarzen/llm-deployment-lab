# Phase 42 验收证据索引

[逐项记录](../../PHASE_42_TEST_REPORT.md) · [阶段报告](../../PHASE_42_FINAL_REPORT.md) · [任务书](../../roadmap/PHASE_42_GOAL.zh-CN.md) · [20 份工程及摘要](../../../examples/phase42-reference/summary.json)

## 本机自动结果

[自动验收摘要](local-automation.json) 绑定实现头 `950cb112dbe7927a340ca43815fba0e054579bab`。从实窗和原生报告提取观察值、构建、进程、工程及 16 张原图摘要。原始本机文件位于 `dist/desktop-smoke/`。远端原图和报告以各次运行的专项 ZIP 为准，均与真人证据分开。

## 自动复核

在独立工作树根目录按任务书第 13 节安装依赖。运行 `npm.cmd run check`，再依次运行 `npm.cmd run example:phase39` 至 `npm.cmd run example:phase42`。产物写入 `dist/phase39/` 至 `dist/phase42/`。每轮使用独立的受测构建及对应的报告，避免混入同名旧文件。

```powershell
$env:P42_SHA = (git rev-parse HEAD).Trim()
npm.cmd run desktop:build
npm.cmd run desktop:smoke:cut-window
npm.cmd run desktop:smoke:cut-window-restart
node desktop/cut-window-evidence.cjs
```

- Windows 运行 `p42-windows-<pid>.json` 并核对同前缀 PNG，覆盖四组窗口、选择和按键、前包返回、应用与取消。
- 生产运行 `p42-native-<pid>.json` 记录原生另存、跨进程重开及复算。核对同前缀的保存件和降版件，降版后须与 [CS01](../../../examples/phase41-reference/CS01.llmlab) 完全相同。
- 在 PR 检查中核对 `windows-desktop-evidence` 和 `windows-scheduling-evidence`。两份压缩包各检验 104 份参考工程和四套清单。专项再查 `dist/desktop-smoke/p42-*` 的两份报告、截图、进程、文件和构建摘要，记录实际测试合并引用。当前轮 CI 状态和工件摘要登记在对应 PR 中。

## 真人待验

两项均使用同一个干净受测提交并记录完整 SHA。每次核对系统显示比例和应用页面倍率，禁止在 CI 里模拟按键通过人工验收。

1. Windows 主显示器设 125%，应用页面保持 100%。运行 `npm.cmd run desktop:smoke:cut-window-real-scale`。等待窗口自动定位，逐项核对标题与内容，每处短按 F8 并松开。依次看 JW01 四格、JW04 的 112 B 缺口、JW01 设限后的支配见证、JW12 的 H8 第 16 层。最后核对返回焦点。
2. 运行 `npm.cmd run desktop:smoke:cut-window-ime`。使用微软拼音在指定框内先输入 `lian` 按 Esc，再输入 `lian` 按 Enter。Ctrl+A 后输入 `lianheshiyan` 选「联合实验」，直接按 Tab。等终端显示“输入已核对”后，依次点击「收录完整联合搜索」和「确认」各一次，等待保存、独立重开及复算结束。

完成后检查真实倍率、按键、输入事件、报告、原图、退出码和校验包摘要。归档前检查个人路径及调试连接，保留原始摘要。真人记录未归档前 P42-29 维持待验。
