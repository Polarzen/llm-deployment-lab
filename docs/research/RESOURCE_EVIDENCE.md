# Phase 2 Resource Evidence · Simulation

Rule identifier: `phase2-resource-v1`. This is arithmetic and provenance, not an engine or a calibrated performance model. The desktop resource panel reads the active scene’s actual model, weight, KV, and resource-check events. Its separate layout exercise uses the same checked manifest rules and never changes deployment settings or allocates memory.

## Pinned layout evidence

The upstream implementation is llama.cpp v1.1.1, commit [1579b02545274244eb159d204218d8dfab37baf0](https://github.com/ggml-org/llama.cpp/commit/1579b02545274244eb159d204218d8dfab37baf0), with the [MIT licence](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/LICENSE). This project uses its format facts and does not copy upstream implementation.

- [ggml-common.h](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/ggml-common.h#L185-L241): Q4_0 uses 32 values, sixteen bytes of packed nibbles and a two-byte half scale (18 B total). Q8_0 uses 32 bytes of signed values and a two-byte half scale (34 B total). Static assertions rule out extra padding in these blocks.
- [ggml.c row sizing](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/ggml.c#L1305-L1309) and [ggml-quants.c](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/ggml-quants.c#L101-L104): axis 0 is the contiguous row; it must be divisible by the block size. The simulator rejects nonintegral rows instead of assuming zero fill.
- [gguf.cpp size and padding](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/gguf.cpp#L723-L752): separate alignment for metadata/headers and padded tensor sizes. The synthetic file estimate accepts an explicitly supplied complete header byte count, never reads a GGUF or a model weight file, and is distinct from runtime resident memory.

## Independent hand checks

| Input | Calculation | Expected |
|---|---|---:|
| Q4_0 tensor, 64 × 3 | 2 blocks × 3 rows × 18 B | 108 B |
| Q8_0 tensor, 64 × 3 | 2 × 3 × 34 B | 204 B |
| Mixed manifest: above Q4_0 plus Q8_0 32 × 2 and FP16 3 × 2 | 108 + 68 + 12 | 188 B tensor payload |
| Synthetic file, mixed manifest, 77 B complete header and 32 B alignment | 96 + 128 + 96 + 32 | 352 B synthetic container |
| E06 Q4_0 exercise, shared matrix plus the FP16 vector | payload 108 + 12; file 96 + 128 + 32 | 120 B / 256 B |
| E06 Q8_0 exercise, same dimensions and header | payload 204 + 12; file 96 + 224 + 32 | 216 B / 352 B |
| Q4_0, 48 values in one row | 48 is not divisible by 32 | Rejected |
| Mixed tensors without a verified container manifest | No verified file layout | Unknown |

Capacity accounting accepts only safe integer byte counts; reservations and unrelated allocations are subtracted exactly. Calibrated measurements are not claimed. Workspace storage reservations require a file estimate. The built-in synthetic virtual-file rule uses a 64-byte complete teaching header plus aligned payload. For published metadata presets and manual imports without file-layout evidence, the storage result remains Unknown and no storage allocation is committed. Memory-only readiness is labeled separately.

## Phase 3 teaching layouts

`phase3-resource-v1` adds Q4_1 and Q5_0 for numeric manifest exercises only. `phase2-resource-v1` continues to reject these encodings. No change to Phase 2 deployment storage or trace semantics is implied.

- [Q4_1 block](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/ggml-common.h#L191-L202): 32 contiguous values, 16 bytes of packed quants plus two 2-byte fields; 20 B per block.
- [Q5_0 block](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/ggml-common.h#L216-L222): 32 contiguous values, 16 low-bit bytes plus 4 high-bit bytes and a 2-byte scale; 22 B per block.
- [GGML row rule](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/ggml.c#L1305-L1309): exact divisibility on axis 0. 48 ? 2 is invalid for all four block encodings even though 96 is divisible by 32. Source licence: MIT at the same revision.
- Independent hand check, shape 64 ? 3: six blocks, so Q4_0/Q4_1/Q5_0/Q8_0 yield 108/120/132/204 B respectively. Q4_1 plus Q5_0 plus FP16 3 ? 2 gives 264 B of payload. With a synthetic 77 B header and 32 B alignment, separate terms are 96, 128, 160 and 32 B; the total is 416 B, including 75 B of padding.
- The [container alignment rule](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/gguf.cpp#L722-L759) is the evidence for aligning sections, not evidence that any real file has this header. Missing header metadata leaves file size Unknown while independently known tensor rows remain inspectable. No true weights, resident memory or performance are inferred.

## Phase 3 证据登记

基准仍是 llama.cpp SHA 1579b02545274244eb159d204218d8dfab37baf0（[上游 MIT](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/LICENSE)）。项目自行实现整数规则，不复制完整源码。

- phase3-resource-v1 / Q4_1：依据 [ggml-common.h:185–241](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/ggml-common.h#L185-L241)；32 元素，16 B 数据 + 4 B 字段。Q5_0：16 B 低位 + 4 B 高位 + 2 B 字段。Q4_0 为 18 B/块，Q8_0 为 34 B/块。64×3 的四个预期依次为 108/120/132/204 B。
- [ggml.c:1305–1309](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/ggml.c#L1305-L1309)：按连续行校验整块；不允许用全张量总数取代行宽，不推断补块。各维正安全整数，乘积用整数再验证是否可精确表达。
- [gguf.cpp:723–752](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/gguf.cpp#L723-L752) 只为显式对齐提供证据。项目合成约定：头部和各张量分别向上对齐。77 B 头、32 B 对齐、120+132+12 B 载荷得到 96+128+160+32=416 B，填充 75 B。缺头/不完整/未知编码时相应总量为 Unknown。
- K/V： [K/V 张量创建](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/src/llama-kv-cache.cpp#L209-L244)、[参数](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/common/arg.cpp#L2325-L2351) 证明上游区分 K/V 类型；[流与 V 宽度](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/src/llama-kv-cache.cpp#L79-L150)、[上下文填充](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/src/llama-context.cpp#L357-L375)、[Flash Attention 与块约束](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/src/llama-context.cpp#L4177-L4210)、[设备探测](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/src/llama-context.cpp#L598-L633) 显示真实行为还受统一缓存、分流、转置、槽位对齐与后端条件约束。项目不模拟这些机制，也不保证参数可在真实设备使用。

补充交叉检查：[参考量化实现及整分断言](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/ggml-quants.c#L171-L176)、[Q4_1/Q5_0 行尺寸返回](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/ggml/src/ggml-quants.c#L2048-L2110) 和 [代表性上游量化测试](https://github.com/ggml-org/llama.cpp/blob/1579b02545274244eb159d204218d8dfab37baf0/tests/test-quantize-fns.cpp#L368-L383)。仅核对其实现与测试，不执行上游二进制或脚本。
