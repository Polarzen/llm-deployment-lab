# 请求调度 · Simulation

同一已应用的 vLLM / SGLang 单卡全层 FP16 配置，比较固定批次和连续批处理。只读来源包括框架、模型几何、工作区修订、虚拟 GPU、外部占用与有效故障。先检查同一部署绑定，再调用既有资源规则。存储未知明确标注为“仅核对内存”；不把未知变成零。源工作区从不启动实际部署，也不保存请求表或新增格式。

每个逻辑边界依次释放已完成请求、接收同一步到达、按稳定 FIFO 顺序准入；下一边界才计当前步的输出完成。固定批次等待整批结束再补位；连续批处理每一边界可补位。两者都不能绕过暂时装不下的队首。单独超显存的请求在到达时永久拒绝；拒绝不扣资源，不参与等待统计。时钟直接跳到下一个到达或完成事件，不逐 Token 复制队列。边界之间的进度由已过步数还原，两侧共享同一坐标。

使用请求的预留总长 C_i = 输入加计划输出。按框架逐条计算 D_i（vLLM 16 槽对齐，SGLang 逐槽）与 E（前缀按同一粒度向下取整）。活跃集合非空时 N = ΣD_i − (n−1)E，空集为 0。单条不产生重复节省。填充量是 Σ(D_i−C_i)，而非共享后物理槽减逻辑 Token。GPU 需求是完整驻留权重加 N × 单槽字节数，保留整数 B 结果，不因 MoE 激活比例折减权重。释放与补位先后各有独立账单；失败试算不计入实际峰值。只有至少一条请求可执行时才模拟权重驻留。

参考：[Orca](https://www.usenix.org/conference/osdi22/presentation/yu) 与 [Transformers 连续批处理说明](https://huggingface.co/docs/transformers/en/continuous_batching) 提供迭代级补位概念；[vLLM v0.35.0](https://github.com/vllm-project/vllm/blob/v0.35.0/vllm/v1/core/sched/scheduler.py) 与 [SGLang v1.0.0](https://github.com/sgl-project/sglang/blob/v1.0.0/python/sglang/srt/managers/scheduler.py) 仅用于对照约束分类。Lab 不复刻真实调度器、RadixAttention、分块预填充、跨批缓存或动态增长。运行期不联网、不解析真实提示词，不训练、不推理，也不执行宿主命令。没有吞吐、真实时间或加速比结论。
