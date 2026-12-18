# Phase 19 测试报告

## 本地验证

基线 main `7cebcdd`，树 `28ab06044693286f6bcdff281aff2b2482420123`。基线 Windows 的身份回归出现渲染执行错误，Ubuntu 通过；不将前缀或调度逻辑认定为根因。Phase 19 保留该场景并在读取渲染失败时输出出错表达式、焦点、修订和控件状态。

在 Node 24.24.0、npm 11.21.3 的 Linux 工作树，按原锁文件安装。首轮系统默认缓存路径不可写；改用仅本次验证的可写缓存，未修改锁文件。先在原代码观察 P19-01、02、03 的针对性测试失败，再复核修复后通过。Windows GUI 不由 Linux 的 TypeScript、构建或 Node 结果代替。

- `npm run check`：249 项通过，0 失败，0 跳过（本报告检查点）。
- 17 个离线示例及 `npm run desktop:build` 通过。
- 基准 S=384：固定 6、连续 4，等待总和 5 / 0，峰值同为 8,589,824,000 B。
- S=0：同为 t=8；负余量 14,045,184 B 只属于未批准的试算。
- S=381：SGLang 恰好符合预算；vLLM 差 479,232 B。
- 含算法边界、历史记录、原格式、保存数据和离线行为的证据索引见 [28 项](PHASE_19_EXPERIMENTS.md)。

## 独立环境与交付

Windows Electron 自动化、独立进程以及真实生产入口的结果以最终提交的作业和上传证据为准。此节保留各提交实测记录；最终提交的状态以 PR Checks 为准。包含两框架最大上下文与下一点的 Windows 正向执行，并在重开后实际将 S 归零复跑。百分之 125 页面缩放是模拟，实际显示缩放另记。若 CI 阻断，需保留原始日志，不能跳过回归换取绿灯。


Phase 19 初次 [Windows 作业](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50059632000/job/154326727679) 在普通窗口的键盘定位检查观察到账本裁切 13.125 CSS px。新面板加入后缺少独立的网格行，占用了原本的固定底部行，时间线落入隐式行。给调度入口独立且受限的行，保留原身份、焦点和几何断言，另核对调度区与原部署区、时间线的边界。此失败与 Phase 18 的 Duplicate identities 后渲染异常不是同一失败观测，后者仍以最终复测为准。


第二次 [Windows 作业](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50059965562/job/154327868016) 在遗留暂存敏感性脚本重新打开工作台后，发现「载入示例」存在但指定点击点未命中。校验等待真实可点击状态而不是仅等待 DOM 存在，仍只发送一次原生鼠标点击；不满足时输出遮挡元素及坐标。须经后续 Windows 作业复核。


第三次 [调度专用作业](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50060718734/job/154330493509) 的实际窗口焦点到达入口，但原生展开没有出现。入口对键盘和指针使用同一个显式展开状态，复测继续用原生键盘操作；此轮尚未取得重启及生产对话框证据。


第四次 [调度作业](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50061045131/job/154331614323) 的真实 Electron 双进程验收通过，PID 4488 与 2096，[尺寸、窗口截图与进程证据](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50061045131/artifacts/17119478400) 已上传。生产入口启动成功，但另存为未产生指定项目文件。生产验收继续使用原生对话框，补充可核对的文件名控件、确认方式和保存状态诊断；不能用受控选择器的通过代替此项。


第五次 [原生对话框作业](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50061479485/job/154333103870) 显示应用已写出默认名 experiment.llmlab，说明已提交对话框，但脚本未改到真正的文件名编辑框。Win32 路径现在限定在文件名组合框内、使用会通知父控件的编辑操作，并在提交前回读完整路径。不会把保存到默认名误作通过。


[提交 df29fc0 的调度作业](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50062661134/job/154337207657)通过。已核对[证据 ZIP](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50062661134/artifacts/17120352977)的 GitHub SHA-256 与 CRC。Electron 45.7.0 / Windows，两个自动化进程 PID 6392 / 5988，三种外窗及缩放条件，逐步对照一致；生产 PID 852 使用实际原生保存、清空工作区、打开，工程 v6，复算一致。最终版本进一步要求生产入口完全退出后用新 PID 原生重开，及在窄窗口运行 32 行、实地找到 t=4608 的末行；分别检查 `phase19-production.json` 及 `phase19-results.json` 中的证据。未用模拟对话框替代生产操作。
