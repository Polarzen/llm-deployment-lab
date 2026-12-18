# Phase 21 验收索引

基准数据为离线合成。详见 [GOAL](roadmap/PHASE_21_GOAL.zh-CN.md) 第 7 节手算及 [测试记录](PHASE_21_TEST_REPORT.md)。运行 `npm run example:phase21` 可独立检查数值基准。桌面证据来自 Electron 验收入口；它不会更改宿主显存、运行模型或调用外部 API。

| 用例 | 检查点 | 预期观察 | 复核入口 |
|---|---|---|---|
|P21-01|v4 终态顺序|合法 ready 通过，服务就绪早于资源检查或终态重复时拒绝。保留核心阶段缺失检查|`tests/phase19-baseline.test.ts`|
|P21-02|故障证据|基准和扫描行遗漏必要的故障应用证据均被拒，合法同设备多故障、未知压力、取消和旧记录可读|`tests/phase19-baseline.test.ts`|
|P21-03|活跃实验中保存|先运行后保存并读取最新文件，退出后新 PID 打开同一文件。正式状态保持，临时实验不恢复|`desktop:smoke:scheduling-production` · phase21-production.json|
|P21-04|草稿与端点|仅改设备绑定也有未应用提示，T = 4 整段 C 在轴端 t = 7 同时标出首个输出和完成|`desktop:smoke:scheduling[-restart]` · phase21-*.json|
|P21-05|旧窗口证据|连续键盘路径和两个进程显存门槛均可复核，直达焦点不替代真实导航|`desktop:smoke:scheduling[-restart]` · phase21-*.json|
|P21-06|主线回归|保留微调第 7 行及重启检查，失败可定位，最终提交的完整 Windows 回归通过|`desktop:smoke:sensitivity[-restart]`；Windows 完整回归作业|
|P21-07|单一来源|仅从当次预填充结果及来源计算，G、K、R 与原账单一致。旧批次视角不伪造输入进度|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-08|位置计数|输入完成首个输出时 X = I，后续每解码一次加 1，完成前 X = I + O − 1|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-09|步内顺序|新准入 X = 0，写入后再释放再补位。O = 1 的请求仍有释放前证据|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-10|槽数守恒|逐个观察点核对 0 ≤ U ≤ V ≤ R 和三个分区之和。空集合、单行与多行均无重复|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-11|分块基准|t = 2 时 R = 17，U 从 8 到 11，C 释放后 R / U = 15 / 10，数字精确到 B|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-12|整段基准|释放前 U 依次为 4、5、6、7、8、4、6。t = 5 先清空再补入 B，末次同时释放 B、C|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-13|首次峰值|分块 R 首达 17 于 t = 2，U 首达 12 于边界 4 释放前。整段对应 9 与 8，覆盖峰值相差 147,456 B|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-14|页边界|vLLM 的 16、17、18 对应 V = 16、32、32。第二页首次触及和最后一个位置的时刻不同|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-15|未触及预留|I = 15、O = 2 在释放前 U = V = 16，R = 32，全程未用到第二页|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-16|单步跨页|I = 33、O = 1、T = 33 时一次涉及 3 页，释放前有 33 个位置，随后全归零|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-17|逐槽共享|S = 1 时 [2,3) 写入后 U = 9、R = 15。释放 C 只令 R 减 1，U 不变|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-18|整块共享|S = 16 的两行示例第一步 R / V / U = 48 / 32 / 17，改为 15 后为 64 / 48 / 20|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-19|公共段释放|同时完成时只回收一份公共段。先完成者与后完成者进度不同，按剩余集合重算，重入不继承|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-20|资源门槛|15 槽预算下 C 仍差 73,728 B，减 1 B 后 A、B 不能同时驻留。不得按覆盖量放宽准入|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-21|框架与模型|GQA 和 MLA 均从模型读取 K。SGLang 的 V = U，vLLM 私有段逐行对齐|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-22|预算与异常|T = 5 两侧一致，T = 3 整段不适用。全拒绝、晚到拒绝、空闲和空集合的零值与未计算可区分|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-23|长区间|第一条峰值在边界 12798，20481、282049 和 282560 可定位。正反向一致，未逐步复制请求表|`example:phase21`、`tests/kv-coverage.test.ts`|
|P21-24|图表联动|当前时间、策略和请求联动，跨页和峰值跳转一致，聚合不丢短峰。可用键盘读到等价数值|`desktop:smoke:scheduling[-restart]` · phase21-*.json|
|P21-25|隔离与兼容|改输入和来源撤下旧账单。工程、事件、账本、草稿、历史、微调与 A/B 保持原行为|`desktop:smoke:scheduling[-restart]` · phase21-*.json|
|P21-26|真实桌面|三种显示条件及独立进程输出一致，窄窗不遮挡，深色主题及 B 后缀保留|`desktop:smoke:scheduling[-restart]` · phase21-*.json|
|P21-27|旧行为与新示例|Phase 18 反查、Phase 19 补位、Phase 20 预算与原生产流程均可复核，新示例断言覆盖关键样本|`desktop:smoke:scheduling[-restart]` · phase21-*.json|
|P21-28|完整交付|文档和测试索引、独立 PR、最终提交双平台 CI、Windows 回归和调度证据包均可核实|PR 核对 Windows、Ubuntu 和证据包|
