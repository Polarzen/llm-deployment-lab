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
