import { createInterface } from "node:readline";
import { Lab } from "./lab.ts";
import { Shell } from "./shell.ts";

const lab = new Lab();
lab.files.write("example.json", '{"context":4096,"parallel":1}');
const shell = new Shell(lab);
const input = createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: "Simulation> ",
  crlfDelay: Infinity,
});
console.log("LLM Deployment Lab | Simulation | help / exit");
if (process.stdin.isTTY) input.prompt();
for await (const line of input) {
  if (line.trim()) {
    try {
      const response = shell.execute(line);
      if (response === "exit") break;
      console.log(response);
    } catch (error) {
      console.log("Simulation error", error instanceof Error ? error.message : "Invalid command");
    }
  }
  if (process.stdin.isTTY) input.prompt();
}
