import { build } from "esbuild";
import { copyFile, mkdir } from "node:fs/promises";
await mkdir("dist/desktop", {recursive:true});
await build({entryPoints:["desktop/renderer.tsx"],bundle:true,platform:"browser",loader:{".llmplan":"text"},format:"iife",jsx:"automatic",target:"chrome130",outfile:"dist/desktop/renderer.js",define:{"process.env.NODE_ENV":JSON.stringify("production")},legalComments:"external"});
await copyFile("desktop/index.html", "dist/desktop/index.html");await build({entryPoints:["desktop/experiment-validation.ts"],bundle:true,platform:"node",format:"cjs",target:"node24",outfile:"dist/desktop-main/validation.cjs"});
