import { stdin, stdout } from "node:process";
import { createInterface } from "node:readline";
import { createReferenceWorkspace } from "./reference-workspace.ts";
import { WorkspaceShell } from "./workspace-shell.ts";

const workspace = createReferenceWorkspace();
const shell = new WorkspaceShell(workspace);
const terminal = createInterface({ input: stdin, output: stdout, terminal: Boolean(stdin.isTTY) });
stdout.write("Simulation | Reference workspace | help for commands, exit to close\n");
for await (const line of terminal) {
  if (line.trim() === "exit") {
    terminal.close();
    break;
  }
  if (!line.trim()) continue;
  try {
    stdout.write(`${shell.execute(line)}\n`);
    if (line.trim() === "simulate" || line.trim() === "simulation step") {
      const snapshot = workspace.snapshot;
      const event = snapshot.deployment?.events.at(-1);
      stdout.write(
        `Simulation | ${event?.type ?? "UNKNOWN"} | ${snapshot.allocations.reduce((sum, item) => sum + item.allocatedBytes, 0)} allocated bytes\n`,
      );
    }
  } catch (error) {
    stdout.write(
      `Simulation | Error: ${error instanceof Error ? error.message : "Unknown error"}\n`,
    );
  }
}
