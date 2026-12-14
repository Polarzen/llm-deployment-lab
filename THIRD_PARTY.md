# 第三方清单

本仓库采用 [Apache-2.0](LICENSE)。Phase 0 模拟器仅调用 Node.js 内置 API，用户自行提供 [Node.js 24](https://github.com/nodejs/node/blob/v24.16.0/LICENSE)（主体 MIT，附带组件分别授权）。没有内嵌 Node、模型数据或调研项目代码。合成数据由项目定义。若将来分发运行时，需要另行保留其完整声明。

|范围|组件和版本|许可与使用方式|
|---|---|---|
|开发|[TypeScript 5.9.3](https://github.com/microsoft/TypeScript/blob/v5.9.3/LICENSE.txt)|Apache-2.0，只做静态检查|
|开发|[@types/node 24.10.1](https://www.npmjs.com/package/@types/node/v/24.10.1) 和 [undici-types 7.16.0](https://www.npmjs.com/package/undici-types/v/7.16.0)|MIT，类型声明，不导入运行时|
|开发|[@biomejs/biome 2.3.11](https://www.npmjs.com/package/@biomejs/biome/v/2.3.11) 和同版本 @biomejs/cli-* 平台二进制|MIT OR Apache-2.0，按 Apache-2.0 选项，格式化与 lint|
|CI|[actions/checkout](https://github.com/actions/checkout/blob/fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09/LICENSE)、[actions/setup-node](https://github.com/actions/setup-node/blob/a0853c24544627f65ddf259abe73b1d18a591444/LICENSE) v5|MIT，工作流按提交锁定，未随应用分发|

[锁文件](package-lock.json) 列出各 OS 可选包、下载位置和完整性摘要。开发工具与模拟代码分离。MIT 复制或分发须保留版权与许可声明。Apache-2.0 再分发须附许可证，标识修改，保留相关版权、归属与适用 NOTICE，并核对专利条款。仅研究的项目见[审查索引](docs/research/OPEN_SOURCE_REVIEW.md)，不会随本项目分发。

## Phase 1 desktop build dependencies

The desktop build bundles React 19.3.1, React DOM 19.3.1, React Flow 13.1.0, and xterm.js 6.0.0. Electron 45.7.0 supplies the desktop runtime; esbuild 0.28.2 supplies the build tool. The npm package metadata for each named direct dependency declares MIT. The lockfile records exact resolved versions and integrity hashes for the full dependency graph. Use npm installation with lifecycle scripts disabled and invoke only the inspected Electron installer to get its checksum-verified runtime. The renderer build copies esbuild-generated bundle legal notices beside the JS and CSS. Electron runtime redistribution must retain its distribution notices (including Chromium notices); no Windows installer or bundled runtime is published by this branch.

Qwen model catalog entries are factual configuration and parameter metadata with fixed-source links and revision IDs, not weights, upstream implementation code, or redistributed model assets.
