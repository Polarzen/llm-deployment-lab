# Phase 6 测试报告

## Windows 本地实测

- Windows 开发机，Node 24.16.0、Electron 45.7.0。Phase 5 合并基线 npm.cmd run check：103 通过 / 0 失败 / 0 跳过。新分支同一入口：114 通过 / 0 失败 / 0 跳过，完整保留历史断言。
- npm.cmd run example、example:phase3、example:phase4、example:phase5、example:phase6 均完成。四套课堂示例只读取列明的静态文件，输出对照和负例；用于模拟验证的目录样本生成器仅在测试阶段显式运行。
- npm.cmd run desktop:build；既有 desktop:smoke（包含 Phase 4 入口）、desktop:smoke:restart、desktop:smoke:review、desktop:smoke:review-restart 均实际通过。最后新增入口复测分别输出 PHASE6_DESKTOP_PASS、PHASE6_RESTART_PASS，退出 0。
- Windows 使用真实 BrowserWindow 和 renderer/preload/IPC/读取/写入，断言 DOM、模拟字节与产出。替换的是系统选择对话框；失败注入只作用于测试目录的预置保存目标。检测已打开输入、硬链接、URI、非法 UTF-8、限长与撤销，大小写别名不能覆盖。没有替换判题、哈希或报告解析器。
- 1040×760 DIP 窄窗口，Electron webContents 125% 放大，使用键盘滚动表格并核对抵达末端；无额外页面横向溢出。独立进程不恢复绑定，重新选择四套练习后，各自生成字节完全一致的 JSON。真实窗口实测不等于对所有系统 DPI 配置、读屏或 Linux GUI 完成了验证。
- Electron 在本地运行时输出磁盘/GPU 缓存未能创建的日志。实际进程退出、断言和截图均为独立记录，不靠调整用户权限消除缓存日志。

## CI 及证据

GitHub Actions 的 latest PR head 分别运行 Windows 与 Ubuntu。保留只读权限与现有用例；Windows 追加独立课堂进程。在同一 run 打开 windows-desktop-evidence，截图清单见 [强制实验索引](PHASE_6_EXPERIMENTS.md)。根目录 examples/classroom 中另附由实际课堂导出的 [公开证据单示例](../examples/classroom/evidence-example.md)。Windows 实际运行和 Ubuntu 核心测试分开记录，均不作为真实模型、性能或系统安全认证。
