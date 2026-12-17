# Deployment Shell · Simulation

该终端只在 Lab 内工作。CLI 按行读取，Shell.execute 拒绝字母、数字、下划线、空格、点、斜杠和连字符以外的字符。去掉首尾空格后按连续空格分词，匹配完整命令和参数个数。没有引号展开、重定向、环境替换、脚本或回退执行。未知命令抛错，CLI 显示 Simulation error 并继续。

|输入|语义|
|---|---|
|help、exit|列出命令，结束会话|
|hardware show、config show|读取配置副本，容量以字节显示|
|gpu set --vram 8GiB、ram set --ram 16GiB|非负整数 GiB，拒绝 GB 或小数|
|model list、model select dense|列出或选择合成目录项 dense / gqa|
|config set context 4096、config set parallel 1|单请求上下文和并发请求数|
|config set gpuLayers 0、config set precision int8|0–32 层，fp16 或 int8|
|step、pause、run|推进一个事件并显示详情、请求暂停、从当前队列继续并显示摘要|
|simulate、reset|保留当前配置重算，或恢复初始配置并等待操作|
|pwd、ls、cat example.json|访问[虚拟根](VIRTUAL_FILESYSTEM.md)|

## 兼容解析

只参考 [llama.cpp 84bfd4a](https://github.com/ggml-org/llama.cpp/blob/84bfd4ac407f18f337ba0ec67afac53b8b383d81/common/arg.cpp)。在模拟提示符输入 `llama-server -m virtual-model.gguf -ngl 32 -c 8192`。三个短参数各一次，可调换顺序。-m 只匹配该字面量，映射至 gqa，不查文件。-ngl 是请求的 GPU 层数，-c 是请求上下文，均为十进制整数，单序列 parallel 固定为 1，保留硬件和精度。全部验证后一次提交，不自动运行。超范围值、重复参数、长选项、auto、all、模型 URL 和额外标志均拒绝。与上游自动拟合、实际层放置和默认值的差异见[版本审查](../research/ENGINES.md)。

其他引擎命令、历史管理、Tab 补全和参数提示未实现。后续终端将输入交给同一解释器，渲染器不能提供 PTY 或宿主命令通道。


## Phase 16

Use engine set vllm or engine set sglang on a valid idle configuration after virtual OS registration. resource explain shows rule, version and a conditional pre-run estimate or recorded evidence. DeepInfer and TensorRT-LLM are desktop reference previews, not Shell targets. No new execution mechanism or host flags.

## Phase 17 扩展

model list、model show、model select 识别两个完整合成 ID；resource explain、capacity context 与 simulate 使用与桌面相同的 Workspace 核心。参考条目不可启动。 详见[模型架构与部署内存](MODEL_ARCHITECTURES.md)。

## Phase 18：虚拟 Shell

`config set sharedPrefixTokens 381` 修改合法的正式部署配置；`capacity prefix` 只读求最小前缀，并清除上次上下文待应用预览；`capacity context` 保持 S 固定。均为受限虚拟 Shell，不解释宿主命令或读取实际缓存。
