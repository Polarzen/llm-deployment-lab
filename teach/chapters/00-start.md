# 00 · 我想学什么，怎样开始

[课程目录](../README.md) · [下一章](01-tokens.md) · [本章答案](../answers/00.md)

前置：无｜约 10 分钟（不含安装）｜必修

## 问题与目标
一张写着「8 GiB」的显卡，能放下名字有「4B」的模型吗？学完你能找到场景 A、虚拟 GPU、部署设置和 Run，并知道什么时候还不能回答这个问题。

## 先理解
模型是用一组学到的数值来决定怎样处理输入；部署是把它放进能使用它的环境、配置运行方式和资源；推理是用它处理输入；模拟则只根据给定规则演算配置、事件和资源。这套教材里的 8 GiB 是工程里的虚拟容量，不读取你电脑上的显卡容量，也不会下载模型或生成真实回复。

![参考工作台的四个观察位置（示意，不是截图）](../assets/workbench.svg)

文字版：顶部看场景 A、已应用配置和 Run；左侧看拓扑中的 GPU；右侧「部署」改设置、「诊断」看失败、「资源」看分配；底部看事件。Run 启动模拟；Stop 停止并释放运行分配；Reset 清理本轮状态，不能当作还原任意配置的按钮。

## 先预测
如果我在实验里把 GPU 从 8 GiB 改到 12 GiB，你电脑的真实显存会不会改变？先写一句理由。

## 带领练习
- 先读图：用纸指出四个位置，把「8 GiB」标在虚拟 GPU 上。你可以直接进入下一章。
- 已能打开：另存你的旧实验；顶部「工程 → 参考实验」。这是一个独立练习起点，加载会替换当前工作区。确认出现 A、设备节点和 Run，并且没有自动部署。
- 从源码启动（Windows）：
  1. 下载 [本课固定的 Phase 32 主线源码 ZIP](https://github.com/Polarzen/llm-deployment-lab/archive/3ace565b99ba6ba1455d5319ab718287fce64220.zip)。也可打开 [对应的 GitHub 源码页](https://github.com/Polarzen/llm-deployment-lab/tree/3ace565b99ba6ba1455d5319ab718287fce64220)，选「Code → Download ZIP」。解压到一个新文件夹。本课的菜单和数字以这个版本为准；教材请继续在当前页面阅读，不用在源码 ZIP 里找。
  2. 若尚未安装，去 [Node.js 官方 v24 下载页](https://nodejs.org/en/download/archive/v24)，选与你的 Windows 架构匹配的安装包；项目要求至少 24.12.0。
  3. 用文件资源管理器打开解压后含 `package.json` 和 `package-lock.json` 的那一层。在地址栏输入 `powershell` 并回车。先用 `Get-Location` 和 `Get-Item package.json` 核对位置，再依次输入下列命令。

```powershell
node --version
npm.cmd ci --ignore-scripts --no-audit --no-fund
node node_modules/electron/install.js
npm.cmd run desktop:build
npm.cmd run desktop
```

第一条只检查版本；第二条按锁文件准备依赖，第三条单独准备 Electron；不需要每次都执行，但首次通常要联网。第四条构建桌面资源，源码变更后重做；最后一条启动窗口。看到默认参考场景和空闲状态即到起点。依赖准备完成后，实验过程不访问模型服务。若启动失败，先看[排查表](../troubleshooting.md)，不要删除自己的旧工程；可以继续走纸笔路线。

## 自己试试
- **00-E 解释题**：为什么没有独立显卡也可以通过这套教材读懂显存账单？
- **00-T 迁移题**：终端找不到 package.json，但你明天才能处理安装。现在应核对什么？想先学习，可以直接走哪条路？

## 常见误判
把练习中的 8 GiB 认成 Windows 的真实配置。判断方法是看数字来自工程的设备属性还是系统设置；本课只改前者。
