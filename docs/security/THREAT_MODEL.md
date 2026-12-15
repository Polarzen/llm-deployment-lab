# 威胁模型

保护宿主文件、进程、网络、设备资源，以及模拟结果的完整性。用户在本地运行可信的项目代码和 Node 运行时。命令行文本、虚拟文件、模型字段和将来的项目导入均视作不可信数据。当前 API 的调用者是应用代码，不提供隔离任意 JavaScript 的沙箱。

|输入及风险|控制|证据与剩余风险|
|---|---|---|
|Shell 触发进程、下载或联网|完整匹配白名单，模型名只查本地目录，拒绝管道和附加参数。没有进程、网络或动态执行适配器|[Shell 测试](../../tests/shell.test.ts) 覆盖非法组合、未知选项和系统命令。遵循 [OWASP 避免直接调用系统命令的建议](https://cheatsheetseries.owasp.org/cheatsheets/OS_Command_Injection_Defense_Cheat_Sheet.html)|
|路径穿越、UNC、外部引用|单层内存 Map，读写共用校验，无真实文件回退|测试相对越界、绝对路径、驱动器相对路径、共享路径、编码路径和数据流。持久化将新增信任边界|
|文本注入及终端控制|cat 仅显示内容。拒绝或转义控制序列，配置内容不作命令|测试包含命令的文本和 ESC、C1、双向控制字符。未来多行显示须区分用户内容与可信事件|
|恶意数值、旧快照和部分提交|整数字节、上下文与并发上限、已知键、完整校验后替换、克隆快照|[领域测试](../../tests/domain.test.ts) 和[会话测试](../../tests/lab.test.ts) 覆盖极值、失败回滚、重放和释放|
|估算失真|合成目录，事件标注来源及规则。未知项不写成真实性能|[参考实验](../PHASE_0_TEST_REPORT.md) 仅验证计算。就绪不保证真实设备能运行|
|开发依赖与 CI|锁定摘要与 Action SHA，PR 只读，不持久化凭据，不运行安装脚本|仍需信任审查过的编译器、检查器与 CI 环境。升级前检查新增二进制和传递依赖|

当前无远程用户、服务监听和项目文件导入。超长本地输入与无界文件数量可耗尽进程内存。接入粘贴、导入或 IPC 前限制每条消息、文件数、字节总量和解析深度。进程被本机其他恶意代码接管超出本原型保证。

## Phase 4 additions

Threats: duplicate JSON keys, invalid UTF-8, over-budget input, malicious textual markers, stale confirmation, leaked external allocations, report/plan format confusion, and failed atomic replacement. Controls: strict parser, preflight, isolated Workspace and bounded yield, identity/revision check, typed whitelisted projection, sender-checked fixed IPC and local-file checks. Native dialogs choose endpoints; the renderer cannot pass paths. Windows Electron evidence covers denied invalid files, canceled dialog, atomic failure, explicit apply, and restart. This does not claim full OS monitoring, a third-party audit or real-inference security.

## Phase 5：不可信报告与摘要

外来结构、重复键、异常数字、不可解设备引用和矛盾证据均在受限入口校验。主进程保留受控输入身份和每侧版本；路径不进渲染器。系统对话框、来源检查、文件上限、链接和同目录临时替换分别保护入口和出口。报告文字无链接、HTML、网络或命令能力。未解决报告签名、真实测量及模型身份等边界。

## Phase 6：讲义替换、旧结果及隐私

|风险|控制及剩余边界|
|---|---|
|哈希被当作真实性，或清单携带路径|原始字节摘要只验证与给定清单一致；精确键集拒绝自由内容；三文件都显式选择，不读相邻文件。攻击者可一起替换三份文件，原讲义仍需教师确认。|
|旧快照跨会话写入或误覆盖|主进程保存重新判定、记录代次，清空及切换使异步结果失效；受控本地输入保护及同目录临时写入。测试不等于防范操作系统已被攻破。|
|隐私材料进入证据单或结果被当作成绩|只输出核对后的有限字段、枚举、数字及完整摘要；不输出原路径、报告正文、任意理由或身份。摘要会关联同一合成样本；本会话查看参考无法认证独立完成。|

## Phase 7：纯本地数值与工作区隔离

风险是无效数字误推进、轨迹混写、计时器过期回写或合成数值冒充真实推理。使用有界输入、纯算法、独立左右随机流、有限步数、受上限约束的独立计数、无效草稿暂停和视图卸载清理。隐藏的工作区不可交互；已有项目及课堂输入保护不改变。无外部采样数据入口或新增 IPC。真实运行环境与质量不在证据范围内。
