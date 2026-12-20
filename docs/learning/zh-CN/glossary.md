# 术语速查

[回课程首页](README.md)

|用语|直白解释或易混项|首次讲解|
|---|---|---|
|模型、部署、推理（model, deployment, inference）|学到的规则；放入可用环境；让规则处理输入。模拟只演算，不实际推理|[00](chapters/00-start.md)|
|词元（Token）|分词后的一格；不能规定一汉字永远一格|[01](chapters/01-tokens.md)|
|上下文（context）|本次可参考的序列空间；8192 是词元数，不是字节|[01](chapters/01-tokens.md)|
|权重（weights）|训练得到并保存的数值；区别于本次临时缓存|[01](chapters/01-tokens.md)|
|虚拟 GPU、RAM|GPU 是虚拟显卡，RAM 是主机内存；与本机硬件无关|[02](chapters/02-workbench.md)、[03](chapters/03-memory.md)|
|并发（concurrency）|允许同时工作的请求上限；有空位仍可能没容量|[02](chapters/02-workbench.md)、[09](chapters/09-queue.md)|
|B / GB / GiB|4B 里的 B 指十亿；账单的 B 指字节；GB 是十进制、GiB 是二进制|[03](chapters/03-memory.md)|
|KV 缓存、FP16|保存先前位置计算所需的信息；FP16 在本例权重每参数占 2 字节|[03](chapters/03-memory.md)|
|需求、预算、差额、分配|请多少、能给多少、预算减需求、实际给了多少|[04](chapters/04-context.md)|
|拓扑（topology）|设备和有方向的连接；连反了并不等于正确连接|[06](chapters/06-topology.md)|
|对照变量（variable）|这轮刻意改变的唯一条件；其他条件记录并保持|[07](chapters/07-reproduce.md)|
|GQA / MLA；MoE|前两者用不同布局保存注意力相关信息；MoE 用部分专家处理一次输入，总参数不等于本步激活参数|[08](chapters/08-layout.md)|
|逻辑步（step）|算法顺序上的刻度，不是毫秒或秒|[09](chapters/09-queue.md)|
|准入（admission）|同时满足并发和所需容量后获准开始；到达并不等于开始|[09](chapters/09-queue.md)|
|预填充 / 解码（prefill / decode）|先处理已有输入，再逐步生成后续输出；T 是一轮工作预算|[10](chapters/10-prefill.md)|
|前缀 / 命中（prefix / hit）|相同开头；命中时跳过已可复用的这些位置，预留不等于命中|[11](chapters/11-reuse.md)|
|温度、种子（temperature, seed）|改变概率形状；固定可复现的伪随机抽样序列|[12](chapters/12-sampling.md)|
|LoRA / QLoRA|适配器训练，以及量化冻结底座的适配器训练；均只是本课的资源模型|[13](chapters/13-adapters.md)|
