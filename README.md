# llm-deployment-lab
A Packet Tracer-inspired local LLM deployment simulation platform with virtual hardware, interactive CLI, visual topology, resource estimation, and event-driven simulation, without downloading or running model weights.

## Windows 桌面 · Phase 2 Simulation

这是离线模拟器：不会下载模型权重、启动推理引擎或执行宿主命令。默认示例可在普通电脑上运行，不要求实体 GPU。首次开发安装需获取锁定的 npm 依赖与 Electron；若依赖和运行时已就绪，可跳过安装。

```console
npm.cmd ci --ignore-scripts --no-audit --no-fund
node node_modules/electron/install.js
npm.cmd run desktop:build
npm.cmd run desktop
```

先打开 `examples/phase1-reference-v1.llmlab`。把上下文设为 4096，冻结 A 并复制 B；运行 A。切到 B，只改上下文为 8192 并运行，观察 483,807,232 B 显存缺口。在 A/B 对照里预览把 B 调到 12 GiB，确认后手动重跑。停止后选择是否附带轨迹再另存。重开保持停止；只有按下“隔离重放轨迹”才会在独立副本重新计算。

- [实验手册 E01–E12](docs/PHASE_2_EXPERIMENTS.md)
- [资源依据](docs/research/RESOURCE_EVIDENCE.md) · [版本与配置范围](docs/research/ENGINE_VERSION_MATRIX.md) · [项目迁移与重放](docs/architecture/PROJECT_MIGRATION_AND_REPLAY.md)
- [测试证据与边界](docs/PHASE_2_TEST_REPORT.md) · [交付状态](docs/PHASE_2_FINAL_REPORT.md)

## 基础 CLI · Phase 0 Simulation

保留离线单机 CLI，供无桌面环境和基础实验使用。不需要 GPU、Python、CUDA、模型文件或真实推理服务。

在项目根使用 Node.js 24.16.0。直接运行以下任一入口，无需 npm 安装。

```console
node src/cli.ts
node examples/scenarios.ts
```

### 复现一次显存不足

启动 CLI 后，**只在 Simulation 提示符内**逐行输入以下文本。不要在系统终端执行其中的引擎命令。

```text
hardware show
gpu set --vram 8GiB
model select gqa
config set context 4096
simulate
llama-server -m virtual-model.gguf -ngl 32 -c 8192
step
run
config set precision int8
simulate
ls
cat example.json
exit
```

先观察 SIMULATED_SERVICE_READY。上下文翻倍后 KV 从 512 MiB 增至 1 GiB，触发 GPU_MEMORY_EXCEEDED。将权重改为理想化 INT8 后再度通过。文件名是合成模型别名。就绪仅表示估算的权重和 KV 能放入指定容量，未计激活和运行时开销。

默认使用通用虚拟机。独立的 [Legion 示例](examples/legion.ts) 使用参考配置，与实际主机无关。输入 help 查看命令，step 查看事件前后状态，run 继续，simulate 重新计算，reset 恢复初始配置。详情见[命令说明](docs/architecture/SHELL_DESIGN.md)。

### 开发与验证

```console
npm ci --ignore-scripts --no-audit --no-fund
npm run check
npm run example
```

Windows PowerShell 如遇脚本执行策略限制，用 npm.cmd 替代 npm。[开发约定](CONTRIBUTING.md)说明类型检查、格式化和提交要求。

- [阶段总结](docs/PHASE_0_FINAL_REPORT.md) · [测试记录](docs/PHASE_0_TEST_REPORT.md) · [路线图](docs/roadmap/DEVELOPMENT_ROADMAP.md)
- [架构](docs/architecture/SYSTEM_ARCHITECTURE.md) · [估算规则](docs/architecture/SIMULATION_ENGINE.md) · [源码审查](docs/research/OPEN_SOURCE_REVIEW.md)
- [安全边界](docs/security/SAFETY_BOUNDARIES.md) · [第三方许可](THIRD_PARTY.md) · [Apache-2.0](LICENSE)

## Phase 3：离线资源规则

打开 examples/phase3-resource-reference.llmlab 查看同一合成模型的缓存差异。新增块格式教学、K/V 分项、按整数反查上下文、规则版本以及可迁移的场景文件。运行 npm run example:phase3 可在不启动 GUI 的情况下复算。详见 [离线实验](docs/PHASE_3_EXPERIMENTS.md)、[测试报告](docs/PHASE_3_TEST_REPORT.md) 和 [交付报告](docs/PHASE_3_FINAL_REPORT.md)。

## Phase 4: 离线批量实验 · Simulation

在 Windows 应用中打开 examples/phase3-resource-reference.llmlab，选择「批量实验 · Simulation」，导入 examples/phase4-*.llmplan 之一，先校验、预览，再显式运行。支持上下文、并发与 GPU 卸载层数；可取消、检查每个点、确认应用到同一可编辑场景并手动 Run。JSON 与 Markdown 是脱敏的只读报告。运行 npm run example:phase4 查看同核心的四组离线示例；详见 [实验手册](docs/PHASE_4_EXPERIMENTS.md)。

## Phase 5：离线报告复核

在 Windows 桌面点击「报告复核 · Simulation」，选择两份完整 v1 JSON。练习用 examples/report-review/pressure-left.json 与 pressure-right.json。选 8472 查看正好通过与少 1 B 的差异，交换左右，预览并另存 JSON 或 Markdown。原报告和工作区只读。另见 [实验与验证](docs/PHASE_5_EXPERIMENTS.md)及[比较格式](docs/architecture/REPORT_COMPARISON.md)。

## Phase 6 · 离线课堂：备课、作答与证据复核

在 Windows 桌面打开「报告复核 · Simulation」，无需打开部署项目。教师可选取两份适合公开的实验报告，选择题型和证据焦点，预览并另存课堂清单。学生显式打开清单和左右报告，待应用确认输入与规则一致后，定位证据、提交答案并核对结果。作答证据可另存为 JSON 或 Markdown，供教师用原始文件复核。

仓库附四套练习：显存余量、稀疏采样证据、模型上限和部分执行覆盖。每套只需一份清单和两份静态 JSON 报告；`npm run example:phase6` 可在不启动桌面的情况下检查这些示例。全程离线，不下载模型权重、不运行真实推理。指纹只能核对内容是否一致，不能证明来源或学生身份。

[课堂操作手册](docs/PHASE_6_CLASSROOM_GUIDE.md) · [20 项验收实验](docs/PHASE_6_EXPERIMENTS.md) · [清单格式](docs/architecture/CLASSROOM_MANIFEST.md)

## Phase 7 · 推理参数与 Token 采样可视化

Windows 先运行 npm.cmd run desktop:build，再运行 npm.cmd run desktop。打开「采样实验室 · Simulation」，保持默认 Seed 1000，点「同步采样」。同一个 u≈0.6236204：左温度 1.00 选「雨」，右温度 0.50 选「云」。两侧最高分仍是「云」，但累计区间不同。点击「为什么」查精确数值。npm run example:phase7 可离线复算，不启动桌面。不需要项目文件、外部数据或真实模型。

[操作与验收](docs/PHASE_7_EXPERIMENTS.md) · [采样规则](docs/architecture/TOKEN_SAMPLING.md) · [最终报告](docs/PHASE_7_FINAL_REPORT.md)
