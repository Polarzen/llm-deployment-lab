# 从零学会大模型部署与实验

你只知道「显卡 8 GiB」也可以开始。目标是能看懂一张账单，解释一次部署失败，再把自己的结论写成别人能重做的实验。课程独立于软件，可离线阅读，不需要模型权重、账号、独立显卡或 Python。

**对应版本：** [Phase 25 已合入的主线 6539ba0](https://github.com/Polarzen/llm-deployment-lab/commit/6539ba0d816d83e66c662a238b093714f5472259)；Windows 桌面路线、任意系统的 Markdown 纸笔路线；2026-12-19（北京时间）核对。此版本不保存临时调度实验，请手工记录。首次准备依赖可能联网，运行期模拟不访问真实模型服务。

## 从哪里开始

- **我还没安装**：[00 的源码启动路线](chapters/00-start.md)。
- **我只想先看懂**：[01 的生成循环](chapters/01-tokens.md) → [03 的纸笔账单](chapters/03-memory.md)。
- **我已经能打开 Lab**：[02 的参考实验](chapters/02-workbench.md)。
- **我遇到部署失败**：[排查表](troubleshooting.md) 或 [04 的一次失败](chapters/04-context.md)。

|路线|顺序|做到什么算完成|
|---|---|---|
|20 分钟快线|00 → 02 → 04 带领练习|找到一次成功与失败的区别|
|零基础第一小时|00 → 01 → 02 → 03 → 04|能解释 Token、权重、缓存及 4096 与 8192 的差异|
|完整入门|00–07 → 14 基础|自己定位、修复、对照和交接|
|推理进阶|08–11 → 14 进阶|解释页对齐、准入、首输出、复用|
|兴趣选修|01 后读 12；03 后读 13|区分采样和微调资源问题|

时间为阅读设计值，不含环境安装，未进行新手试读。

## 章节

1. [00 · 我想学什么，怎样开始](chapters/00-start.md)（必修）
2. [01 · 从一句话到下一个词元](chapters/01-tokens.md)（必修）
3. [02 · 认识工作台，完成第一次部署](chapters/02-workbench.md)（必修）
4. [03 · 4B 模型为什么需要这么多显存](chapters/03-memory.md)（必修）
5. [04 · 只改上下文，为什么突然失败](chapters/04-context.md)（必修）
6. [05 · 让部署成功，还要保留什么](chapters/05-repair.md)（必修）
7. [06 · 从空白画布找出缺失的一条线](chapters/06-topology.md)（必修）
8. [07 · 让另一个人重复你的实验](chapters/07-reproduce.md)（必修）
9. [08 · 同样写着 4B，为什么结果不同](chapters/08-layout.md)（进阶）
10. [09 · 同时来了四个请求，谁先开始](chapters/09-queue.md)（进阶）
11. [10 · 为什么有时更早看到第一个输出](chapters/10-prefill.md)（进阶）
12. [11 · 相同的开头可以少算几次](chapters/11-reuse.md)（进阶）
13. [12 · 同一句开头，为什么会接出不同的词](chapters/12-sampling.md)（选修）
14. [13 · 只训练一小部分参数，还需要多少显存](chapters/13-adapters.md)（选修）
15. [14 · 给一台 8 GiB 的虚拟电脑写部署建议](chapters/14-capstone.md)（综合）

[练习空表与示例](exercises/lab-record.md) · [纸笔填写样例](exercises/paper-check.md) · [分章答案](answers/README.md) · [术语](glossary.md) · [排查表](troubleshooting.md) · [来源与验收](sources.md)

文档内的图示都配有等价文字，可只用纸笔完成基础主线。练习建议：先预测，写下理由，再看分章答案。
