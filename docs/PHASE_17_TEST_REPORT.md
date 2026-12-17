# Phase 17 · 测试报告

## 独立算例与实际 CLI

Windows 11 Home 26200 / Node 24.16.0 / npm 11.13.0。所有内存数字来自离线虚拟账本；没有读取或运行模型权重。基线 main `b159313e548b03bbdb9aa75e382ae21aa7806c87`、Phase 16 PR #19 和 Windows/Ubuntu [主线检查](https://github.com/Polarzen/llm-deployment-lab/actions/runs/49943834186) 已核对。基线五个回归断言先失败，修复后同一组断言通过。

|引擎|模型|上下文|实际模拟 KV B|实际模拟余量 B|实际新提交 GPU B|
|---|---|---:|---:|---:|---:|
|SGLang 或 vLLM|GQA / MoE GQA|8192|1,073,741,824|−483,807,232|0|
|SGLang 或 vLLM|MoE MLA|8192|301,989,888|287,944,704|8,301,989,888|
|SGLang|MoE MLA|16001|589,860,864|73,728|8,589,860,864|
|vLLM|MoE MLA|16001|590,413,824|−479,232|0|

按整数公式独立核对每槽 32,768 + 4,096 B。上表来自 `npm run example:phase17`；该入口还输出容量上限与后继点。源模型与精确字节的不同含义见[架构文档](architecture/MODEL_ARCHITECTURES.md)。

## Windows 与 CI

新增入口：`npm run desktop:smoke:architectures`、`npm run desktop:smoke:architectures-restart`。后者先验证真实保存文件与重放，再重新进行三套窗口操作。Production 使用 `npm.cmd run desktop`，不读取测试夹具的预期结果。独立的过程结果及旧入口、双平台 CI 状态以本分支经过检查的最终结果和 PR 检查记录为准。未记录的实窗行为不算通过。

### 已获得的本地结果

- `npm.cmd run check`：224 项通过，0 失败、0 跳过；Phase 17 CLI 验证了隔离轨迹重放、容量后继点与故障修复。
- 两个 Windows Electron 45.7.0 进程 PID 22092 / 71124；两份规范化结果 SHA-256 均为 `98bd7672e341e8f95774939ffaf64f56dbbe6b2c2cc317fbb5d58ec9e236620f`。分别记录三种窗口的焦点，覆盖微调面板出入、DeepInfer 预检返回和草稿保留；另验证打开 v2 后取消保存仍绑定 v2，成功保存才绑定 v5。内容区为 1380×900、1040×760、1040×760；125% 时 CSS 视口 832×608。
- 初始实窗尝试发现 summary 键盘激活与存档漏选轨迹；显式键盘处理、勾选附带轨迹后，正常与重启入口通过。旧失败日志不计入成功轮次。首次远端 CI Ubuntu 通过，Windows 在旧身份测试的精确目录断言处发现尚未列入两个新样本；保留旧目录所有断言并精确增补两项。生产窗口是独立验收，不用此结果代替。
