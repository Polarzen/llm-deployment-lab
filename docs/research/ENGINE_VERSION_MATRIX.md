# Engine and config version matrix

Simulation only. Upstream reference versions, simulator rule `offline-config/1`, and project schema are separate. These references do not imply OS, GPU, or runtime compatibility. Those are Unknown.

|Engine and reference|Surface|Simulation mapping and boundaries|
|---|---|---|
|[llama.cpp v1.1.1 server](https://github.com/ggml-org/llama.cpp/blob/v1.1.1/tools/server/README.md)|`-m` / `--model`|Explicit registered virtual `/models/<id>.gguf`; no host files or downloads.|
|Same|`-c` / `--ctx-size`|Explicit positive integer tokens bounded by model metadata. Upstream 0 (model-derived) is recognized but not modeled.|
|Same|`-ngl` / `--gpu-layers` / `--n-gpu-layers`|Explicit integer from 0 to the virtual model layer count. Upstream auto/all and implicit defaults are not modeled.|
|Same|`-np` / `--parallel`, `-b` / `--batch-size`, `--host`, `--port`|Recognized but not modeled by the virtual offline, single-slot command. Recognized aliases cannot be combined for the same field.|
|[Ollama v0.40.22 CLI](https://github.com/ollama/ollama/blob/v0.40.22/cmd/cmd.go)|list, show, run, ps, stop|Only the registered virtual catalog and virtual service. Missing models never trigger pulls.|
|Ollama CLI continued|Recognized `run` flags and commands outside the profile|Keepalive, output format, thinking, wrapping and TLS options are recognized but unmodeled. Inference prompts and registry or host lifecycle commands are outside the profile. Repeated options conflict; unknown switches are rejected.|
|[Ollama v0.40.22 Modelfile](https://github.com/ollama/ollama/blob/v0.40.22/docs/modelfile.mdx)|`FROM`, `PARAMETER num_ctx`|Explicit local simulation alias and optional positive integer context in tokens. All other directives or parameters are rejected. No real build, template expansion or inheritance.|

The Shell rejects each unmodeled, unknown, conflicting, invalid, or unsupported-version input before dispatching any deployment action. For both engines, the absence of a registered virtual alias never initiates discovery or download. For the virtual Ollama start, the current context, precision and GPU layer settings stay in effect unless the user explicitly changes them in the workspace. For the supported llama-server fixture its single-slot mapping fixes parallelism at 1; this is a simulator decision, not an assumed upstream default. Unsupported version checks apply when a draft declares an engine reference; a version conflict can also be exercised via the fault lesson.

JSON deployment drafts accept flat `engine`, optional pinned `engineVersion`, `model`, `context`, `parallel`, `gpuLayers`, and `precision`. A single draft supplies its explicit fields; omitted fields keep their effective values. This is a simulation merge rule, not a claim about real engines' configuration precedence. The Modelfile requires the selected Ollama profile. Repeat fields and unknown fields fail atomically. Scope is bounded to 8192 UTF-8 bytes per virtual file and 12 JSON nesting levels.

Save the virtual draft separately. In the Deployment Shell use `config validate /config/deploy.json`, `config diff /config/deploy.json`, then `config apply /config/deploy.json` to commit against that preview's revision, or `config cancel` to discard the preview. In the desktop, open **虚拟配置文件 · Simulation** in the configuration panel, save a virtual draft, preview, and confirm or cancel. Saving or previewing does not start a simulation. The preview uses the existing simulation calculation on a copy. Active services must stop before applying; intervening workspace changes require a new preview.

## Phase 3 不扩展真实后端契约

K/V 布局是模拟项目配置，而非 llama.cpp 启动参数或 Ollama Modelfile 扩展。原锁定的虚拟引擎接口版本不变，拒绝未建模参数。上游独立 K/V 参数、Flash Attention、统一缓存及后端条件见 [资源证据](RESOURCE_EVIDENCE.md)。运行兼容性、动态显存与真实性能保留 Unknown。
