# Phase 26 historical compatibility fixtures

The v1, v2 and v3 cases use the previously committed projects under `examples/`. The files here are synthetic projects produced by the unmodified historical `src/experiment.ts` writer at the following commits:

- `writer-v4.llmlab`: Phase 16 merge `b159313e548b03bbdb9aa75e382ae21aa7806c87`
- `writer-v5.llmlab`: Phase 17 merge `b8620da5d1a623ba803062ed5f9398f1239b7afb`
- `writer-v6.llmlab`: Phase 18 merge `7cebcdda777d561fcb1f6fdcfac5980be570fb26`

Each uses that checkout's reference workspace and virtual SGLang installation. The model is `gqa` for v4 and `lab:moe-mla-4b` for v5 and v6; the context is 4096 and only v6 sets the formal shared prefix to 384. The projects are stopped, contain no trace, and use a fixed synthetic date. No schema labels were edited after serialization.
