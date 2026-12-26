# 威胁模型

Phase 17 additionally validates mutually exclusive model geometries, bounded expert arithmetic, known local IDs, and independent cache/ledger evidence. A reference label never grants runtime support, access to a path, or permission to download a model.

保护宿主文件、进程、网络、设备资源，以及模拟结果的完整性。用户在本地运行可信的项目代码和 Node 运行时。命令行文本、虚拟文件、模型字段和项目导入均视作不可信数据。当前 API 的调用者是应用代码，不提供隔离任意 JavaScript 的沙箱。

|输入及风险|控制|证据与剩余风险|
|---|---|---|
|Shell 触发进程、下载或联网|完整匹配白名单，模型名只查本地目录，拒绝管道和附加参数。没有进程、网络或动态执行适配器|[Shell 测试](../../tests/shell.test.ts) 覆盖非法组合、未知选项和系统命令。遵循 [OWASP 避免直接调用系统命令的建议](https://cheatsheetseries.owasp.org/cheatsheets/OS_Command_Injection_Defense_Cheat_Sheet.html)|
|路径穿越、UNC、外部引用|单层内存 Map，读写共用校验，无真实文件回退|测试相对越界、绝对路径、驱动器相对路径、共享路径、编码路径和数据流。持久化将新增信任边界|
|文本注入及终端控制|cat 仅显示内容。拒绝或转义控制序列，配置内容不作命令|测试包含命令的文本和 ESC、C1、双向控制字符。未来多行显示须区分用户内容与可信事件|
|恶意数值、旧快照和部分提交|整数字节、上下文与并发上限、已知键、完整校验后替换、克隆快照|[领域测试](../../tests/domain.test.ts) 和[会话测试](../../tests/lab.test.ts) 覆盖极值、失败回滚、重放和释放|
|估算失真|合成目录，事件标注来源及规则。未知项不写成真实性能|[参考实验](../PHASE_0_TEST_REPORT.md) 仅验证计算。就绪不保证真实设备能运行|
|开发依赖与 CI|锁定摘要与 Action SHA，PR 只读，不持久化凭据，不运行安装脚本|仍需信任审查过的编译器、检查器与 CI 环境。升级前检查新增二进制和传递依赖|

当前无远程用户或服务监听。超长本地输入与无界文件数量可耗尽进程内存；新增粘贴、导入或 IPC 入口前应限制每条消息、文件数、字节总量和解析深度。进程被本机其他恶意代码接管超出本原型保证。

## Phase 4 additions

Threats: duplicate JSON keys, invalid UTF-8, over-budget input, malicious textual markers, stale confirmation, leaked external allocations, report/plan format confusion, and failed atomic replacement. Controls: strict parser, preflight, isolated Workspace and bounded yield, identity/revision check, typed whitelisted projection, sender-checked fixed IPC and local-file checks. Native dialogs choose endpoints; the renderer cannot pass paths. Windows Electron evidence covers denied invalid files, canceled dialog, atomic failure, explicit apply, and restart. This does not claim full OS monitoring, a third-party audit or real-inference security.

## Phase 5：不可信报告与摘要

外来结构、重复键、异常数字、不可解设备引用和矛盾证据均在受限入口校验。主进程保留受控输入身份和每侧版本；路径不进渲染器。系统对话框、来源检查、文件上限、链接和同目录临时替换分别保护入口和出口。报告文字无链接、HTML、网络或命令能力。未解决报告签名、真实测量及模型身份等边界。

## Phase 7：纯本地数值与工作区隔离

风险是无效数字误推进、轨迹混写、计时器过期回写或合成数值冒充真实推理。使用有界输入、纯算法、独立左右随机流、有限步数、受上限约束的独立计数、无效草稿暂停和视图卸载清理。隐藏的工作区不可交互；已有项目及报告输入保护不改变。无外部采样数据入口或新增 IPC。真实运行环境与质量不在证据范围内。

## Phase 8：合成训练资源估计

|风险|控制与剩余边界|
|---|---|
|非法形状、秩、范围或超大输入导致错误估计或资源耗尽|固定合成几何、有限整数与枚举、目标去重、受检整数运算；符号计数不分配权重大小的数组，微批候选限于 1–64|
|未知开销或舍入掩盖超预算；无效草稿沿用旧结论|已知下界与条件峰值分开，显式零不同于未知，判定使用字节整数；无效输入不得呈现为当前有效结果|
|视图操作改变部署、采样或已有文件|独立内存状态与入口互斥；不走 Workspace 分发、执行或恢复路径，无新增 IPC、宿主读写、网络或后台任务|
|仿真通过被误认为真实训练许可|显示合成编码、假设、排除项与未知开销。真实框架行为、测量峰值、训练时间及质量均不在证据范围内|

## Phase 13 · 部署诊断

同名设备、复用 ID、旧事件号与相互矛盾的目标可能造成误定位。解析器按实际边选择，冲突时停止跳转。删除提交会锁定历史失效标志。运行摘要不保存完整诊断输入、Shell 原文、用户文件或环境变量。查看与缩放不执行 Workspace 动作，修复需用户显式提交，原子校验和所有者限制保持不变。

## Phase 18 复核

前缀字段、固定规则和外部报告均不可信。保持严格版本、重复键、大小与深度限制；复核重算数据，轨迹在隔离工作区重放。大并发为常数级槽数计算和有界 DOM。Windows 生产验收脚本只对临时测试实例使用本地自动化，未改变应用默认安全配置。

## Phase 34 · 混合并行工程

v14 的配置、归档和外部证据均按不可信本地输入处理。复用受控文件入口和严格 JSON，校验大小、重复键、深度、版本、场景引用、物理设备和证据范围，成功后才替换当前工程。超大逻辑步用事件定位，按输入量和文件额度限制开销。运行、确认和复算需匹配活动会话，复算逐字段核对规则内一致性。文件身份认证和真实性能测量在仿真范围之外。[工程格式](../architecture/PROJECT_MIGRATION_AND_REPLAY.md)
