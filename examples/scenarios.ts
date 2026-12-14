import { defaultConfig } from "../src/domain.ts";
import { Lab } from "../src/lab.ts";
import { Shell } from "../src/shell.ts";
import { legion, legionName } from "./legion.ts";

const lab = new Lab({ ...defaultConfig, hardware: legion });
const shell = new Shell(lab);
console.log("Simulation |", legionName, "| Analytical Estimate | weights + FP16 KV only");
for (const command of [
  "config set context 4096",
  "llama-server -m virtual-model.gguf -ngl 32 -c 8192",
  "gpu set --vram 12GiB",
  "config set parallel 2",
  "config set precision int8",
  "model select dense",
  "config set gpuLayers 0",
  "config set parallel 4",
]) {
  shell.execute(command);
  const result = lab.run().at(-1);
  const { weightBytes, kvBytes, capacity } = lab.state;
  console.log(command, { weightBytes, kvBytes, ...capacity, outcome: result?.type });
}
