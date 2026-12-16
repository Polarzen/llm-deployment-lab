# Phase 13 · 部署诊断验收索引

[操作起点](../README.md) · [任务书](roadmap/PHASE_13_GOAL.zh-CN.md) · [测试记录](PHASE_13_TEST_REPORT.md) · [草稿 PR #16](https://github.com/Polarzen/llm-deployment-lab/pull/16)

打开 PR 最新提交的 Simulation 工作流，下载 windows-desktop-evidence。下表中的 PNG 和 JSON 均指包内 dist/desktop-smoke。核心断言见 [D](../tests/deployment-diagnosis.test.ts)，桌面实测见 [W](../desktop/diagnosis-smoke.cjs)，[示例](../examples/phase13.ts) 用受限解释器执行四组独立输入。D 中的测试标题包含编号。W 首轮从空白出发，第二进程沿用相同用户数据目录重新搭建。每次在正常窗口暂停并继续到失败，复位后在窄窗重跑同一失败，再改为 12 GiB。因此最终保留运行 2 和 3。

|编号|输入与期望|实测与结论|证据|
|---|---|---|---|
|P13-01|原 5 → 6、320 MiB，范围外 null 或微批 0 应等价；虚拟草稿不丢失|两种次序门槛 8,517,066,752 / 8,628,215,808 B；范围内和完整模式拒绝。草稿文本、选区 1–6、按钮状态与 51 控件保持。通过|[容量测试](../tests/adapter-capacity.test.ts)、phase12-project-isolation.json|
|P13-02|空白添加七设备，设置 Windows、登记 llama.cpp、配置 gqa fp16 8192 / 1 / 32，六条边应可运行|实际创建七个唯一 ID，先五边再补 LOADS，逐条验证有向端点后启动。通过|W、p13-built.png、phase13-normal-process.json 的 ids 和 edges|
|P13-03|无 LOADS 启动应拒绝，无事件、修改或覆盖历史|INVALID，空白路径 revision 保持 15，表单预选 engine → model，人工确认。参考路径重连同 ID 后 ready，旧绑定失效。通过|D、W、p13-loads.png|
|P13-04|依次缺少部署、主机、CPU、RAM、GPU、引擎、模型、OS、连接或软件，按核心顺序拒绝|核对首个原因、已知对象或期望端点和原始消息，每次拒绝后快照不变。通过|D 的 shared preflight|
|P13-05|8 GiB 无故障，目标 virtual-deployment 应落到本次 GPU|#5 检查，#6 GPU_MEMORY_EXCEEDED，缺 483,807,232 B，定位选中 GPU 和主机的 CONTAINS。通过|D、W、p13-failure.png、p13-ledger.png|
|P13-06|GPU 4,268,435,578 B，预留 100 B、其他所有者 23 B，16 层应差 1 B|GPU 权重 4,000,000,000 B、KV 268,435,456 B。RAM 虽满足也不提交，原账本未变。通过|D 的 other owners|
|P13-07|扩至 12 GiB，需求不变，Stop 释放当前分配|待验证后 ready，两个 #6 各属一轮。差额增加 4,294,967,296 B，新增 9,073,741,824 B，停止后当前 0 B。通过|D、W、p13-comparison.png、phase13-results.json|
|P13-08|4096，load1 对 GPU 施加 67,108,864 B，禁用后应修复|#5 命中、#6 检查、#7 失败，有效可用 8,522,825,728 B，差 −14,045,184 B → +53,063,680 B。通过|D、示例 pressure|
|P13-09|0 GPU 层与 4 GiB RAM，另测 1 B 存储及未知文件|RAM 缺 4,241,903,616 B，指向 RAM。gqa 存储超限指向 disk-link，qwen3-0.6b 大小未知，未挂载亦未验证。通过|D、示例 ram、W|
|P13-10|GPU 不可用、缺 kvHeads、引擎冲突、双池压力|按真实终态定位 GPU、model 或 engine。不可用和未执行无差额。压力按 a、z 生效，GPU 可用量最低为 0。通过|D、旧 13-fault-combination.png|
|P13-11|同名 GPU、替换连接、删除后同 ID 重建、诊断冲突|Workspace 拒绝第二张 GPU，独立拓扑解析按连接顺序选择。冲突无定位，删除后旧记录锁定失效。通过|D 的 duplicate names 和 P13-03|
|P13-12|筛选错误后进入检查，切换设备再筛选警告|提示 #5 被隐藏，解除后定位；GPU 反查仅 #5、#6。空结果不显示旧详情，返回恢复事件按钮焦点。通过|W、p13-ledger.png|
|P13-13|Run、Step、暂停继续、simulate、直接 llama-server|相同有效输入结果相等，直接命令 4096 → 8192，记录生效值；暂停历史为空。通过|D、W|
|P13-14|中途取消、重复 Stop、无软件时直接命令回滚、连续三次、超限|拒绝后快照与历史不变。三次只留 2、3，轨迹可重放。超限禁止计算差额变化。通过|D、W 的 pair|
|P13-15|模型和上下文同时改变、不同 GPU、缺证据|识别两项设置变化，不同模型或设备、超限证据返回 null，界面显示不可比。通过|D、phase13-results.json 的 diff|
|P13-16|冻结 A、复制 B、切回、过期 tick、隔离试算|B 初始无记录；A 可运行不可编辑；旧 revision 拒绝，隔离运行未污染源历史。通过|D、[原桌面回归](../desktop/smoke.cjs)|
|P13-17|定位前后比较工程、草稿、revision，重新载入附轨迹工程|查看前后 revision 25，复位后保存字节一致。设备和虚拟草稿保留，导入重放无现场记录。通过|D、W、phase13-normal-process.json|
|P13-18|1040×760 DIP，125%，键盘进入检查、设备、返回和编辑|本地内容 1026×697 DIP，页面宽和滚动宽同为 821 CSS px。焦点可见，重跑和对照可达。通过|W、p13-narrow-failure.png、p13-narrow-comparison.png|
|P13-19|独立进程重新打开，先检查记录为空，再重建|原始角色、边、所有者各轮先断言，再映射。正常与重启业务 JSON 逐字节相同。通过|W、phase13-*-process.json、phase13-restart.json、p13-restart-fresh.png|
|P13-20|双平台核心及 11 个示例、Windows 16 个旧窗口与 2 个新入口、范围审查|本地全部通过。远端按最新 head 的双平台作业、归档与审查判定，见 PR 动态记录|[检查](https://github.com/Polarzen/llm-deployment-lab/pull/16/checks)、[工作流](../.github/workflows/ci.yml)、[报告](PHASE_13_TEST_REPORT.md)|

## 独立反例

每次重新载入「参考实验」，保持默认 4096。只在 Deployment Shell 里输入命令。缺线可用左侧断开引擎到模型的连接。压力用 `fault add vram-pressure load1 gpu 67108864`、`simulate`、`fault disable load1`、`simulate`。RAM 路径将 GPU 层改为 0 并应用部署，再把 RAM 调到 4 GiB 并应用设备，然后 Run。无须操作真实系统或加载权重。
