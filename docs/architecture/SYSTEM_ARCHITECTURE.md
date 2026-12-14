# 系统架构

```text
当前 CLI → Shell.execute ─┬→ Lab.update / reset → Config
未来 GUI / 配置编辑器 ────┘           ↓
                          Lab.step / run → 领域计算 → 事件和诊断
               pwd / ls / cat → Lab.files（会话文本）
```

[CLI](../../src/cli.ts) 只做逐行 I/O。[Shell](../../src/shell.ts) 定义语法，不能调用进程或解释脚本。[Lab](../../src/lab.ts) 是会话边界，方法组成 Action Dispatcher。无需再建一层命令总线。[domain](../../src/domain.ts) 处理输入约束、模型目录和纯计算。依赖方向始终朝领域层，仿真不依赖终端或浏览器。

## 视图接入契约

1. 一个工作区创建一个 Lab，将同一实例传给 Shell 和视图控制器。显示 Simulation 标识、当前配置与事件详情。只读查询不触发重算。
2. 拖动容量控件时提交完整 hardware 副本。命令修改 context 走同一验证路径。失败保留原值并把错误关联到控件或命令。成功后重新读取配置，失效的运行结果不可继续显示。
3. 手动模式由用户推进事件。未来 Realtime 在提交成功后自动运行同一引擎，独立展示新结果。并发 UI 的旧响应须以 revision 丢弃。当前 CLI 不做后台重算。
4. 桌面首版在隔离的 renderer 内运行纯领域逻辑。只将明确的项目导入导出能力交给主进程，校验来源、长度、schema 和文件选择。不得暴露通用 IPC、系统路径或真实终端。

[可运行组合测试](../../tests/integration.test.ts) 以 API 调用代替视图，验证修改、读取、失败和重放。图形渲染及桌面 IPC 尚未验证。
