# Phase 2 测试报告

## 本地验证入口

Windows 11；本机 Node.js 24.16.0，Electron 45.7.0。开发运行时来自锁定包并按官方校验流程安装。没有下载模型或使用实体 GPU 进行推理。命令在开发工作树执行：

```console
npm.cmd run check
npm.cmd run example
npm.cmd run desktop:build
npm.cmd run desktop:smoke
```

本地结果：67 项核心测试全通过，示例、桌面构建和 Windows Electron 冒烟均退出 0。离线冒烟包含四种配置来源、五类故障及其组合、A/B、轨迹重放、坏文件与失败保存隔离。

核心套件包括类型检查、Biome 格式/Lint、独立公式与守恒算例、配置来源、项目格式、重复键、故障排序、生命周期、隔离和重放。资源期望由整数算式给出，不从被测函数生成期望数据。桌面冒烟使用真实 Electron 窗口、DOM、Workspace、项目编码/解码、IPC 和文件操作；测试替身只提供对话框的选择/取消和确认结果。它不覆盖手工文件对话框操作。

## 桌面证据索引

Windows 冒烟将截图写入忽略的 `dist/desktop-smoke`，CI Windows job 成功后上传同名的证据包。截图不入库。

| 文件 | 证据 |
| --- | --- |
| 04-config-preview.png | 草稿前后差异及确认前的预览 |
| 05-fault-recovery.png | 压力故障、缺口与受控恢复 |
| 06-ab-comparison.png / 07-ab-repair.png | A/B 和显存修复 |
| 08-trace-replay.png / 09-trace-mismatch.png | 真实重放及首个诊断差异 |
| 10-config-origin.png | 字段来源和规范结果 |
| 11-resource-evidence.png / 12-block-layout.png | 资源依据和两种张量布局 |
| 13-fault-combination.png | 两个故障的确定性顺序 |

Electron 在本地报告过缓存目录访问警告。记录真实退出码和最终断言；不要把缓存日志当作测试失败或忽略真正的断言失败。渲染证据曾出现陈旧重复帧，后增加独立哈希检查与帧等待。

## CI 与验证边界

工作流 `.github/workflows/ci.yml` 的 Windows/Ubuntu 都按锁文件安装、运行检查与示例。Windows 额外安装已锁定的 Electron，验证构建和桌面，并上传截图。CI 运行 ID 和结果以 PR 检查为准；本地运行不会替代它。

运行行为验证：离线 Electron、无渲染器 `require` / `process`、拒绝外站访问和弹窗、打开坏文档不污染当前项目、保存失败保留旧内容。静态复核：应用运行入口无宿主命令执行，依赖锁文件未因 Phase 2 改动，项目 IPC 不开放任意文件或网络。未做系统级流量捕获、物理设备性能实测，或其他 OS 的 GUI 实机，不据此推断真实运行时兼容性。
