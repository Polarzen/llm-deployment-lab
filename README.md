# llm-deployment-lab
A Packet Tracer-inspired local LLM deployment simulation platform with virtual hardware, interactive CLI, visual topology, resource estimation, and event-driven simulation, without downloading or running model weights.

## Phase 0 · Simulation

当前交付可离线运行的单机 CLI。图形工作区列入 [Phase 1](docs/roadmap/PHASE_1_GOAL.md)。不需要 GPU、Python、CUDA、模型文件或真实推理服务。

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
