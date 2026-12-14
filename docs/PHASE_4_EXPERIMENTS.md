# Phase 4 实验手册 · Windows · Simulation

首次准备按 README 锁定依赖，运行 npm run desktop:build，再运行 npm run desktop。入口为工具栏的「批量实验 · Simulation」。打开 examples/phase3-resource-reference.llmlab；如要手工操作某源场景，先在工具栏切换至该场景。内置下拉与四个 .llmplan 文件等价。导入后先校验、预览，再点「运行批量实验」。报告按钮可预览或导出 .json 和 .md。运行期间可以取消，未运行仍保留在表格中。

1. A/上下文：phase4-a-context.llmplan，4500 / 4501 / 8192；4500 仅内存通过，4501 缺 20,480 B。
2. B/上下文：phase4-b-context.llmplan，8192 / 8472 / 8473；8472 余 12,288 B，8473 缺 57,344 B，两者差一个 token 并不代表真实性能变化。
3. B/并发：phase4-b-parallel.llmplan，原始顺序 4、1、2，执行顺序 1、2、4；权重不变，KV 随请求数变化；容量不足不会中止剩余点。
4. A/GPU 层数：phase4-a-offload.llmplan，0、16、30、31、32；0 全部在 RAM，30 仍有 GPU 余量，31 显存不足。压低 RAM 后整体可行性不一定随 GPU 层数单调。

B 选中 8472 并打开点详情，取消一次应用，再预览并确认。只改 context，保持 idle。退出批量面板，手动 Run 核对 12,288 B 后 Stop。A 冻结时不可应用。已有批次保留作历史证据。可用 64 点计划在运行中取消；表格报告已完成与未运行；显式重跑可复算。

CLI: npm run example:phase4 使用同一批量核心和真实的四份项目计划，不打开 Electron 或执行计划里的指令。原有 Deployment Shell、A/B、画布和时间线继续保留。

## 验收实验

|编号|输入与独立预期|验证位置|
|---|---|---|
|P4-01|v1/v2/v3 打开为 idle；历史轨迹显式验证；计划无副作用|phase4-extended.test.ts；旧 fixtures|
|P4-02|重复键、未知字段/版本、浮点、溢出、重复、预算、16 KiB 拒绝；合法计划需确认|phase4-sweep.test.ts 与 Windows smoke|
|P4-03|N=4500 / 5878 / 8472；N+1 缺 20480 / 34816 / 57344 B；反查只加证|两组 Phase 4 测试及 Windows B 行明细|
|P4-04|乱序并发，顺序和权重守恒，全部完成|14 点独立 Workspace 测试与离线 CLI|
|P4-05|0、16、30、31、32 层与两池独立检查；小 RAM 非单调|两组测试，三点反例 failed/ready/failed|
|P4-06|8472：压力 12288 恰好通过；12289 缺 1 B；清除恢复。23/37 B 账本，两池各差 1 B|phase4-extended.test.ts；进出批次源账本相同|
|P4-07|缺元数据、GPU 不可用、版本冲突、存储足/不足/未知|phase4-extended.test.ts；诊断与真实队列相符|
|P4-08|1/64 点运行，65 点/超预算零执行；两点后取消；重跑完整|核心与真实 Windows 取消验证|
|P4-09|冻结 A；切换、重建同 revision、重开、编辑、取消后拒绝确认|核心与 Windows 真实交互|
|P4-10|B 的 8472，先取消再确认，只改一项，手动 Run 验证|核心及 Windows smoke|
|P4-11|注入无害虚拟名称、文本和来源标记；不得外泄。两个格式来自同一份证据|核心投影及真实 IPC 导出|
|P4-12|取消打开、错误后缀、非法 UTF-8、过大导出、失败保留、重启后复绑|Windows smoke 和单独 Electron 重启验证|
