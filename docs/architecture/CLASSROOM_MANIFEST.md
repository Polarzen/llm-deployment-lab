# 离线课堂文件契约 · Simulation

一份练习是清单、左报告、右报告三个文件。清单为 llmlab-classroom-manifest / v1（UTF-8 JSON ≤16 KiB，深度 ≤8）。报告为原样 llmlab-sweep-report / v1（≤1 MiB，深度 ≤20）；两侧文件路径、名字及所在目录均不参与绑定。输出 llmlab-classroom-evidence / v1（JSON 或等价文本 Markdown，≤64 KiB），不是可导入课堂文件或成绩凭证。

## 清单规范化

顶层顺序：kind, version, mode, lesson, lessonVersion, axis, focus, direction, left, right, requires。每侧顺序：bytes, sha256, reportVersion, resourceRule, kvLayout, status。UTF-8 紧凑 JSON，无 BOM、换行或自引用字段；SHA-256 小写十六进制。导出的可读 JSON 可带空白，解析后按上列顺序重新构造。左右报告摘要用原始文件字节；换行、空白、BOM 变化都必须重新制题。A 清单独立校验向量：a3feffb4868707622e7cc6b164b414b2877a06ed4afba5828b65b547a93c049c。

所有字段必须精确匹配；重复键、额外键、错误类型、小数、指数、负零、非安全整数被拒。历史 Phase 2 规则只支持 f16-f16；Phase 3 使用已声明的布局。方向固定右减左、轴固定 context；除 bound-kind 焦点为 null 外，焦点为正整数。各题 requires 必须等于内置题型的完整有序集合。见 classroom-lessons.ts 与仓库四份清单。

## 复核与判题边界

主进程用受限文件句柄的同一原始字节段解码、摘要并复核语义；校验文件身份、长度和修改状态，拒绝链接与外部路径。清单不触发任何额外读操作。备课、核对、证据导出只使用这次明确选取的稳定快照。渲染器不能提供路径、摘要、报告对象、写入文本、分数或正确标记。选文件或方向变化使上次结果失效；旧视图不提交新状态。专用保存会再次复算、核对代次并保护已打开输入。

只显示已复算的分项原值及范围，区分 not-sampled、not-run、not-mounted、file-size-unknown、not-checked、not-applicable、unknown 和已知的 0 B；单侧证据不能构造差值。旧报告及对照摘要版本不变。输出由固定枚举及受核对数值组成，不回显原始理由、诊断或路径。

讲义指纹只证明规范内容相同，文件摘要仅证明与这份清单一致；清单和两个报告能一起被替换。无签名、身份认证、真实硬件实测、独立作答证明或防作弊。本会话是否打开参考是应用内状态，不涵盖其他设备或先前操作。
