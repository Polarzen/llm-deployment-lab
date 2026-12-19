# Phase 25 交付报告：统一部署工作台

[草稿 PR #29](https://github.com/Polarzen/llm-deployment-lab/pull/29) 已建立。P25-01 至 P25-30 的逐项结论、最后一次提交的 Windows/Ubuntu 验证和工件以 [验收矩阵](PHASE_25_TEST_REPORT.md) 和 PR 正文为准。保留草稿供所有者复核。

## 变更范围

- 顶部区分已应用配置、未应用草稿、启动检查和本轮运行。工程、场景、工具、Shell、调度及事件仍在同一工作台。
- 设备、部署、诊断、资源四区保留局部状态；定位可从失败检查进入设备或账本并返回，工作区或运行身份变更后旧返回取消。
- 沿用原部署计算、修复比较、工程格式、运行控制和调度核心，不下载权重、不进行真实训练或推理、不执行宿主命令。所有字节、时钟和输入量是虚拟模拟值。

## 本地实测摘要

|场景|观察结果|
|---|---|
|参考部署|草稿 8192 未应用时按 4096 启动，虚拟 GPU 分配 8,536,870,912 B；应用 8192 后自然失败缺 483,807,232 B，Run 保留焦点。|
|修复与恢复|31 层预计仍短 200,252,800 B，不能确认；30 层重新模拟通过，GPU 8,506,632,960 B、RAM 567,108,864 B，平台未挂载存储。Stop 后恢复 32 层，手动运行复现缺口。|
|压力和最低容量|8 GiB GPU、9 GiB 压力、4096 Token 时可用为 0 B，缺 8,536,870,912 B；最小新增 9,610,612,736 B，最低总容量 18,200,547,328 B；最低总容量少 1 B 被拦截。|
|工作台往返|检查 #5 被过滤时显式提示，用户解除后可定位 GPU；返回保持正确设备 ID、包含边、视口、焦点和 30 层候选。|
|调度往返|正式前缀 384 保持不变，临时前缀 4；返回到 B 与 t=5。两侧输入量 18/10，末次完成边界 10/7。|
|原生 A/B|Windows 鼠标和键盘都能进入原生打开、另存为及参考实验确认；每条路径两次激活。关闭原进程后重开，A 冻结为 4096，B 为 4500，拓扑身份和位置一致；手动再运行 B，GPU 为 8,589,824,000 B。真正延迟的 B 定位在 A 上不会抢焦点，停止 A 后 B 的事件和账本不变。|
|布局和键盘|验证 1380×900、1040×760、1040×760/125% 和 960×680 四组目标，五分隔条通过拖动、键盘和复位，Shell 半行可离开再补完且只提交一次。|

## 证据与复验

- 逐条验收和未测情况见 [验收矩阵](PHASE_25_TEST_REPORT.md)，复现步骤见 [实验手册](PHASE_25_EXPERIMENTS.md)。
- 基线为 `5c8ec1f`（PR #28），开发分支为 `codex/phase-25-integrated-workbench`：[改前 1380×900](evidence/phase25/baseline-failure-1380x900-100.png)、[改前 1040×760/125%](evidence/phase25/baseline-failure-1040x760-125.png)、[四组原始基线测量](evidence/phase25/baseline-measurements.json)。
- 公共检查最近一次通过 286 项，21 个公共示例均成功。实窗证据连续写入 `dist/desktop-smoke`；早期未提交工作树的产物不冒充最终提交的证据。
- 版本：实施提交 `0777105fbde50cd9362ef5091398579e49922375` 的 [CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50444825882) 已通过 Ubuntu 主回归、Windows 主回归和 Windows 调度；提交的测试对象为合并预览 `e21244af1013a4a94a273895cf36270867898992`。
- 实际下载并复核 [Windows 桌面工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50444825882/artifacts/17292208677) 及 [Windows 调度工件](https://github.com/Polarzen/llm-deployment-lab/actions/runs/50444825882/artifacts/17291427987)。归档提交的确切提交号、最后一次 CI 及工件见 [PR #29](https://github.com/Polarzen/llm-deployment-lab/pull/29) 与 [Checks](https://github.com/Polarzen/llm-deployment-lab/pull/29/checks)。
- 可直接查看基线的 [默认 1380×900](evidence/phase25/baseline-default-1380x900-100.png) 与 [默认窄窗/125%](evidence/phase25/baseline-default-1040x760-125.png)。对应改后首屏、首次失败、筛选、定位及原生重开的 PNG 与业务 JSON 均随最终 Windows 工件提供。
- 本地公共回归、Electron 真实窗口、常规生产入口原生文件交互和远端 CI 是不同层级。未验证所有操作系统桌面或完整读屏器兼容，不将离线模拟值表述为真实机器的性能。
