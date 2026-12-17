# Phase 16 测试报告

## 基线和测试环境

- Phase 15 PR #18 合入后，基线 `5f5b769a8244770aae11c384163619be379bb906`，原有 201 项通过。基线的 Windows 和 Ubuntu [CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49851156427) 成功。
- 本地：Windows NT 10.0.26200.0、Node 24.16.0、npm 11.13.0、Electron 45.7.0。没有安装推理框架、读取模型权重、加载真实 GPU 或探测驱动。
- `npm.cmd run check`：209 项通过，0 失败，0 跳过。包括旧样本、错误输入不覆盖旧项目、A/B、轨迹回放、报告复核和跨规则比较。
- 最终本地 Windows 矩阵（2026-12-17 01:36 UTC+08）：38 条命令完成，0 失败、0 跳过，包括 14 个示例、桌面构建、22 个 Electron 桌面入口和 `check`。完整命令、P16-01～P16-26 的证据入口见[验收实验](PHASE_16_EXPERIMENTS.md)。工程交付的远端部分不计入本地通过。

## 4497 Token 独立手算

以示例的合成 8 GiB GPU、32 层合成 GQA 模型（8 个 KV head、每 head 128 维）及 FP16 布局为准；运行时模拟需求（含固定项）分别为：

| 路径 | KV 槽 / Token | KV 字节 | 总需求 (B) | 对 8 GiB 的差额 |
|---|---:|---:|---:|---:|
| vLLM | 4512 | 591,396,864 | 8,591,396,864 | 缺 1,462,272 B |
| SGLang | 4497 | 589,430,784 | 8,589,430,784 | 余 503,808 B |

固定权重 8,000,000,000 B，每 Token 为 131,072 B；vLLM 的合成块取整增加 15 槽，需求差 1,966,080 B。vLLM 用 4496 Token 回代成功，4497 失败且账本不新增分配。SGLang 在两框架共同预算内成功。测试还覆盖 ±1 B、相等、非正可用预算、反查无解、MHA/GQA/MQA、已有所有者、故障时机、暂停/单步/回放和格式篡改。全部为模拟结果。

## 窗口和证据

- 生产入口 `npm.cmd run desktop` 在 Windows 用原生 UI Automation 操作实际应用窗口（Electron PID 11628）。确认仅预检禁用 Run、登记两个条目、vLLM 越界且分配 0 B、SGLang 成功、两次对照。生产证据为本机 `dist/desktop-smoke/phase16-production.json`；CI 工件中的重启证据为独立 Electron 窗口测试。生产入口第一次在 UI Automation 的可访问文本拆分处中断，改用实际可访问节点分别断言后复跑通过。

- 最终矩阵的正常与重启实际 Electron PID 分别为 75968、46132，完成同一套窗口演练。正常和独立重启分别记在 `dist/desktop-smoke/phase16-results.json` 和 `phase16-restart.json`；`phase16-normal-process.json` 和 `phase16-restart-process.json` 保存原始进程证据。独立重启比较同一套规范化业务字段。
- Windows 工件附带既有项目 v1、v2、v3 的固定样本，以及真实窗口生成并经重开、重放验证的 Phase 16 项目样本 `phase16-sglang-example.llmlab`、`phase16-vllm-repaired-example.llmlab`（项目 v4、轨迹 v3）。
- 新界面覆盖常规 1380×900、窄窗 1040×760，在 100% 和 125% 下检查控件可见性、焦点和横向溢出。`p16-*.png` 是关键窗口证据。没有以截图代替断言。
- 首轮旧桌面入口均通过。新增桌面入口初跑有两项失败：测试脚本没有可靠打开折叠区，重启也未生成证据指针。改为操作实际可见折叠控件后，新增正常和重启入口各复跑通过。最终矩阵中两个入口均通过。
- 双平台远端 CI 和工件需按最终推送提交核对，不能由本地结果替代。[分支 CI](https://github.com/Polarzen/llm-deployment-lab/actions/workflows/ci.yml?query=branch%3Acodex%2Fphase-16-inference-frameworks)。
