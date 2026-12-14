# GOAL — Phase 1: Virtual Device System & Unified Simulation Core

## 1. 项目基本信息

- Project Name：LLM Deployment Lab
- Repository：https://github.com/Polarzen/llm-deployment-lab
- Project Owner：Polarzen
- Target Platform：Windows 11 x64
- Development Stage：Phase 1
- Previous Stage：Phase 0 — Foundation, Research & Architecture Validation
- Development Branch：phase/1-virtual-device-core

项目参考 Cisco Packet Tracer 的工作模式，构建一个无需下载模型权重、无需启动真实推理服务、无需执行真实模型推理的本地大语言模型部署仿真实验平台。

用户能够通过拖拽虚拟设备、连接组件、修改设备配置、使用虚拟 Shell 和观察模拟事件，完成大模型部署演练。

本阶段需要将 Phase 0 的技术原型升级为正式的项目核心，并提供能够实际操作的初步图形化工作区。

不得将本阶段退化为重复的技术调研、架构审查或文档编写任务。

---

## 2. Phase 1 核心目标

本阶段完成以下核心系统：

1. 虚拟设备管理系统。
2. 虚拟硬件资源管理系统。
3. 虚拟设备连接与拓扑系统。
4. 虚拟操作系统及基础软件环境。
5. 模型元数据管理系统。
6. 推理引擎配置系统。
7. 统一配置状态与 Action Dispatcher。
8. 受限 Deployment Shell。
9. 虚拟文件系统。
10. 基础部署模拟状态机。
11. 最小可交互图形化工作区。
12. 实验保存、加载与状态恢复。

本阶段结束后，用户必须能够完成一次完整的单机部署模拟实验，而不是只能分别调用几个独立模块。

---

## 3. 全局强制约束

继承 Phase 0 的全部安全约束。

以下规则不得被修改、弱化或绕过：

1. 禁止下载真实模型权重。
2. 禁止启动真实 Ollama、llama.cpp、vLLM、SGLang 服务。
3. 禁止执行真实模型推理或训练。
4. 禁止将虚拟 Shell 输入交给宿主机系统 Shell。
5. 禁止通过虚拟文件系统访问宿主机任意文件。
6. 禁止通过虚拟 API Endpoint 创建真实推理服务监听端口。
7. 禁止自动安装真实 GPU 驱动、CUDA Toolkit、PyTorch 或推理运行时。
8. 禁止将理论估算结果描述为真实性能实测结果。
9. 禁止编造未知模型结构、硬件参数及推理引擎行为。
10. 禁止为了通过验收而硬编码模拟结果。
11. 禁止静默忽略未支持的真实引擎参数。
12. 禁止未经授权修改系统 PATH、注册表、全局环境变量和系统配置。
13. 所有模拟设备、模拟服务、模拟命令及模拟日志必须能够明确识别为虚拟环境内容。

允许：

- 正常安装经过审查的项目开发依赖。
- 读取公开模型元数据。
- 读取公开硬件规格。
- 通过受控只读接口检测本机硬件。
- 启动项目自身的开发服务器或桌面应用。
- 执行项目自身的构建、测试和 CI 命令。

项目开发服务器不等于真实推理服务，两者必须严格区分。

---

## 4. Task 01 — Phase 0 成果接管与基线验证

首先检查实际仓库及 Phase 0 交付情况。

检查：

- 当前工作目录。
- Git Remote。
- 当前分支。
- 默认分支。
- 当前 Commit SHA。
- Git 工作区状态。
- Phase 0 Pull Request 状态。
- Phase 0 最终报告。
- Architecture Decision Records。
- 实际技术栈。
- 已实现的 POC 模块。
- 已有测试及 CI 状态。
- 第三方依赖和许可证清单。

优先阅读：

```text
docs/PHASE_0_FINAL_REPORT.md
docs/PHASE_0_TEST_REPORT.md
docs/roadmap/PHASE_1_GOAL.md
docs/adr/
docs/architecture/
docs/security/
```

若实际文件路径不同，以仓库中的真实内容为准。

不得假设 Phase 0 已经全部完成。

执行已有测试，建立本阶段开发前的测试基线。

如果 Phase 0 存在少量缺陷，且能够在不改变核心架构的情况下修复，则直接修复并继续 Phase 1。

如果 Phase 0 尚未合入 main：

- 检查是否已有所有者授权合并。
- 已授权且满足合并条件时，完成合并。
- 未授权时，不擅自合并。
- 可以基于已审查的 Phase 0 分支建立后续开发分支，并记录依赖关系。

禁止因非关键文档缺失而停止实际功能开发。

继承 Phase 0 已经验证的技术栈，不重新进行无必要的框架选型。

只有实际发现重大架构缺陷时，才允许通过 ADR 调整。

---

## 5. Task 02 — 正式领域模型

将 Phase 0 的临时数据结构升级为具有明确类型、生命周期、校验规则和序列化能力的正式领域模型。

至少包含：

```text
Project
Workspace
VirtualHost
VirtualDevice
VirtualConnection
CPUDevice
GPUDevice
RAMDevice
StorageDevice
OperatingSystem
VirtualSoftware
ModelProfile
QuantizationProfile
EngineProfile
DeploymentConfig
VirtualService
VirtualEndpoint
VirtualFileSystem
ShellSession
ResourceAllocation
ResourceLedger
SimulationState
SimulationEvent
SimulationClock
Diagnostic
ProjectSnapshot
```

每个实体必须具有：

- 稳定且唯一的 ID。
- 明确的数据类型。
- 配置版本。
- 合法性校验。
- 可序列化表示。
- 明确的引用关系。
- 创建、修改及删除规则。

不得依赖设备名称作为唯一标识。

设备名称允许用户修改，但不得破坏设备连接或引用关系。

必须区分：

- 用户配置。
- 运行时模拟状态。
- 派生计算结果。
- UI 展示状态。
- 持久化项目数据。

禁止将所有信息堆放在一个无类型的全局对象中。

---

## 6. Task 03 — 虚拟设备系统

### 6.1 设备分类

建立以下设备类型。

#### 物理设备

- Virtual Computer
- CPU
- GPU
- RAM
- Storage

#### 软件组件

- Operating System
- GPU Backend
- Inference Engine
- LLM Model

#### 服务组件

- Virtual API Endpoint
- Client
- Request Generator

第一版支持单机、单 GPU。

领域模型可以为未来多 GPU 扩展预留接口，但不得提前实现复杂集群调度。

### 6.2 设备生命周期

物理设备状态至少包括：

```text
CREATED
CONFIGURED
AVAILABLE
DISABLED
REMOVED
```

虚拟软件状态至少包括：

```text
NOT_INSTALLED
INSTALLED
CONFIGURED
READY
FAILED
```

虚拟服务状态至少包括：

```text
STOPPED
VALIDATING
ALLOCATING
SIMULATED_RUNNING
FAILED
```

必须通过合法状态转换改变设备及服务状态。

例如：

- 未安装推理引擎时不能启动模拟服务。
- 未选择模型时不能进入资源分配阶段。
- GPU 被禁用后不能继续分配其显存。
- 删除正在使用的设备时，必须拒绝操作或要求显式停止相关模拟服务。

禁止直接修改状态字段绕过状态机。

### 6.3 设备管理操作

实现：

- 创建设备。
- 查询设备。
- 重命名设备。
- 修改设备配置。
- 复制设备。
- 启用及禁用设备。
- 删除设备。
- 查询设备资源。
- 查询设备依赖关系。
- 查询设备诊断信息。

每个操作必须通过统一 Action Dispatcher 执行。

---

## 7. Task 04 — 虚拟硬件与资源管理

### 7.1 CPU

支持配置：

- 厂商。
- 型号。
- 核心数。
- 线程数。
- 架构。
- 可选内存带宽。
- 支持的计算指令集。
- 可选理论计算能力。

未知参数应表示为 Unknown。

不允许通过 CPU 型号自动编造性能数据。

### 7.2 GPU

支持配置：

- 厂商。
- 型号。
- GPU 架构。
- 显存总量。
- 显存预留量。
- 可用显存。
- 内存带宽。
- 支持的数据精度。
- 支持的推理后端。
- 已分配显存。
- 当前设备状态。

GPU 类型至少能够表达：

- NVIDIA
- AMD
- Intel
- Moore Threads
- Generic / Custom

支持表达某个厂商的 GPU 不代表已经实现该厂商的性能模型。

未验证的后端兼容性必须显示为 Unknown 或 Unsupported。

### 7.3 RAM

支持：

- 总容量。
- 操作系统预留容量。
- 可用容量。
- 已分配容量。
- 可选内存类型。
- 可选内存带宽。

### 7.4 Storage

支持：

- 总容量。
- 已使用容量。
- 可用容量。
- 虚拟文件占用。
- 模型权重预计存储需求。
- 存储类型。

虚拟模型文件可以通过元数据声明其预计大小，但不得创建对应大小的真实权重文件或稀疏文件。

### 7.5 Resource Ledger

建立统一资源账本。

资源分配类别至少包括：

```text
MODEL_WEIGHTS
KV_CACHE
ACTIVATION_BUFFER
RUNTIME_OVERHEAD
SYSTEM_RESERVED
VIRTUAL_STORAGE
```

每笔资源分配需要记录：

- Allocation ID
- Owner ID
- Device ID
- Resource Type
- Requested Bytes
- Allocated Bytes
- Allocation Status
- Source
- Estimation Method

资源账本必须满足：

- 资源占用不能为负数。
- 不能超过设备可分配容量。
- 同一资源不能重复计算。
- 服务停止后能够释放对应资源。
- 分配失败时能够回滚。
- 重复执行相同停止操作不得重复释放资源。
- 不同服务之间不能错误释放对方资源。

容量统一使用整数 Byte 作为内部计算单位。

界面支持 GB、GiB、MB、MiB 的明确转换。

---

## 8. Task 05 — 硬件配置模板

提供内置硬件模板及自定义硬件能力。

至少包括：

- CPU-only Computer。
- 8 GiB GPU / 16 GiB RAM。
- 12 GiB GPU / 32 GiB RAM。
- 16 GiB GPU / 32 GiB RAM。
- 24 GiB GPU / 64 GiB RAM。
- Custom Computer。

提供一个参考实验配置：

```yaml
name: Legion R9000P 2023
cpu:
  model: AMD Ryzen 9 7945HX
gpu:
  vendor: NVIDIA
  model: GeForce RTX 4060 Laptop GPU
  vram_gib: 8
memory:
  ram_gib: 16
os:
  name: Windows 11
```

此配置是参考模板，不代表当前宿主机检测结果。

如果 Phase 0 已实现本机硬件检测，则将其接入硬件模板创建流程。

本机硬件检测必须是可选操作。

用户不允许硬件检测时，仍然能够通过手动配置完成全部模拟实验。

---

## 9. Task 06 — 虚拟设备连接与拓扑系统

参考 Cisco Packet Tracer 的逻辑工作区，建立具有实际语义的设备连接系统。

连接类型至少包括：

```text
CONTAINS
ATTACHED_TO
RUNS_ON
USES
LOADS
EXPOSES
CONNECTS_TO
```

典型关系：

```text
Virtual Computer
├── CPU
├── GPU
├── RAM
├── Storage
└── Operating System
    └── Inference Engine
        ├── LLM Model
        └── Virtual API Endpoint
            └── Client
```

连接必须具有明确语义，而不是单纯用于绘制图形。

例如：

- GPU 必须属于一个 Virtual Computer。
- 推理引擎必须运行在一个虚拟操作系统环境中。
- 模型必须被某个推理引擎引用后才能模拟加载。
- API Endpoint 必须关联虚拟推理服务。
- Client 必须连接有效的虚拟 Endpoint。

实现：

- 创建连接。
- 删除连接。
- 查询连接。
- 查询上下游依赖。
- 检查非法连接。
- 检查重复连接。
- 检查悬空引用。
- 检查非法包含关系及循环依赖。
- 检查部署拓扑完整性。

不能连接的组件应返回明确诊断。

删除设备时不得留下失效引用。

本阶段不实现真实 TCP/IP 网络协议栈。

---

## 10. Task 07 — 虚拟操作系统与软件环境

这是实现 Packet Tracer 式部署体验的重要组成部分。

为每台 Virtual Computer 建立独立虚拟操作系统环境。

第一版支持：

- Virtual Windows Environment。
- Virtual Linux Environment。

虚拟操作系统不是实际操作系统虚拟机，不要求 Hyper-V、WSL、VMware 或 Docker。

它只负责模拟与 LLM 部署相关的软件环境和状态。

### 10.1 虚拟环境内容

至少包括：

- OS Type
- OS Version
- Hostname
- Environment Variables
- Virtual Working Directory
- Virtual Installed Software
- Virtual Backend Capabilities
- Virtual Services
- Virtual Files

### 10.2 虚拟软件安装

允许用户在模拟环境中安装：

- Ollama
- llama.cpp
- vLLM
- SGLang

安装行为只改变虚拟软件注册表和虚拟文件系统。

不得下载真实安装包。

不得调用系统包管理器。

不得修改宿主机。

模拟安装结果必须由实际兼容性规则决定。

例如，vLLM 的某些后端或操作系统组合可能不受支持，应根据经过验证的引擎版本规则产生诊断。

### 10.3 虚拟环境变量

支持设置和查询虚拟环境变量。

例如：

```bash
export OLLAMA_NUM_PARALLEL=2
export OLLAMA_CONTEXT_LENGTH=8192
export CUDA_VISIBLE_DEVICES=0
```

上述命令仅影响虚拟环境。

不得改变宿主机真实环境变量。

环境变量只有在对应引擎及版本语义经过验证后，才能参与模拟计算。

---

## 11. Task 08 — 模型元数据管理系统

建立正式 Model Registry。

支持：

- 内置模型目录。
- 本地元数据导入。
- 手动创建模型。
- 模型搜索。
- 模型详情查询。
- 模型配置校验。
- 模型元数据版本管理。
- 模型来源追踪。

模型元数据至少包含：

```text
model_id
display_name
architecture
parameter_count
num_hidden_layers
hidden_size
num_attention_heads
num_key_value_heads
head_dim
max_context_length
weight_dtype
supported_quantizations
metadata_source
metadata_revision
```

第一版至少覆盖：

- 标准 Dense Transformer。
- MHA。
- GQA。
- MQA。

提供不少于六个可追溯来源的模型元数据样例，尽量覆盖：

- 小于 2B。
- 3B 至 4B。
- 7B 至 8B。
- 14B。
- 30B 至 32B。
- 70B 级别。

具体模型以能够验证公开配置为准。

不得为了满足数量要求编造模型结构。

测试用合成模型应明确标记为 Synthetic Fixture。

对于 MoE、MLA、滑动窗口注意力等特殊架构：

- 允许保存其元数据。
- 不支持的计算必须明确标记。
- 不得错误套用普通 Dense Transformer 计算公式。

### 11.1 虚拟模型文件

允许在虚拟文件系统中创建模型引用。

例如：

```text
/models/qwen3-8b-q4_k_m.gguf
```

该文件只包含：

- 模型引用。
- 量化格式。
- 预计权重大小。
- 元数据来源。
- 虚拟文件标识。

不得包含真实模型权重。

### 11.2 模型来源安全

如果实现远程元数据获取：

- 默认关闭自动获取。
- 必须由用户主动触发。
- 限制请求目标和响应大小。
- 禁止自动跟随至权重下载地址。
- 不执行模型仓库中的远程代码。
- 不调用可能自动下载完整模型的加载接口。
- 无法验证元数据时返回 Unknown。

本阶段不要求实现完整 Hugging Face 在线模型市场。

---

## 12. Task 09 — 推理引擎配置系统

建立统一 Engine Registry。

支持以下引擎标识：

- llama.cpp
- Ollama
- vLLM
- SGLang

本阶段优先级：

- P0：llama.cpp。
- P0：Ollama。
- P1：vLLM。
- P2：SGLang。

P0 引擎必须实现可用的基础配置适配。

P1、P2 可以先实现配置描述和兼容性诊断，但必须明确标记未支持的模拟能力。

不得将所有引擎标记为完整支持。

### 12.1 通用部署配置

```text
engine_id
engine_version
model_id
quantization
context_length
parallel_requests
batch_size
micro_batch_size
gpu_offload_layers
kv_cache_dtype
backend
virtual_host_id
virtual_endpoint
```

### 12.2 引擎差异

建立独立引擎适配器。

不能将 llama.cpp、Ollama 和 vLLM 的配置参数强行解释为完全相同的语义。

例如：

- llama.cpp 的上下文参数与并行 slot 的关系。
- Ollama 的模型上下文与服务并发配置。
- vLLM 的最大模型长度与显存利用率配置。
- 不同引擎对 KV Cache 的分配策略。

引擎配置必须记录来源版本。

未知参数应返回：

```text
UNSUPPORTED_ARGUMENT
UNMODELED_ARGUMENT
INVALID_ARGUMENT
```

三种状态需要明确区分。

---

## 13. Task 10 — 统一状态管理

实现正式 Unified State Store。

所有用户操作必须通过统一 Action Dispatcher。

至少支持：

```text
CREATE_DEVICE
UPDATE_DEVICE
DELETE_DEVICE
CONNECT_DEVICES
DISCONNECT_DEVICES
INSTALL_VIRTUAL_SOFTWARE
UNINSTALL_VIRTUAL_SOFTWARE
SELECT_MODEL
UPDATE_DEPLOYMENT_CONFIG
SET_VIRTUAL_ENV
CREATE_VIRTUAL_FILE
START_SIMULATION
STEP_SIMULATION
PAUSE_SIMULATION
STOP_SIMULATION
RESET_SIMULATION
SAVE_PROJECT
LOAD_PROJECT
```

每个 Action 应包含：

- Action ID
- Action Type
- Target ID
- Payload
- Source
- Expected Revision（适用时）
- Validation Result
- Execution Result

Source 至少区分：

```text
GUI
SHELL
PROJECT_LOAD
INTERNAL
```

### 13.1 原子性

配置更新必须具备原子性。

当某项配置不合法时：

- 拒绝整个无效操作。
- 保留修改前的有效配置。
- 返回结构化诊断。
- 不留下部分更新状态。

### 13.2 状态版本

建立状态 Revision。

处理 GUI 和 Shell 之间的配置冲突。

避免旧配置覆盖较新的修改。

### 13.3 状态订阅

提供统一状态订阅机制。

GUI、Shell、设备面板和模拟结果必须能够读取相同状态。

禁止为 GUI 和 Shell 分别维护独立的部署配置。

### 13.4 配置变更与模拟状态

当用户修改影响资源分配的配置时：

- 将旧模拟结果标记为 Stale。
- 不得继续显示旧结果为当前有效结果。
- 根据明确规则重新计算或要求重新运行模拟。
- 正在运行的模拟使用确定的配置快照。

---

## 14. Task 11 — Deployment Shell V1

将 Phase 0 的 Shell POC 升级为可实际使用的虚拟命令环境。

每台虚拟计算机具有独立 Shell Session。

Shell Session 至少包含：

- Virtual Host ID。
- 当前虚拟目录。
- 虚拟环境变量。
- 命令历史。
- 当前用户标识。
- 命令执行结果。

### 14.1 原生命令

至少支持：

```bash
help
clear
exit

hardware show
device list
device show <id>

gpu show
gpu set --vram 8GiB

ram show
ram set --capacity 16GiB

model list
model show <model-id>
model select <model-id>

engine list
engine show
engine set llama.cpp

config show
config set context 4096
config set parallel 1

simulate
simulation step
simulation pause
simulation reset

service status
service stop

memory show
diagnostics show
```

命令名称可以根据 Phase 0 已有设计调整，但应保持合理的向后兼容性。

### 14.2 虚拟文件命令

至少支持：

```bash
pwd
ls
cd
cat
mkdir
touch
echo
export
```

可以增加受限文件编辑命令。

所有命令必须只作用于虚拟文件系统。

### 14.3 真实引擎风格命令

实现经过版本验证的 llama.cpp 基础参数解析。

例如：

```bash
llama-server -m /models/qwen3-8b-q4_k_m.gguf -ngl 32 -c 8192
```

实现 Ollama 基础命令模拟。

例如：

```bash
ollama list
ollama show qwen3:8b
ollama run qwen3:8b
ollama ps
ollama stop qwen3:8b
```

其中 ollama run 只能触发模拟部署状态机，不生成真实模型回答。

如果模型不在虚拟模型目录中，应返回模拟环境中的模型不存在诊断，而不是下载模型。

对于 ollama pull：

- 可以明确拒绝。
- 或仅在已有元数据的情况下模拟虚拟模型登记。

无论采用何种方式，都不得访问真实权重下载接口。

### 14.4 命令安全

Shell 必须使用受限解析器。

禁止执行：

```text
cmd.exe
powershell.exe
bash
sh
curl
wget
Invoke-WebRequest
任意外部程序
任意宿主机脚本
```

禁止将用户输入拼接成宿主机命令。

禁止通过命令替换、重定向、管道、环境变量展开或路径解析绕过安全边界。

如果支持 echo 重定向，只允许写入虚拟文件系统，并使用独立语法解析。

不支持的命令必须明确拒绝。

### 14.5 Shell 交互体验

至少实现：

- 命令历史。
- 上下方向键浏览历史。
- 清屏。
- help。
- 参数错误提示。
- 当前虚拟设备标识。
- Simulation Mode 标识。

Tab 自动补全应优先实现常用命令和参数；复杂补全可以在 Phase 3 扩展。

---

## 15. Task 12 — 虚拟文件系统 V1

实现每台虚拟计算机独立的 Virtual File System。

建议目录结构：

```text
/
├── home/
├── models/
├── config/
├── logs/
├── tmp/
└── opt/
    ├── ollama/
    └── llama.cpp/
```

虚拟文件类型：

```text
DIRECTORY
TEXT_FILE
CONFIG_FILE
MODEL_REFERENCE
VIRTUAL_LOG
```

至少支持：

- 创建目录。
- 创建文本文件。
- 读取文件。
- 修改文件。
- 删除文件。
- 列出目录。
- 路径规范化。
- 文件大小统计。
- 虚拟文件权限基础表示。
- 项目序列化。

建立明确限制：

- 单文件最大文本大小。
- 项目最大虚拟文件数量。
- 最大路径长度。
- 最大目录深度。
- 最大项目导入大小。

限制应合理且可测试。

禁止：

- 访问宿主机绝对路径。
- Windows 盘符路径逃逸。
- UNC 路径访问。
- 路径穿越。
- 符号链接逃逸。
- 将虚拟文件解释为可执行宿主机程序。

虚拟文件系统中的绝对路径只表示虚拟根目录。

---

## 16. Task 13 — 基础部署模拟状态机

本阶段不要求完成全部高精度资源模型，但必须将 Phase 0 的计算能力正式接入虚拟设备及资源账本。

实现完整基础部署流程：

```text
IDLE
  ↓
VALIDATING
  ↓
RESOLVING_METADATA
  ↓
ESTIMATING_RESOURCES
  ↓
ALLOCATING_RESOURCES
  ↓
SIMULATED_RUNNING
```

任意阶段发生错误时进入：

```text
FAILED
```

停止流程：

```text
SIMULATED_RUNNING
  ↓
RELEASING_RESOURCES
  ↓
STOPPED
```

### 16.1 资源计算

至少实现：

- 基础模型权重估算。
- 标准 MHA/GQA/MQA KV Cache 估算。
- GPU 显存容量检查。
- CPU RAM 容量检查。
- 虚拟存储容量检查。
- 基础运行时预留量。

所有估算必须明确来源及假设。

如果复杂量化格式无法精确计算，使用有依据的估算范围或返回 Unknown。

不得将 INT4 权重一律等同于精确的每参数 0.5 Byte。

### 16.2 CPU/GPU 分配

本阶段至少支持：

- GPU 全量加载模拟。
- CPU-only 加载模拟。
- 基于明确假设的基础 CPU/GPU 混合分配。

如果缺少逐层权重信息，不得将按层数比例估算的结果描述为精确分配。

复杂 Offload、算子级性能、不同引擎的高级缓存分配留到 Phase 2。

### 16.3 模拟事件

至少实现：

```text
SIMULATION_STARTED
CONFIG_VALIDATED
TOPOLOGY_VALIDATED
MODEL_METADATA_RESOLVED
BACKEND_COMPATIBILITY_CHECKED
WEIGHTS_MEMORY_ESTIMATED
KV_CACHE_ESTIMATED
RESOURCE_ALLOCATION_STARTED
RESOURCE_ALLOCATION_COMPLETED
SIMULATED_SERVICE_READY
SIMULATION_FAILED
RESOURCE_RELEASED
SIMULATION_STOPPED
```

事件必须由真实状态转换产生。

每个事件至少包含：

- Event ID
- Sequence Number
- Simulation Timestamp
- Source ID
- Target ID
- Event Type
- State Before
- State After
- Diagnostic
- Resource Changes

### 16.4 模拟控制

支持：

- Run。
- Pause。
- Step。
- Reset。
- Stop。

模拟时间与真实时间应明确区分。

相同初始配置和模拟种子应产生可复现的结果。

本阶段不需要模拟真实 Token 内容，也不要求提供未经校准的 Tokens/s。

---

## 17. Task 14 — 最小可交互 GUI

本阶段提前建立一个可实际操作的图形化工作区。

目的不是完成最终视觉设计，而是验证核心系统能够被用户通过类似 Packet Tracer 的方式使用。

继承 Phase 0 选定的前端技术栈。

### 17.1 主界面布局

建议采用：

```text
┌──────────────────────────────────────────────┐
│ File / Edit / View / Simulation / Help       │
├───────────┬──────────────────────┬───────────┤
│           │                      │           │
│ Device    │ Logical Workspace    │ Device    │
│ Palette   │                      │ Inspector │
│           │ Virtual Devices      │           │
│           │ Connections          │ Config    │
│           │                      │           │
├───────────┴──────────────────────┴───────────┤
│ Deployment Shell / Event List / Diagnostics  │
├──────────────────────────────────────────────┤
│ SIMULATION ONLY                 Status Bar   │
└──────────────────────────────────────────────┘
```

### 17.2 Device Palette

提供基础设备选择：

- Computer。
- CPU。
- GPU。
- RAM。
- Storage。
- Operating System。
- Inference Engine。
- Model。
- Client。

至少支持拖拽或明确的点击添加方式。

如果 Phase 0 已选定成熟的图编辑组件，应优先实现拖拽添加。

### 17.3 Logical Workspace

实现：

- 显示设备节点。
- 移动设备。
- 选中设备。
- 创建设备连接。
- 删除连接。
- 删除设备。
- 缩放和平移。
- 展示设备基本状态。

图形连接必须对应真实领域模型关系。

不能只在前端绘制一条与后端无关的线。

### 17.4 Device Inspector

选中设备后显示：

- 设备名称。
- 设备类型。
- 配置参数。
- 资源容量。
- 已分配资源。
- 当前状态。
- 诊断信息。

允许直接修改 GPU 显存、RAM 容量及基础部署配置。

所有修改通过统一 Action Dispatcher。

### 17.5 Integrated Shell

在主界面底部或设备详情中提供虚拟 Shell。

支持选择当前操作的 Virtual Computer。

GUI 修改后，Shell 查询必须反映新配置。

Shell 修改后，GUI 必须自动刷新。

禁止将 Shell 实现为只会返回固定文本的展示组件。

### 17.6 Simulation Controls

提供可操作按钮：

- Run。
- Pause。
- Step。
- Reset。
- Stop。

按钮必须调用真实模拟状态机。

不允许使用预制动画代替实际模拟过程。

### 17.7 Event List

显示：

- 事件序号。
- 模拟时间。
- 来源设备。
- 目标设备。
- 事件类型。
- 执行状态。
- 诊断信息。

点击事件后可以查看详细内容。

### 17.8 Resource View

至少显示：

- GPU 显存总量。
- GPU 已分配显存。
- RAM 总量。
- RAM 已分配容量。
- 模型权重占用。
- KV Cache 占用。
- 运行时预留量。

资源显示必须直接来自 Resource Ledger 和模拟结果。

禁止使用固定百分比或随机数据。

### 17.9 UI 范围限制

本阶段暂不要求：

- 完整主题系统。
- 复杂动画。
- 高级图表。
- 国际化。
- 安装包制作。
- 完整教学系统。
- 复杂多 GPU 拓扑。

优先保证交互真实可用。

---

## 18. Task 15 — 实验项目保存与恢复

建立正式项目文件格式。

建议扩展名：

```text
.llmlab
```

最终扩展名可根据已有架构决定。

项目文件至少包含：

```text
schema_version
project_id
project_name
created_at
updated_at
devices
connections
hardware_profiles
model_profiles
engine_configs
virtual_operating_systems
virtual_files
deployment_configs
workspace_layout
```

本阶段优先保存配置状态和工作区布局。

运行中的模拟状态可以在加载后恢复为安全的未运行状态。

如果支持完整模拟快照，必须同时恢复资源账本、事件队列及模拟时钟，不能只恢复服务运行标识。

实现：

- New Project。
- Save Project。
- Save As。
- Open Project。
- Reset Project。
- 项目格式版本检查。
- 损坏文件诊断。
- 未支持版本诊断。

项目加载必须经过完整校验。

禁止：

- 反序列化执行任意代码。
- 自动运行项目文件中的命令。
- 根据项目内容访问任意宿主机路径。
- 自动下载模型。
- 自动启动真实服务。

保存操作应尽量采用原子写入，避免中断导致项目文件损坏。

---

## 19. Task 16 — 完整端到端实验

必须提供至少四个可直接打开或执行的实验。

### Experiment 01 — 基础单机部署

配置：

- Virtual Computer。
- 8 GiB GPU。
- 16 GiB RAM。
- Virtual Linux 或 Windows。
- llama.cpp。
- 可追溯元数据的小型量化模型。
- 4096 Context。
- Parallel 1。

操作：

1. 创建虚拟计算机。
2. 添加硬件。
3. 创建虚拟操作系统。
4. 模拟安装推理引擎。
5. 选择模型。
6. 建立合法连接。
7. 输入模拟部署命令。
8. 运行模拟。
9. 查看资源分配。
10. 停止服务并验证资源释放。

预期：根据实际资源计算得到可行部署结果。

### Experiment 02 — 显存不足

选择一个资源需求明显超过虚拟 GPU 容量的模型。

操作：

1. 使用 8 GiB GPU。
2. 配置 GPU 全量加载。
3. 执行模拟。
4. 观察资源分配失败。
5. 查看结构化诊断。
6. 增加虚拟 GPU 容量或调整模型配置。
7. 重新模拟。

预期：失败和恢复均由实际计算决定。

### Experiment 03 — GUI 与 Shell 双向同步

操作：

1. GUI 设置上下文长度。
2. Shell 查询配置。
3. Shell 修改并发数。
4. GUI 查看修改结果。
5. 运行模拟。
6. 查看资源需求变化。
7. 保存项目。
8. 关闭并重新加载项目。

预期：配置和布局一致，旧模拟结果不会被错误标记为当前有效结果。

### Experiment 04 — 虚拟环境隔离

操作：

1. 创建两个独立虚拟计算机。
2. 分别创建虚拟文件。
3. 分别修改环境变量。
4. 在其中一台模拟安装 Ollama。
5. 验证另一台不受影响。
6. 尝试访问宿主机路径。
7. 尝试执行不支持的系统命令。

预期：虚拟设备之间保持独立，宿主机访问被拒绝。

所有实验均不得下载模型或执行真实推理。

---

## 20. Task 17 — 自动化测试

必须增加真实自动化测试。

测试数量以实际功能覆盖为准，不以人为堆积测试数量作为完成标准。

### 20.1 领域模型测试

覆盖：

- 设备创建。
- 设备配置修改。
- 唯一 ID。
- 非法设备参数。
- 非法状态转换。
- 设备删除。
- 连接校验。
- 悬空引用。
- 循环依赖。

### 20.2 资源管理测试

覆盖：

- 正常资源分配。
- 显存不足。
- RAM 不足。
- 存储不足。
- 分配失败回滚。
- 重复释放。
- 资源隔离。
- 单位转换。
- 边界容量。

### 20.3 状态管理测试

覆盖：

- Action Validation。
- 原子更新。
- 状态 Revision。
- 状态订阅。
- GUI/Shell 一致性。
- 旧模拟结果失效。
- 状态快照。

### 20.4 Shell 测试

覆盖：

- 合法命令。
- 未知命令。
- 缺失参数。
- 无效参数。
- 引号及空格。
- 引擎参数解析。
- 命令历史。
- 虚拟环境变量。
- 禁止命令。
- 命令注入防护。

### 20.5 虚拟文件系统测试

覆盖：

- 文件创建。
- 文件读取。
- 文件修改。
- 文件删除。
- 目录创建。
- 路径规范化。
- 路径穿越。
- Windows 盘符路径。
- UNC 路径。
- 虚拟设备文件隔离。
- 文件大小限制。

### 20.6 模拟状态机测试

覆盖：

- 正常部署。
- 模型缺失。
- 引擎未安装。
- 后端不兼容。
- 显存不足。
- RAM 不足。
- 暂停。
- 单步。
- 重置。
- 停止。
- 资源释放。
- 确定性事件顺序。

### 20.7 项目持久化测试

覆盖：

- 保存和加载。
- 配置一致性。
- 布局一致性。
- 损坏文件。
- 未支持 Schema。
- 非法引用。
- 恶意路径。
- 超大项目文件。

### 20.8 GUI 集成测试

至少验证：

- 创建虚拟设备。
- 修改设备参数。
- 创建连接。
- GUI 与 Shell 双向同步。
- Run 按钮触发模拟。
- Step 按钮推进事件。
- 资源视图随模拟更新。
- 保存和加载实验。

若当前环境支持浏览器或桌面自动化，应实际执行交互测试。

不得仅以 TypeScript 编译通过或截图存在作为 GUI 功能验收依据。

---

## 21. Task 18 — 安全验证与回归检查

检查本阶段新增功能是否突破 Phase 0 安全边界。

重点验证：

- Shell 不存在任意宿主机进程执行路径。
- 虚拟安装不下载真实软件。
- 虚拟模型登记不下载权重。
- 虚拟 API Endpoint 不启动真实推理服务。
- 项目文件不能触发任意命令。
- 虚拟文件系统不能访问宿主机。
- 模拟服务不能修改真实环境变量。
- 模拟硬件配置不能修改真实硬件。
- 所有模拟日志明确标记为 Simulation。
- 所有资源估算明确区分已知值、估算值和未知值。

使用实际代码检查、自动化测试及运行时验证提供证据。

不能仅根据 README 中的安全声明判定安全测试通过。

---

## 22. Task 19 — 工程质量与文档更新

保持 Phase 0 已有工程规范。

完成：

- 格式化检查。
- Lint。
- 类型检查。
- 单元测试。
- 集成测试。
- GUI 构建。
- CI 更新。
- 依赖锁定。
- 第三方许可证检查。
- README 更新。
- CHANGELOG 更新。

删除或替换已经被正式实现取代的临时 POC 代码。

不得同时维护两套相互冲突的模拟核心。

文档至少包括：

```text
docs/architecture/VIRTUAL_DEVICE_SYSTEM.md
docs/architecture/RESOURCE_LEDGER.md
docs/architecture/STATE_MANAGEMENT.md
docs/architecture/VIRTUAL_ENVIRONMENT.md
docs/architecture/DEPLOYMENT_SHELL.md
docs/architecture/PROJECT_FORMAT.md
docs/PHASE_1_TEST_REPORT.md
docs/PHASE_1_FINAL_REPORT.md
docs/roadmap/PHASE_2_GOAL.md
```

可以合并已有文档，避免重复建设。

文档数量不是验收重点。

---

## 23. Phase 1 验收标准

### P0 — 必须完成

- [ ] 已验证 Phase 0 实际交付状态。
- [ ] 已建立正式领域模型。
- [ ] 已实现虚拟计算机及硬件设备。
- [ ] 已实现设备创建、修改、删除。
- [ ] 已实现合法设备连接。
- [ ] 已实现统一资源账本。
- [ ] 已实现资源分配与释放。
- [ ] 已实现虚拟操作系统环境。
- [ ] 已实现虚拟软件安装状态。
- [ ] 已实现模型元数据目录。
- [ ] 已实现 llama.cpp 基础配置适配。
- [ ] 已实现 Ollama 基础配置适配。
- [ ] 已实现统一 Action Dispatcher。
- [ ] 已实现统一 State Store。
- [ ] 已实现受限 Deployment Shell。
- [ ] 已实现虚拟文件系统。
- [ ] 已实现基础部署状态机。
- [ ] 已实现模拟事件队列。
- [ ] 已实现 Run、Pause、Step、Reset、Stop。
- [ ] 已实现可交互 GUI 工作区。
- [ ] GUI 与 Shell 双向同步。
- [ ] 已实现基础资源展示。
- [ ] 已实现项目保存与加载。
- [ ] 已完成四个端到端实验。
- [ ] 已完成自动化测试。
- [ ] 已完成安全回归测试。
- [ ] 已完成 Windows 环境构建验证。
- [ ] 没有下载真实模型权重。
- [ ] 没有启动真实推理引擎。
- [ ] 没有执行真实模型推理。

### P1 — 建议完成

- [ ] 本机硬件只读检测。
- [ ] Shell 基础 Tab 自动补全。
- [ ] 虚拟配置文件编辑。
- [ ] 设备复制。
- [ ] 更多模型元数据模板。
- [ ] vLLM 基础配置描述。
- [ ] GUI 自动化交互测试。
- [ ] 模拟事件详情面板。

### P2 — 不阻塞本阶段

- 多 GPU 模拟。
- 完整 SGLang 模拟。
- 高精度性能预测。
- MoE 和 MLA 专用资源模型。
- 完整引擎版本数据库。
- 完整主题系统。
- 教学实验评分。
- Windows 安装包。

不得因 P2 功能尚未完成而阻塞 Phase 1。

不得因 P1 功能未完成而掩盖 P0 缺陷。

---

## 24. Git 与远端交付

使用开发分支：

```text
phase/1-virtual-device-core
```

要求：

1. 保留 Phase 0 已有提交历史。
2. 不进行未经授权的强制推送。
3. 不覆盖用户尚未提交的本地修改。
4. 按实际功能进行逻辑清晰的提交。
5. 完成全部必要测试。
6. 推送开发分支。
7. 创建指向 main 的 Pull Request。
8. 在 PR 中提供真实测试结果、功能截图及运行说明。
9. 明确说明尚未完成的功能。
10. 不自动创建正式 Release。
11. 未获得所有者授权时不自动合并 PR。

如果远端写入受限，应完成本地实现、提交和验证，再报告具体阻塞原因。

不得因为无法推送而停止本地开发。

---

## 25. 执行策略

本阶段应自主完成完整开发流程。

对于普通、可逆的工程决策，直接执行并记录依据。

不需要逐个模块请求所有者审批。

优先顺序：

```text
Phase 0 Baseline
    ↓
Domain Model
    ↓
Virtual Devices
    ↓
Resource Ledger
    ↓
Topology
    ↓
Unified State
    ↓
Virtual OS + File System
    ↓
Model + Engine Registry
    ↓
Deployment Shell
    ↓
Simulation State Machine
    ↓
Interactive GUI
    ↓
Project Persistence
    ↓
End-to-End Tests
    ↓
Final Delivery
```

允许根据实际依赖关系调整开发顺序。

发现普通缺陷时，应直接修复并继续推进。

仅在以下情况下暂停并请求所有者确认：

- 不可逆数据删除。
- 系统级环境修改。
- 管理员权限。
- 付费服务。
- 重大许可证冲突。
- 无法安全处理的 Git 冲突。
- 需要改变核心产品目标。
- 需要突破全局安全约束。

禁止：

- 反复进行相同的架构审查。
- 将生成报告视为完成开发。
- 使用空实现通过测试。
- 使用固定输出冒充模拟结果。
- 将功能缺失描述为已经完成。
- 无必要地重新实现 Phase 0 已有且通过验证的模块。

---

## 26. 最终汇报格式

### Phase 1 Status

PASS / PARTIAL / BLOCKED

### Repository

- Remote URL
- Base Branch
- Development Branch
- Commit SHA
- Pull Request URL
- CI Status

### Implemented Features

逐项报告：

- Virtual Device System
- Resource Ledger
- Topology System
- Virtual Operating System
- Model Registry
- Engine Registry
- Unified State Store
- Deployment Shell
- Virtual File System
- Simulation State Machine
- Interactive GUI
- Project Persistence

每项标记：

```text
IMPLEMENTED
PARTIAL
NOT_IMPLEMENTED
```

### Application Launch

提供实际可执行的本地启动命令。

提供当前应用入口。

说明如何创建第一个虚拟部署实验。

### End-to-End Experiments

报告 Experiment 01 至 Experiment 04 的实际结果。

### Test Results

- 测试总数。
- 通过数量。
- 失败数量。
- 跳过数量。
- 实际测试命令。
- 构建结果。
- CI 结果。

### GUI Evidence

提供实际运行截图或其他可验证的界面运行证据。

至少展示：

- 主工作区。
- 虚拟设备配置。
- Deployment Shell。
- 模拟事件。
- 资源分配。
- 显存不足诊断。

### Safety Verification

报告：

- 是否下载真实模型权重。
- 是否启动真实推理引擎。
- 是否执行真实推理。
- 是否存在宿主机命令执行入口。
- 虚拟文件系统隔离验证结果。
- 虚拟环境隔离验证结果。

### Known Limitations

明确：

- 未实现功能。
- 未支持模型架构。
- 未支持引擎参数。
- 未校准性能指标。
- 尚未验证的硬件后端。
- 当前技术债务。

### Next Phase

根据 Phase 1 的实际成果生成 Phase 2 的完整 GOAL。

Phase 1 完成后停止，不自动进入 Phase 2。

---

## 27. 最终完成定义

Phase 1 完成时，用户应当能够启动 LLM Deployment Lab，在图形化工作区创建一台虚拟计算机，配置 CPU、GPU、RAM 和存储，选择虚拟操作系统，模拟安装推理引擎，选择模型，通过 GUI 或 Shell 修改部署配置，运行部署模拟，观察资源分配及事件变化，处理显存不足等故障，并保存整个实验项目。

整个过程不下载任何真实模型权重，不启动任何真实推理服务，不执行任何真实模型推理。

这必须是一个实际可交互、可测试、可继续开发的应用程序，而不是一组彼此独立的技术原型。

END OF PHASE 1 GOAL.
