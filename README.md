# llm-deployment-lab

## Phase 42 · 流水线切点与微批窗口联合搜索

从「实验工具 → 专家并行 → TP+PP+EP 混合推理 → 联合搜索」载入 JW01，比较按原行序分批时，两个流水段的切点和每批最多容纳的请求行数。JW01 独立流水从 (1,2) 的 446 步降至 (2,4) 的 316 步，少用 544 B。设额外峰值上限为 1,744 B 时选 (2,2)。在矩阵里回查四格收益、容量与交付，再预览应用；显式收录完整搜索可在 v22 工程中保存偏好并独立复算。步数和字节均来自合成模拟。[实验手册](docs/PHASE_42_EXPERIMENTS.md) · [架构](docs/architecture/PIPELINE_CUT_WINDOW_SEARCH.md) · [任务书](docs/roadmap/PHASE_42_GOAL.zh-CN.md) · [逐项验收](docs/PHASE_42_TEST_REPORT.md) · [交付报告](docs/PHASE_42_FINAL_REPORT.md) · [PR #54](https://github.com/Polarzen/llm-deployment-lab/pull/54)

## Phase 41 · TP+PP+EP 流水线自动切点搜索与瓶颈分析（已合入主线）

从「实验工具 → 专家并行 → TP+PP+EP 混合推理 → 切点搜索」进入，载入 CS01。固定模型、流量、八卡与链路，只改变两个流水段之间的切点：穷举全部合法切点，逐候选运行独立串行、独立流水、共享流水三列，给出容量可行区间、每列最优集合与相对基准差值。CS01 独立流水由基准切点 1 的 223 步降到切点 2 的 192 步，节省 31 步；CS04 把 R1 容量压到 1,743 B 后仅切点 1 可行，补 1 B 区间扩到 [1, 2]。显式「收录完整搜索」才写工程 v21，重开后可独立复算。结论只对当前合成输入和指定比较列成立，不外推真实 GPU。[实验手册](docs/PHASE_41_EXPERIMENTS.md) · [架构](docs/architecture/PIPELINE_CUT_SEARCH.md) · [任务书](docs/roadmap/PHASE_41_GOAL.zh-CN.md) · [逐项验收](docs/PHASE_41_TEST_REPORT.md) · [交付报告](docs/PHASE_41_FINAL_REPORT.md)

PR #53 已合入主线 `c3efbce`。PR CI #241 与合并后主线 CI #242 各三项通过。真实系统 125% 的四次 F8 和微软拼音「切点实验」已在 `8e64cae` 通过。归档报告保留当时的 PARTIAL 状态，PR 记录最终 PASS 及两份 ZIP 的核验。[PR #53](https://github.com/Polarzen/llm-deployment-lab/pull/53) · [PR CI #241](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52938616464) · [主线 CI #242](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52941472356)

## Phase 40 · 张量、流水线与专家并行（TP+PP+EP）混合推理（已合入主线）

从「实验工具 → 专家并行 → TP+PP+EP 混合推理」进入，运行 TR01。同样八张卡、两个微批，独立串行、独立流水、共享流水分别用 136、99、99 逻辑步。共享流水的首次交接提前 3 步，S1 的分发却在同向队列等回 3 步。用 TR03 改 B 的归属可查看方向变化，用 TR05 检查差 1 B 的整列阻断。v20 保存配置与冻结比较，支持重开后独立复算。Phase 40 的真人验收独立登记。[实验手册](docs/PHASE_40_EXPERIMENTS.md) · [架构](docs/architecture/TRIPLE_PARALLELISM.md) · [任务书](docs/roadmap/PHASE_40_GOAL.zh-CN.md) · [逐项验收](docs/PHASE_40_TEST_REPORT.md) · [交付报告](docs/PHASE_40_FINAL_REPORT.md)

## Phase 39 · 张量并行与专家并行（TP+EP）混合推理（已合入主线）

从「实验工具 → 专家并行 → TP+EP 混合推理」进入。在「来源与分组」选 TE01 并预览，在「并行比较」查看同一四卡下的三列结果，再从「配置与历史」收录、保存和独立复算。TE01 的手算中，TP 2 × EP 2 把归属卡峰值从 1,072 B 降至 880 B，完成时间却从 27 步增至 31 步。TE02 只改链路，最快列就换成 TP 2 × EP 2。时间以逻辑步计。[实验手册](docs/PHASE_39_EXPERIMENTS.md) · [架构](docs/architecture/TENSOR_EXPERT_PARALLELISM.md) · [任务书](docs/roadmap/PHASE_39_GOAL.zh-CN.md)

Phase 39 已由 PR #51 合入主线。[PR #51](https://github.com/Polarzen/llm-deployment-lab/pull/51) · [Phase 39 交付报告](docs/PHASE_39_FINAL_REPORT.md)

## Phase 38 · MoE 专家权重迁移（已交付）

从「实验工具 → 专家并行 → 复制与均衡 → 动态重平衡 → 专家权重迁移」进入四列对照。用 WM01 看理想换表节省的 1152 步如何被 1536 步停机抵消，再由边界 3 追到有向队列、E3 的最后一包和 R1 的瞬时显存。WM01–WM12 使用离线合成输入。Phase 38 已由 PR #50 合入主线，主线 CI #233 三项通过。[PR #50](https://github.com/Polarzen/llm-deployment-lab/pull/50) · [主线 CI #233](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52492663968) · [实验手册](docs/PHASE_38_EXPERIMENTS.md) · [架构](docs/architecture/EXPERT_MIGRATION.md) · [任务书](docs/roadmap/PHASE_38_GOAL.zh-CN.md) · [交付报告](docs/PHASE_38_FINAL_REPORT.md)

## Phase 37 · MoE 在线热度与动态重平衡（已交付）

从「实验工具 → 专家并行 → 复制与均衡」进入动态重平衡。用同一批次流比较静态、周期、阈值和保护四列，查看窗口如何累计真实交付，候选如何回测，以及批准何时在下一批生效。首个练习从 RB01 第 3 批开始。实验采用合成数据和批间零成本替换假设。PR #48 与 #49 已合入，主线 `bbc2882` 的 CI #230 三项通过。[实验手册](docs/PHASE_37_EXPERIMENTS.md) · [架构](docs/architecture/EXPERT_REBALANCING.md) · [任务书](docs/roadmap/PHASE_37_GOAL.zh-CN.md) · [交付](docs/PHASE_37_FINAL_REPORT.md) · [PR #48](https://github.com/Polarzen/llm-deployment-lab/pull/48) · [PR #49](https://github.com/Polarzen/llm-deployment-lab/pull/49) · [CI #230](https://github.com/Polarzen/llm-deployment-lab/actions/runs/52263594365)

## Phase 36 · MoE 热门专家复制与负载均衡

在「实验工具 → 专家并行 → 复制与均衡」按主份、额外份、冻结热度和逐项均衡规则比较四列，检查逐卡资源、方向包与 v16 历史复算。Phase 36 已由 PR #45 合入主线 `dbd781f`，随后工作台点击修复 PR #47 合入 `2f5dd2d`。教学分支独立维护。[架构](docs/architecture/EXPERT_LOAD_BALANCING.md) · [实验](docs/PHASE_36_EXPERIMENTS.md) · [验收](docs/PHASE_36_TEST_REPORT.md) · [交付](docs/PHASE_36_FINAL_REPORT.md) · [PR #45](https://github.com/Polarzen/llm-deployment-lab/pull/45) · [PR #47](https://github.com/Polarzen/llm-deployment-lab/pull/47)

[从零开始学习 · 完整中文教程](teach/README.md) · [旧版入门教程（归档）](docs/learning/zh-CN/README.md)

## Phase 28 · 多 GPU 请求调度

在空闲的全层 FP16 分片上打开「请求调度」，点击「重新读取部署」。固定批次、连续补位、预填充和前缀复用都使用同一份有序设备列表。选择等待请求，查看「逐卡资源」中的当前需求、试算与缺口，再从「定位设备」返回。多卡实验收录后需另存为 v9。旧版客户端请保留原文件。

[操作与十组算例](docs/PHASE_28_EXPERIMENTS.md) · [验收矩阵与证据索引](docs/PHASE_28_TEST_REPORT.md) · [手动拼音](docs/evidence/phase28/manual-ime-2f92b13.json) · [交付边界](docs/PHASE_28_FINAL_REPORT.md)。运行 `npm run example:phase28` 可在 `dist/phase28/` 生成离线合成工程。

## 工作台：从参考实验到部署修复

在 Windows 运行 npm ci --ignore-scripts --no-audit --no-fund、node node_modules/electron/install.js，再使用 npm run desktop。默认打开单机参考实验，不会自行部署。工程菜单用于新建、打开、保存和查看附带轨迹设置。

右侧分为设备、部署、诊断、资源。修改上下文后先核对顶部已应用值，再决定是否点「应用部署」；普通 Run 不会替你提交草稿。失败后可从顶部进诊断或直接查设备与检查事件。对照修复、确认重跑、核对账本；Stop 释放模拟分配，再决定是否恢复本次修改。

「实验工具」集中提供批量实验、报告复核、采样和微调资源；请求调度和事件仍在工作台底部。详见 [Phase 25 操作手册](docs/PHASE_25_EXPERIMENTS.md) 与 [测试记录](docs/PHASE_25_TEST_REPORT.md)。

专家并行的三维面板可在手工三列、切点搜索与联合搜索之间切换。选择联合搜索的矩阵格查看该坐标的容量、四格差值和追踪。确认应用后到手工三列重新运行；保存历史则从联合搜索面板显式收录。[联合搜索操作](docs/PHASE_42_EXPERIMENTS.md#开始实跑与复现)


## Phase 24：部署失败后的多方案对照

虚拟 GPU、RAM 或存储不足时，在原诊断区点「比较修复方案」。可以对照扩容、降低上下文或并发、修改 KV 布局、GPU 层数及权重精度。明确确认后才重跑，核对实际模拟资源；Stop 后可恢复本次变更。查看[实验手册](docs/PHASE_24_EXPERIMENTS.md)和[验证索引](docs/PHASE_24_TEST_REPORT.md)。

## Phase 23：拓扑内故障修复

遇到可定位的 GPU、RAM 或存储容量不足，点击诊断中的「定位并修改容量」。应用会在拓扑上高亮相关设备和连接，并把焦点移到该设备的容量字段。对照当前虚拟容量、上次模拟需求、检查时可用量和缺口，修改容量后点击「应用容量并重新部署」。新的模拟结果才决定修复是否成功。参见 [Phase 23 验证手册](docs/PHASE_23_TOPOLOGY_REPAIR.md)。

## Phase 22：前缀复用离线对照

应用支持前缀的虚拟部署配置后，打开「请求调度 → 预填充预算 → 前缀复用对照」，载入「重复文档」示例，比较调度，再展开「KV 覆盖」。两侧均分块且使用相同显存预留；右侧只模拟复用已发布的完整前缀页。可选中 B 查看首次获配和发布来源，返回时保留请求选择。逻辑步不是现实延迟，结果不写入工程。参见 [Phase 22 实验手册](docs/PHASE_22_EXPERIMENTS.md)。


## Phase 21 · 逻辑 KV 缓存覆盖 · Simulation

拖动主工作台的分隔线可调整设备库、配置面板、Shell 与事件区，以及展开后的调度区。分隔线可用 Tab 聚焦，再按方向键调整（Shift 加大步幅）；双击恢复默认大小。布局调整不写入工程文件。

在预填充对照完成后展开「KV 缓存明细」。同一时间轴分别显示完整预留 R、已写入的去重位置 U、触及页的容量 V。选择「写入后、释放前」可看到一步内的短峰，再切到「释放后、补位前」核对释放，不需要从两步相减猜测。三请求 SGLang 基准在 t = 2 预留 17 槽，覆盖从 8 增至 11，C 结束后剩 15 槽预留、10 槽覆盖。

这是合成调度下的只读布局。准入仍按完整预留判断；不代表实测显存、命中率或真实运行时页分配，临时实验不随工程保存。参见[计算规则](docs/architecture/REQUEST_SCHEDULING.md)、[实验索引](docs/PHASE_21_EXPERIMENTS.md)和[交付记录](docs/PHASE_21_FINAL_REPORT.md)。

## Phase 20 · 分块预填充和首个输出 · Simulation

在参考实验登记 SGLang，应用「合成 MoE MLA · 4B」、8 GiB、全 32 层 FP16、上下文 8192、并发 3、公共前缀 0，保持部署空闲。打开「请求调度 · Simulation → 预填充预算」，载入三请求示例并比较。T = 4 时，t = 1 的整段侧余 3 个工作 Token，队首 B 需要 4；分块侧用剩余预算处理 B 的前 3 个输入。B 的首个输出分别在 t = 6 和 t = 3。两侧都输出 8 个 Token；本例分块更早结束，但峰值多 294,912 B。

只改 T 为 5，再点「比较调度」，两侧都在 t = 5 完成。改为 3 时，整段侧列出 A、B 及最小预算 4，分块侧仍可独立完成。旧「批次补位」入口和时间定义保留。所有时间均为逻辑步；模拟不估计真实 TTFT 或吞吐。

[任务书](docs/roadmap/PHASE_20_GOAL.zh-CN.md) · [调度规则](docs/architecture/REQUEST_SCHEDULING.md) · [验收索引](docs/PHASE_20_EXPERIMENTS.md)

## Phase 19 · 请求调度 · Simulation

在参考实验的虚拟 OS 登记 SGLang，应用「合成 MoE MLA · 4B」、8 GiB、全 32 层 FP16、上下文 8192、并发 2、公共前缀 384。保持空闲，打开「请求调度 · Simulation」，载入四请求示例并比较。t = 1 时观察 C：固定批次仍在等待，连续批处理当步准入。两侧分别在 t = 6、t = 4 完成。实验前缀改为 0 后复算，两侧只能逐条准入，均到 t = 8 完成；空闲并发位仍无法填补，因为两条合计超显存 14,045,184 B。

支持逐步回看、比较到达及释放账单，并从两侧定位同一请求。实验是只读离线模拟，不改部署方案、未提交草稿或项目文件，不代表真实性能。

[任务书](docs/roadmap/PHASE_19_GOAL.zh-CN.md) · [调度规则](docs/architecture/REQUEST_SCHEDULING.md) · [验收索引](docs/PHASE_19_EXPERIMENTS.md)

## Phase 18 · 共享前缀与 KV 容量 · Simulation

打开「参考实验」，在虚拟 OS 登记 SGLang 与 vLLM。选择「合成 MoE MLA · 4B」、8 GiB、全 32 层 FP16、上下文 8192、并发 2。前缀填 0，应用并运行：缺 14,045,184 B，账本新增 0 B。Reset 后点「查最小前缀」，SGLang 填入 381 Token 恰满；Stop 后换 vLLM，381 仅共享 368 槽，改为 384 才通过。固定公共前缀 4096 Token 后，最大上下文分别为 SGLang 10049、vLLM 10048。

「缓存布局」区分公共槽、私有前缀尾部、私有后缀和末块填充。「查看账单」核对实际分配，不把需求减少当作已释放显存。保存可附属轨迹；重开处于停止状态，支持隔离重放。模型规格 B 表示十亿参数，账本 B 为字节。所有数值均为离线合成结果，不代表真实缓存命中、延迟或吞吐。

[任务书](docs/roadmap/PHASE_18_GOAL.zh-CN.md) · [验收索引](docs/PHASE_18_EXPERIMENTS.md) · [测试报告](docs/PHASE_18_TEST_REPORT.md) · [交付](docs/PHASE_18_FINAL_REPORT.md)

## Phase 17 · MoE 与 MLA 部署预算 · Simulation

打开「参考实验」，保留 8 GiB 虚拟 GPU，定位操作系统登记 SGLang。用全 32 层 FP16、上下文 8192、并发 1，按顺序运行「合成 GQA · 4B」「合成 MoE GQA · 4B」「合成 MoE MLA · 4B」，每次先 Reset 或 Stop 再改模型。

- 前两次权重都是 8,000,000,000 B，缓存都是 1,073,741,824 B，缺 483,807,232 B。MoE 的每 Token 激活 1.6B 不抵扣其余专家的驻留权重。
- MLA 保持相同权重和专家配置，使用独立压缩向量及位置键，缓存 301,989,888 B，余 287,944,704 B。展开运行对照可查少用的 771,751,936 B。
- 展开模型架构可查看 DeepSeek-V3 的只读参考。vLLM 按单序列 16 槽取整；SGLang 逐 Token 计槽。8 GiB 样本的单序列上限分别为 16000 和 16003。
- 保存高级模型及轨迹后，重开仍处于停止状态，可独立重放。所有数字均为离线模型结果；真实权重格式、运行时额外开销、吞吐和兼容性未知。

[架构与限制](docs/architecture/MODEL_ARCHITECTURES.md) · [验收索引](docs/PHASE_17_EXPERIMENTS.md) · [测试报告](docs/PHASE_17_TEST_REPORT.md) · [交付报告](docs/PHASE_17_FINAL_REPORT.md)

## Phase 16 · 推理框架对照 · Simulation

在「参考实验」打开合成 GQA · 4B，GPU 8 GiB；保持全 32 层、FP16、并发 1，在推理框架中选择 vLLM。用「定位登记操作系统」在实际 RUNS_ON 终点登记 vLLM 和 SGLang，再返回表单。将上下文设为 4497，应用并 Run：vLLM 差 1,462,272 B，实际新增 0 B；Reset 后只切换 SGLang，余 503,808 B，实际新增 8,589,430,784 B。对照窗口区分需求、预算及实际分配。保存时可附轨迹，重开仍是停止状态。

|框架|Lab 能力|
|---|---|
|llama.cpp、Ollama|原有模拟：CPU、部分 GPU 层与适用的 KV 设置|
|vLLM、SGLang|单卡全层 FP16；分别按 16-Token 块和逐 Token 槽位模拟|
|DeepInfer、TensorRT-LLM|仅对照资料、模型和硬件证据；不能应用或运行|

不启动真实后端、读取权重或探测硬件。`npm run example:phase16` 离线复算；Windows 使用 `npm run desktop:smoke:frameworks` 和 `npm run desktop:smoke:frameworks-restart` 验证 Electron 实窗。[框架与公式](docs/architecture/INFERENCE_FRAMEWORKS.md) · [逐项验收](docs/PHASE_16_EXPERIMENTS.md) · [测试报告](docs/PHASE_16_TEST_REPORT.md)

## Phase 15 · 先预检，再切换微调布局

打开「微调资源」，在共享布局旁查看另一套布局的 B 规格、目标上限及左右受影响字段。切到小布局会原样保留两侧输入；可以只修正左侧并从合法侧进入序列，随后返回修正右侧、比较峰值。切回宽布局会保留最新的 1–2 层，并提示已选 2 / 32 层；只有显式选择全部层才扩回。关闭微调面板不承诺保存临时草稿。

模型的 B 规格表示十亿参数，显存账单 B 表示字节。结果为合成条件估算，未知项不会补零。可运行 `npm run example:phase15` 离线复算；详见[22 项验收](docs/PHASE_15_EXPERIMENTS.md)及[测试报告](docs/PHASE_15_TEST_REPORT.md)。

## Phase 14 · 核对设备、模型与运行

设备同名时，先看名称前的短标识，再用「查看身份」核对类型、原名和完整 ID。连接同时列出方向与边 ID，分配列出 ownerId。Tab 到按钮，Space 或 Enter 展开，再次激活返回原处。设备改名不会改变绑定。部署里的模型设备和模型元数据分别选择。

元数据末尾的 B 表示十亿参数。参考模型沿用标称规格，如 Qwen3-0.6B，展开可核对目录的 751,632,384 个元素。合成 GQA · 4B 仍提交 `gqa`。自定义模型按登记参数计数，微调布局按基础参数计数。约数保留三位有效数字。账单里的 B 表示字节。工作台与微调资源全流程统一深色。

按下文搭建后，缺少 LOADS 可预选两端，缺少软件可直达 OS 对应登记按钮。两者都需手动确认。显存不足时走「查看检查依据 → 定位 → 查看身份 → 收起身份 → 返回来源 → 返回来源」，依次回到事件 #5 和原摘要。重跑后按运行号区分同号事件。只在虚拟 Shell 内用 `config set gpuLayers 0`，断开主机到 GPU 后 Run，未挂载不会判为恰满。只换 GPU 连接时，GPU 关系失效，RAM 证据完整时仍能比较。

运行 `npm run example:phase14`，Windows 构建后依次运行 `npm run desktop:smoke:identity` 与 `npm run desktop:smoke:identity-restart`。[任务书](docs/roadmap/PHASE_14_GOAL.zh-CN.md) · [验收索引](docs/PHASE_14_EXPERIMENTS.md) · [实测与截图](docs/PHASE_14_TEST_REPORT.md) · [交付](docs/PHASE_14_FINAL_REPORT.md)

## Phase 13 · 在部署工作区定位一次失败

使用 Node 24.16.0。新工作树先运行 `npm ci --ignore-scripts --no-audit --no-fund` 和 `node node_modules/electron/install.js`，然后 `npm run desktop:build`、`npm run desktop`。Windows PowerShell 可以使用 npm.cmd。

1. 点「新建」。从设备库添加虚拟主机、CPU、GPU、RAM、操作系统、引擎、模型。保持 GPU 8 GiB、RAM 16 GiB。在操作系统设备里选 windows，并点「登记 llama.cpp」。
2. 在左侧依次连接主机 → CPU、GPU、RAM、操作系统（四条 CONTAINS），引擎 → 操作系统（RUNS_ON）和引擎 → 模型（LOADS）。可以故意少连最后一条。此时 Run 被拒绝，右侧可以预选缺线两端，仍需自己点「连接设备」。
3. 右侧「部署方案」选择实际引擎和模型设备。设 llama.cpp、gqa、fp16、上下文 8192、并发 1、GPU 层 32，应用部署后 Run。
4. 读右侧「还差 483,807,232 B」。查看检查依据或直接定位 GPU。检查时需要 9,073,741,824 B，整次提交取消，所以当前新增为 0 B。选中设备也能回查关联事件。用「清除筛选」「跟随最新事件」「返回来源」恢复浏览。
5. 将 GPU 容量改为 12 GiB，点「应用设备」，再 Run。在「上次 / 本次对照」中确认预算差变为 +3,811,160,064 B。Stop 后当前分配归零，历史新增仍为 9,073,741,824 B。未挂载存储时只确认内存检查，真实吞吐和延迟均未测量。

快捷路径可从「参考实验」开始，只在窗口内的 Deployment Shell 逐行输入以下虚拟命令。

```text
config set context 8192
simulate
gpu set --vram 12GiB
simulate
service stop
```

`npm run example:phase13` 可离线查看同一流程和缺线、压力、内存不足的结构化账单。[操作与逐项验收](docs/PHASE_13_EXPERIMENTS.md) · [测试记录](docs/PHASE_13_TEST_REPORT.md) · [交付范围](docs/PHASE_13_FINAL_REPORT.md)。工具栏仍提供场景 A/B、批量实验、报告复核、采样和微调资源，右侧保留虚拟配置、故障、布局与张量清单。
A Packet Tracer-inspired local LLM deployment simulation platform with virtual hardware, interactive CLI, visual topology, resource estimation, and event-driven simulation, without downloading or running model weights.

## Phase 9 · 训练配置序列 · Simulation

在 Windows 桌面打开「微调资源 · Simulation」，从任一有效 LoRA / QLoRA 方案选择「从此方案创建序列」。第一行复用源方案的估算；布局、方法、rank 等条件和预算固定。节点可调整微批、序列长度、梯度累积及激活策略。追加、复制、编辑、移动和删除会按当前顺序重算，允许重复配置，最多 16 行。

1. 选择「载入示例」。示例独立使用宽布局 QLoRA、8 GiB 容量、512 MiB 预留，不覆盖双方案。第 3 行首次越界 162,013,184 B；第 7 行才是最大峰值（8,349,294,592 B）。
2. 比较第 2、3 行：有效批量都为 8，标称 Token 都为 32,768；微批从 2 到 4、累积从 4 到 2，保存激活增加 2,147,483,648 B。复制第 3 行并将副本设为分段重计算，可在同一批量与 Token 数下恢复；原示例第 4 行展示同样的替代设置，余量为 2,656,559,104 B。第 5 行只改累积，峰值不变。
3. 重载示例，把第 2 行的激活策略设成未知。第 3 行仍确定超预算，但首次位置未定；未知的峰值不是零。恢复第 2 行，再将第 3 行移到最前，结论变为「起始即超预算」。
4. 返回双方案会丢弃临时序列，左右输入、项目及 A/B 资源账本保留。也可以随时返回并从另一侧重新建立序列。

并排的前反向与更新条从同一零点比较；不相加，也不连接成连续曲线。节点是彼此独立的稳定更新窗口；关闭下述对照时，不计算点间暂存开销，不预测真实训练结果或 OOM。详见[估算与判定规则](docs/architecture/ADAPTER_MEMORY.md#phase-9-有序配置与首次越界)。

离线复算：`npm run example:phase9`（默认、早期未知、下界越界、主导换位）。核心与示例：`npm run check`，以及 `example`、`example:phase3`、`example:phase4`、`example:phase5`、`example:phase7`、`example:phase8`、`example:phase9`。Windows 用 `npm.cmd run desktop:build`、`npm.cmd run desktop:smoke:sequence` 与 `npm.cmd run desktop:smoke:sequence-restart`；也应保留既有桌面、复核、采样与双方案 smoke 及重启验证。提交前运行 `git diff --check`。

## Phase 8 · 微调资源 · Simulation

默认用一张 **8 GiB 虚拟 GPU**（预留 512 MiB）对比 LoRA 与 QLoRA。两侧在同一合成 GQA 布局上训练相同的 6,815,744 个适配器参数；左侧超预算 4,465,369,088 B，右侧剩余 3,596,083,200 B。右侧使用合成 4-bit 冻结权重编码，差异主要来自冻结权重；量化元数据和临时反量化缓冲均单独可查。

1. 按下方命令启动桌面，直开「微调资源 · Simulation」，不必打开项目或模型。查看 V 投影：输入 4096，输出仅 1024，rank 16 时每层 81,920 个参数。
2. 右侧设序列长度 4096、微批量 4，逐层保存超出 162,013,184 B。改成每四层分段重计算，转为剩余 2,656,559,104 B。
3. 查看右侧「微批量边界」：逐层保存最大为 3（4 失败），分段重计算最大为 11（12 失败）。查找只改变候选微批量，不修改当前输入。
4. 在高级设置将右侧前反向额外工作区设为未知，结论变为「证据不足」。可恢复默认后返回，原工作区保持不变。

用 `npm run example:phase8` 离线复算；Windows 窗口验证使用 `npm run desktop:smoke:adapter` 和 `npm run desktop:smoke:adapter-restart`。这是合成资源估计，不读取模型、训练数据或真实 GPU，不保证真实训练可行。详见[公式与适用范围](docs/architecture/ADAPTER_MEMORY.md)。

## Windows 桌面 · Simulation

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

打开 examples/phase3-resource-reference.llmlab 查看同一合成模型的缓存差异。支持块格式分析、K/V 分项、按整数反查上下文、规则版本以及可迁移的场景文件。运行 npm run example:phase3 可在不启动 GUI 的情况下复算。详见 [离线实验](docs/PHASE_3_EXPERIMENTS.md)、[测试报告](docs/PHASE_3_TEST_REPORT.md) 和 [交付报告](docs/PHASE_3_FINAL_REPORT.md)。

## Phase 4: 离线批量实验 · Simulation

在 Windows 应用中打开 examples/phase3-resource-reference.llmlab，选择「批量实验 · Simulation」，导入 examples/phase4-*.llmplan 之一，先校验、预览，再显式运行。支持上下文、并发与 GPU 卸载层数；可取消、检查每个点、确认应用到同一可编辑场景并手动 Run。JSON 与 Markdown 是脱敏的只读报告。运行 npm run example:phase4 查看同核心的四组离线示例；详见 [实验手册](docs/PHASE_4_EXPERIMENTS.md)。

## 离线报告复核

在 Windows 桌面打开「报告复核 · Simulation」，选择两份完整的 v1 JSON 报告。例如，左侧选择 [pressure-left.json](examples/report-review/pressure-left.json)，右侧选择 [pressure-right.json](examples/report-review/pressure-right.json)。选中 8472 行，查看相同显存需求下左侧刚好满足预算、右侧缺少 1 B 的原因。

可以交换左右、查看单侧采样值，或将对照摘要另存为 JSON 或 Markdown。复核不修改原报告或工作区。运行 `npm run example:phase5` 可在终端复算同一组数据。详见[操作与验证](docs/PHASE_5_EXPERIMENTS.md)和[比较格式](docs/architecture/REPORT_COMPARISON.md)。

## Phase 7 · 推理参数与 Token 采样可视化

Windows 先运行 npm.cmd run desktop:build，再运行 npm.cmd run desktop。打开「采样实验室 · Simulation」，保持默认 Seed 1000，点「同步采样」。同一个 u≈0.6236204：左温度 1.00 选「雨」，右温度 0.50 选「云」。两侧最高分仍是「云」，但累计区间不同。点击「为什么」查精确数值。npm run example:phase7 可离线复算，不启动桌面。不需要项目文件、外部数据或真实模型。

[操作与验收](docs/PHASE_7_EXPERIMENTS.md) · [采样规则](docs/architecture/TOKEN_SAMPLING.md) · [最终报告](docs/PHASE_7_FINAL_REPORT.md)


## Phase 10 · 配置切换显存 · Simulation

在「微调资源 → 载入示例 → 配置序列」选择第 6 行，展开「切换显存」，再点「使用 320 MiB 示例」。前一行与当前行组成有向切换 5 → 6。有效预算是 8,053,063,680 B。旧、新稳定峰值都在预算内；先释放旧工作区的切换峰值是 7,957,127,168 B（余 95,936,512 B），先申请新激活缓冲则是 8,091,344,896 B（超 38,281,216 B）。
点击任一步可以核对申请、释放及存活分项。暂存 256 MiB 时两种顺序均未超，448 MiB 时均超；选择「大小未知」后只能显示确有证据的下界，取消未知会重新校验原草稿。缩放与单位不会抹去原始字节。

「原始稳定节点结论」与「包含切换的路径」分别定位。完整七行例子的稳定首次超限为节点 3，两种顺序的路径首次超限为切换 2 → 3，不能把示范的 5 → 6 当作全程首次。先释放路径最高是节点 7；先申请路径最高是切换 6 → 7。返回双方案会丢弃临时状态。相同配置也按重新准备缓冲的假设建模，不涉及真实训练、分配器或硬件安全保证。

[npm run example:phase10 的算例与复现实验](docs/PHASE_10_EXPERIMENTS.md) · [显存生命周期与证据规则](docs/architecture/ADAPTER_MEMORY.md#phase-10-切换显存) · [验收与交付](docs/PHASE_10_FINAL_REPORT.md)


## Phase 11 · 暂存临界值 · Simulation

在「微调资源 → 配置序列 → 切换显存」中展开「暂存临界值」。默认分析完整路径，含每个稳定节点和相邻切换窗口。原七节点示例两种分配顺序在 0 MiB 都已超限；最早是稳定节点 3，单调暂存无法解决。选第 6 行并切到「仅分析相邻两行」时，保留原 5 → 6 的编号和位置，分析两个稳定端点加上这个切换，不裁剪原序列。

|分配顺序|最后可行|第一个超限|最后余量 / 首超缺口|
|---|---:|---:|---:|
|先释放旧工作区|411 MiB|412 MiB|516,096 B / 532,480 B|
|先申请新缓冲|283 MiB|284 MiB|516,096 B / 532,480 B|

局部 0–283 MiB 两种均未超，284–411 MiB 只有先释放未超，412–16,384 MiB 两种均超。214 MiB（先申请）和 342 MiB（先释放）分别出现节点 6 和切换 5 → 6 峰值并列；换位不是超限，峰值也不是路径中的最早越界位置。点击整数区间、临界点、当前值或单独输入一个整数可以临时核查，预览不会改写 Phase 10 的实际暂存。使用 320 MiB 示例会明确替换原值，可恢复最近一次有效自定义值。

当配置缺项时只保留能证明的下界或范围，未知不视为可行。该分析是两套固定合成生命周期的条件结论，不能作为真实训练或硬件的安全保证。

[离线实验与 20 项验收](docs/PHASE_11_EXPERIMENTS.md) · [计算架构](docs/architecture/ADAPTER_MEMORY.md#phase-11-暂存敏感性) · [交付报告](docs/PHASE_11_FINAL_REPORT.md)


## Phase 12 · 虚拟 GPU 最小容量 · Simulation

在「微调资源 → 配置序列 → 切换显存 → 暂存临界值」打开「需要多大显存」。七节点示例在 8 GiB 总容量、512 MiB 预留、0 B 其他占用、320 MiB 暂存下，先释放至少需 8,886,165,504 B，先申请至少需 8,997,314,560 B；对应缺口 296,230,912 B 和 407,379,968 B。两种顺序首次越界都在切换 2 → 3，而限制位置分别在节点 7 和切换 6 → 7。

选第 6 行并切到「仅分析相邻两行」，原 5 → 6 先释放余 72,867,840 B，先申请缺 38,281,216 B。展开限制位置或用「验证最小容量」核对阈值前后 1 B；验证只改变临时总容量。未知只显示可证下界，已知要求超过 128 GiB 则域内无解；所有数字只适用于给定合成假设。退出后不修改原预算、S 或项目。

[操作与 20 项验收](docs/PHASE_12_EXPERIMENTS.md) · [计算架构](docs/architecture/ADAPTER_MEMORY.md#phase-12-虚拟总容量诊断) · [交付报告](docs/PHASE_12_FINAL_REPORT.md)

## Phase 26 · 实验保存与复现 · Simulation

在请求调度区完成比较后，点「保存实验」为当前结果命名。此时记录仅收录到工程内存，需通过「工程 → 保存 / 另存为」写盘。也可从「实验工具 → 已保存实验」管理记录和按原条件复算。重开后每条都是未复核，原临时队列和比较不会自动恢复。

「载入到当前场景」先核对当前已应用条件，再只带入调度视角和输入；确认后仍须手动比较。原记录不被改写。带记录的文件是 v7，旧客户端不能打开；删除全部记录后可另存为对应的基础格式。该功能不恢复活动缓存，也不测量真实性能。

[复核操作及合成示例](docs/PHASE_26_EXPERIMENTS.md) · [测试索引](docs/PHASE_26_TEST_REPORT.md) · [交付状态](docs/PHASE_26_FINAL_REPORT.md)

Phase 27 候选：[有序虚拟 GPU 分片](docs/architecture/MULTI_GPU_SHARDING.md)复用既有模型成本，按稳定设备 ID 独立核对；多卡不是实际框架支持或硬件性能承诺。


## Phase 29 · 多 GPU 批量实验与方案对比

在正式多卡部署的空闲场景中，从「实验工具 → 批量实验 → 多 GPU 方案对比」固定设备顺序、模型、框架与总卸载层数；显式填写上下文、并发、层向量，预览后运行最多 64 组合。按同 C/P 和检查范围比较单卡需求占比与余量，可选固定 Phase 28 队列评价，支持两行对照、显式应用及 v5 脱敏报告/v3 摘要。离线估算不代表真实硬件性能。见 [Phase 29 操作手册](docs/PHASE_29_EXPERIMENTS.md) 与 [测试索引](docs/PHASE_29_TEST_REPORT.md)。

## Phase 30 · 多模型实例与请求路由

Phase 29 已由 PR #34 合入 main（f43d1d0，合并后三项 CI 成功）。Phase 30 开发候选通过原有实验工具进入「多实例路由」，支持同一虚拟主机多模型/副本、共享物理池的精确驻留与逐卡准入、三策略同源比较、逻辑离线与受限重派、独立路由记录及工程 v10 复核。运行期保持离线模拟。操作见 [实验手册](docs/PHASE_30_EXPERIMENTS.md)，实现规则见 [INSTANCE_ROUTING](docs/architecture/INSTANCE_ROUTING.md)，最终验收以 [测试报告](docs/PHASE_30_TEST_REPORT.md) 为准。


## Phase 31 · 多主机部署与集群调度

Phase 30 已审查合入 PR #35，main 71f3f6a，[主线 CI](https://github.com/Polarzen/llm-deployment-lab/actions/runs/51232807303) 三项成功。Phase 31 在「实验工具 → 集群调度」组合独立节点与同模型副本，按实际逐卡预算和双向合成链路比较轮询、最少活跃、资源感知及网络开销优先。支持计算离线/重派、返回交付、节点/链路定位及 v11 配置和历史。参见 [架构规则](docs/architecture/CLUSTER_SCHEDULING.md)、[实验手册](docs/PHASE_31_EXPERIMENTS.md)、[测试报告](docs/PHASE_31_TEST_REPORT.md)。候选状态以实际验收和最终 CI 为准。

## Phase 32 · 跨主机流水线解码

实验工具 → 流水线推理 · Simulation：独立节点、按全局连续层表分片、逐卡共同预检、串行和流水线双列、阶段与方向时间泳道、节点失效和 v12 历史。模型权重/KV/激活缓冲按合成整数规则核算。详见 [实验手册](docs/PHASE_32_EXPERIMENTS.md) 与 [架构](docs/architecture/PIPELINE_PARALLELISM.md)。

## Phase 33 · 张量并行与集合通信

Phase 33 已由 PR #40 合入 main（`04d5338`）。在「实验工具 → 张量并行」打开 TP02 的小整数演示，单步查看分块求和与按序收集。再运行同机四卡的 TP03，比较 TP=1/2/4 的矩阵切分、逐卡显存、计算步与同步通信。TP05 可重排卡序查看跨机方向排队，TP08 可观察归约中断与实发字节。通过「配置与历史」独立复算保存于 v13 的比较。运行 `npm run example:phase33` 生成可打开的合成工程。[实验手册](docs/PHASE_33_EXPERIMENTS.md) · [架构](docs/architecture/TENSOR_PARALLELISM.md)

## Phase 34 · 张量并行与流水线并行

Phase 34 已由 [PR #41](https://github.com/Polarzen/llm-deployment-lab/pull/41) 合入 main（`ce3b39b`）。「实验工具 → 混合并行 · Simulation」把全局层分成阶段，再在每段内切分张量。用 HP02 跟踪一条请求的两份跨段激活和最终反馈，用 HP03 比较两种混合窗口及四卡纯 TP、纯 PP，再从 HP06 的物理方向定位归约和前向争用。本阶段包括逐卡账单、计算离线结算、工程 v14 和历史独立复算。结果以逻辑步及整数 B 表示。[实验手册](docs/PHASE_34_EXPERIMENTS.md) · [架构](docs/architecture/HYBRID_PARALLELISM.md) · [任务书](docs/roadmap/PHASE_34_GOAL.zh-CN.md)

## Phase 35 · MoE 专家并行与 All-to-All

Phase 35 已在独立分支实现，当前为本地验收版本。在「实验工具 → 专家并行 · Simulation」从 EP03 的 C1 第 1 层开始，跟踪两份选择的去向和回送，再比较全副本本地、连续、轮转与手动放置。EP04 改变请求的专家局部性，EP05 检查逐卡显存和准入临界，EP11 对照工程 v15 的冻结历史与当前网络。手册提供独立手算，实测和待验项见[验收记录](docs/PHASE_35_TEST_REPORT.md)与[交付状态](docs/PHASE_35_FINAL_REPORT.md)。[实验手册](docs/PHASE_35_EXPERIMENTS.md) · [架构](docs/architecture/EXPERT_PARALLELISM.md) · [任务书](docs/roadmap/PHASE_35_GOAL.zh-CN.md)
