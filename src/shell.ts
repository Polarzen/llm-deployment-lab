import { GiB, models } from "./domain.ts";
import type { Lab } from "./lab.ts";

const help = [
  "help",
  "hardware show",
  "gpu set --vram <size>GiB",
  "ram set --ram <size>GiB",
  "model list",
  "model select <model-id>",
  "config show",
  "config set context <tokens>",
  "config set parallel <requests>",
  "config set gpuLayers <layers>",
  "config set precision <fp16|int8>",
  "llama-server -m virtual-model.gguf -ngl <layers> -c <tokens>",
  "simulate",
  "step",
  "run",
  "pause",
  "reset",
  "pwd",
  "ls",
  "cat <file-name>",
  "exit",
].join("\n");

function render(text: string): string {
  return `Simulation\n${text}`;
}

function renderData(data: unknown): string {
  const json = JSON.stringify(data, null, 2).replace(
    /(?!\n)[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,
    (character) =>
      character
        .split("")
        .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
        .join(""),
  );
  return render(json);
}

function integer(value: string): number {
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed)) {
    throw new Error("Expected a non-negative integer");
  }
  return parsed;
}

function gibibytes(value: string): number {
  if (!value.endsWith("GiB")) {
    throw new Error("Expected a size in GiB");
  }
  const bytes = integer(value.slice(0, -3)) * GiB;
  if (!Number.isSafeInteger(bytes)) {
    throw new Error("Size exceeds the supported range");
  }
  return bytes;
}

export class Shell {
  #lab: Lab;

  constructor(lab: Lab) {
    this.#lab = lab;
  }

  execute(line: string): string {
    if (/[^a-zA-Z0-9_./ -]/.test(line)) {
      throw new Error("Command contains unsupported characters");
    }
    const tokens = line.trim().split(/ +/);
    switch (tokens.join(" ")) {
      case "help":
        return render(help);
      case "hardware show":
        return renderData(this.#lab.config.hardware);
      case "model list":
        return render(models.map(({ id }) => id).join("\n"));
      case "config show":
        return renderData(this.#lab.config);
      case "simulate":
        this.#lab.restart();
        return this.#run();
      case "step": {
        const event = this.#lab.step();
        return event === undefined ? render("No pending events") : renderData(event);
      }
      case "run":
        return this.#run();
      case "pause":
        this.#lab.pause();
        return render("Paused");
      case "reset":
        this.#lab.reset();
        return render("Reset");
      case "pwd":
        return render("/");
      case "ls":
        return render(this.#lab.files.list().join("\n"));
      case "exit":
        return "exit";
    }

    const [command, action, key, value] = tokens;
    if (tokens.length === 2 && command === "cat") {
      return render(this.#lab.files.read(action));
    }
    if (tokens.length === 3 && command === "model" && action === "select") {
      this.#lab.update({ model: key });
      return renderData(this.#lab.config);
    }
    if (tokens.length === 4 && action === "set") {
      if (command === "gpu" && key === "--vram") {
        this.#lab.update({ hardware: { ...this.#lab.config.hardware, vram: gibibytes(value) } });
        return renderData(this.#lab.config.hardware);
      }
      if (command === "ram" && key === "--ram") {
        this.#lab.update({ hardware: { ...this.#lab.config.hardware, ram: gibibytes(value) } });
        return renderData(this.#lab.config.hardware);
      }
      if (command === "config") {
        this.#setConfig(key, value);
        return renderData(this.#lab.config);
      }
    }
    if (command === "llama-server") {
      this.#parseLlamaServer(tokens);
      return renderData(this.#lab.config);
    }
    throw new Error("Unsupported command or arguments");
  }

  #run(): string {
    const events = this.#lab.run();
    const lines = events.map((event) => `[${event.timestamp}] ${event.type}`);
    const { weightBytes, kvBytes, capacity } = this.#lab.state;
    if (capacity) {
      lines.push(
        `Analytical Estimate (bytes) | weights ${weightBytes} | KV ${kvBytes}`,
        `GPU ${capacity.gpu.requiredBytes} / ${capacity.gpu.availableBytes}`,
        `RAM ${capacity.ram.requiredBytes} / ${capacity.ram.availableBytes}`,
        "Unknown: activations, runtime overhead and performance",
      );
    }
    return render(lines.join("\n"));
  }

  #setConfig(key: string, value: string): void {
    switch (key) {
      case "context":
      case "parallel":
      case "gpuLayers":
        this.#lab.update({ [key]: integer(value) });
        return;
      case "precision":
        if (value === "fp16" || value === "int8") {
          this.#lab.update({ precision: value });
          return;
        }
    }
    throw new Error("Unsupported configuration setting or value");
  }

  #parseLlamaServer(tokens: string[]): void {
    if (tokens.length !== 7) {
      throw new Error("Expected -m virtual-model.gguf, -ngl and -c");
    }
    const args = new Map([
      [tokens[1], tokens[2]],
      [tokens[3], tokens[4]],
      [tokens[5], tokens[6]],
    ]);
    const layers = args.get("-ngl");
    const context = args.get("-c");
    if (args.get("-m") !== "virtual-model.gguf" || layers === undefined || context === undefined) {
      throw new Error("Expected -m virtual-model.gguf, -ngl and -c");
    }
    this.#lab.update({
      model: "gqa",
      gpuLayers: integer(layers),
      context: integer(context),
      parallel: 1,
    });
  }
}
