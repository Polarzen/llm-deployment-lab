# 从零学会大模型部署与实验

**从单机显存到多卡、集群、张量并行、混合并行与专家并行**

你只知道「显卡 8 GiB」也可以开始。目标是能看懂一张账单，解释一次部署失败，再把自己的结论写成别人能重做的实验。课程独立于软件，可离线阅读，不需要模型权重、账号、独立显卡或 Python。

**对应版本：** [Phase 35 已合入的 main 26f4ad0](https://github.com/Polarzen/llm-deployment-lab/commit/26f4ad05433348d12670ab1fc86a833ae912a186)，2026-12-26（北京时间）核对；Windows 桌面路线（`npm.cmd run desktop`）与任意系统的 Markdown 纸笔路线。00–14 章沿用 Phase 25 基础合成实验，15–22 章对应 Phase 26–31，23–24 章覆盖 Phase 32 流水线与集群综合，25–27 章新增 Phase 33 张量并行、Phase 34 混合并行（含 PR #42 修复）、Phase 35 专家并行（含 PR #43 的逐包校验修复），28 章综合。调度、路由、集群和并行历史可保存并独立复算，对应外层 v7–v15，详见[工程版本](appendix-file-versions.md)。首次准备依赖可能联网；模拟运行期不访问真实模型服务。

## 从哪里开始

- **我还没安装**：[00 的源码启动路线](chapters/00-start.md)。
- **我只想先看懂**：[01 的生成循环](chapters/01-tokens.md) → [03 的纸笔账单](chapters/03-memory.md)。
- **我已经能打开 Lab**：[02 的参考实验](chapters/02-workbench.md)。
- **我遇到部署失败**：[排查表](troubleshooting.md) 或 [04 的一次失败](chapters/04-context.md)。
- **已经会单机，想学多卡**：15 → 16 → 17 → 18 → 24。
- **想学多实例或集群**：16–17（至少 17）→ 19 → 20 → 21 → 22 → 24。
- **想学跨主机流水线**：21 → 22 → 23。
- **想学模型并行**：23 → 25 → 26 → 27 → 28（MoE 先复习 08）。

|路线|顺序|做到什么算完成|
|---|---|---|
|20 分钟快线|00 → 02 → 04 带领练习|找到一次成功与失败的区别|
|零基础第一小时|00 → 01 → 02 → 03 → 04|能解释 Token、权重、缓存及 4096 与 8192 的差异|
|完整入门|00–07 → 14 基础|自己定位、修复、对照和交接|
|推理进阶|08–11 → 14 进阶|解释页对齐、准入、首输出、复用|
|兴趣选修|01 后读 12；03 后读 13|区分采样和微调资源问题|
|工程与复算|07 → 15|把一次调度对照保存、写盘，换进程按原条件复核|
|多卡实战|16 → 17 → 18 → 24|算清逐卡预算，比较多 GPU 方案并写建议|
|多实例与集群|19 → 20 → 21 → 22 → 24|解释三策略、离线重派、节点与链路，读完四列比较|
|跨主机流水线|21 → 22 → 23|分清完整副本与流水线阶段，读懂气泡与交付|
|张量与混合并行|23 → 25 → 26 → 28|计算矩阵切分、集合轮次、逐卡账单与共享方向|
|MoE 专家并行|08 → 25 → 27 → 28|区分常驻与激活、分发/回送、热点与局部性|

时间为阅读设计值，不含环境安装；新路线未单独标时，以各章开头标注的约读分钟数为准。未进行新手试读。

## 章节目录

### 基础（00–07，必修）

- [00 · 我想学什么，怎样开始](chapters/00-start.md)（必修）
- [01 · 从一句话到下一个词元](chapters/01-tokens.md)（必修）
- [02 · 认识工作台，完成第一次部署](chapters/02-workbench.md)（必修）
- [03 · 4B 模型为什么需要这么多显存](chapters/03-memory.md)（必修）
- [04 · 只改上下文，为什么突然失败](chapters/04-context.md)（必修）
- [05 · 让部署成功，还要保留什么](chapters/05-repair.md)（必修）
- [06 · 从空白画布找出缺失的一条线](chapters/06-topology.md)（必修）
- [07 · 让另一个人重复你的实验](chapters/07-reproduce.md)（必修）

### 推理进阶（08–13）

- [08 · 同样写着 4B，为什么结果不同](chapters/08-layout.md)（进阶）
- [09 · 同时来了四个请求，谁先开始](chapters/09-queue.md)（进阶）
- [10 · 为什么有时更早看到第一个输出](chapters/10-prefill.md)（进阶）
- [11 · 相同的开头可以少算几次](chapters/11-reuse.md)（进阶）
- [12 · 同一句开头，为什么会接出不同的词](chapters/12-sampling.md)（选修）
- [13 · 只训练一小部分参数，还需要多少显存](chapters/13-adapters.md)（选修）

### 综合实践（14）

- [14 · 给一台 8 GiB 的虚拟电脑写部署建议](chapters/14-capstone.md)（综合实践）

### 实验保存与多卡（15–18，进阶）

- [15 · 关掉窗口以后，怎样复算同一场调度实验](chapters/15-save-experiment.md)（进阶 · Phase 26）
- [16 · 一张显卡放不下，拆成两张为什么反而装得下](chapters/16-gpu-sharding.md)（进阶 · Phase 27）
- [17 · 多张卡一起服务，请求为什么还是进不去](chapters/17-multi-gpu-queue.md)（进阶 · Phase 28）
- [18 · 一次比较 64 种多 GPU 方案](chapters/18-multi-gpu-sweep.md)（进阶 · Phase 29）

### 多实例与集群（19–22，进阶）

- [19 · 同一张卡住进两个模型实例，显存账单怎么算](chapters/19-instances.md)（进阶 · Phase 30）
- [20 · 同一批请求，三种路由策略为什么给出不同答案](chapters/20-routing.md)（进阶 · Phase 30）
- [21 · 从一台主机到两台主机：节点、方向与链路](chapters/21-cluster.md)（进阶 · Phase 31）
- [22 · 四种集群策略与一次断线后的重派](chapters/22-cluster-policies.md)（进阶 · Phase 31）

### 流水线与综合（23–24）

- [23 · 把模型切段放到多台主机上顺序计算](chapters/23-pipeline.md)（选修 · Phase 32）
- [24 · 综合实践：给一个小集群写部署与路由建议](chapters/24-capstone.md)（综合实践）

### 最新并行方式（25–28）

- [25 · 同一层分给多张卡：张量并行与集合通信](chapters/25-tensor-parallelism.md)（Phase 33）
- [26 · 先切层，再切矩阵：TP + PP 混合并行](chapters/26-hybrid-parallelism.md)（Phase 34）
- [27 · 专家放在哪里、Token 就去哪：MoE 专家并行与 All-to-All](chapters/27-expert-parallelism.md)（Phase 35）
- [28 · 综合实践：面对多卡部署需求，选哪一种并行方式？](chapters/28-parallel-capstone.md)（综合实践）

[并行综合练习单](exercises/28-parallel-reading.md) · [练习空表与示例](exercises/lab-record.md) · [纸笔填写样例](exercises/paper-check.md) · [分章答案](answers/README.md) · [术语](glossary.md) · [排查表](troubleshooting.md) · [来源与验收](sources.md) · [工程版本速查](appendix-file-versions.md) · [命令与样例索引](appendix-cli.md)

文档内的图示都配有等价文字，可只用纸笔完成基础主线。练习建议：先预测，写下理由，再看分章答案。关于证据口径：未重新执行 Windows 实窗的章节会明确说按基线实现和手册编写；逻辑步与字节是合成模拟，不是实测性能。
