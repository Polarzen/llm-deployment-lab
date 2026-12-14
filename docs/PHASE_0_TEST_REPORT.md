# Phase 0 · 本地验收记录

2026-12-14，Windows 11 x64，Node 24.16.0，npm 11.13.0。模拟代码基线 ec3190e。下列为本地执行结果，CI 以对应 PR 的 [Actions 记录](https://github.com/Polarzen/llm-deployment-lab/actions/workflows/ci.yml) 为准。

|命令|结果|
|---|---|
|npm.cmd ci --ignore-scripts --no-audit --no-fund|锁定安装 5 个本平台开发包，无运行时 npm 包|
|npm.cmd run check|tsc 通过，Biome 检查 14 个文件通过，node --test 共 24 项，通过 24，失败、跳过、取消均为 0|
|npm.cmd run example|8 次配置变化，见下表|
|node --permission --allow-fs-read=./src src/cli.ts|标准输入冒烟。可读虚拟 example.json，拒绝 cat ../README.md 和 cmd /c dir，随后模拟就绪和显存不足，exit 后未再解释命令|

## Legion R9000P 2023 参考实验

[输入](../examples/legion.ts) 来自需求，Windows 11、AMD Ryzen 9 7945HX、NVIDIA GeForce RTX 4060 Laptop GPU、8 GiB VRAM 与 16 GiB RAM，存储未知。未探测实际硬件。各行沿用上一行配置，展示[示例程序](../examples/scenarios.ts)的整数需求。成功只表示两个池都能容纳已建模项。

|变更|权重 B|KV B|GPU 需求 B|RAM 需求 B|Simulation 结果|
|---|---:|---:|---:|---:|---|
|GQA、4096、并发 1、FP16、32 GPU 层|8000000000|536870912|8536870912|0|就绪|
|三参数命令改为 8192|8000000000|1073741824|9073741824|0|显存不足|
|显存调至 12 GiB|8000000000|1073741824|9073741824|0|就绪|
|并发 2|8000000000|2147483648|10147483648|0|就绪|
|INT8 权重|4000000000|2147483648|6147483648|0|就绪|
|改为 MHA|4000000000|8589934592|12589934592|0|就绪|
|GPU 层数 0|4000000000|8589934592|0|12589934592|就绪|
|并发 4|4000000000|17179869184|0|21179869184|内存不足|

## 自动化覆盖

- [领域 8 项](../tests/domain.test.ts) 核对合成目录、缺失参数、非法几何和架构、单位、极值、量化、KV 形状与混合分配。
- [会话 6 项](../tests/lab.test.ts) 检查五步与动态终态、暂停续跑、原子提交、重放、双池失败与会话隔离。构造和 reset 曾先验证后复制，导致不可枚举字段丢失。回归测试先复现失败，改为验证实际存储的副本后通过。
- [Shell 与 VFS 7 项](../tests/shell.test.ts) 涵盖命令、参数、真实引擎风格映射、终端控制、危险输入、路径拒绝和文本惰性。
- [集成 3 项](../tests/integration.test.ts) 核对 Shell → 引擎、API → Shell、容量恰好相等与少 1 B、失败不提交和 Legion 两池场景。

结论限于 [计算假设](architecture/SIMULATION_ENGINE.md)。未运行上游项目或推理，未做网络抓包、真实性能基准或桌面打包验证。
