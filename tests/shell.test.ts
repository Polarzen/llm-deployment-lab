import assert from "node:assert/strict";
import test from "node:test";
import { GiB } from "../src/domain.ts";
import { Lab } from "../src/lab.ts";
import { Shell } from "../src/shell.ts";
import { VirtualFileSystem } from "../src/vfs.ts";

test("shell queries and updates simulation settings", () => {
  const lab = new Lab();
  const shell = new Shell(lab);
  const initial = lab.config;
  assert.match(shell.execute("  help   "), /^Simulation\n.*hardware show/s);
  assert.match(shell.execute("hardware show"), /^Simulation\n.*"vram"/s);
  assert.equal(shell.execute("model list"), "Simulation\ndense\ngqa");
  assert.match(shell.execute("config show"), /^Simulation\n.*"context"/s);
  shell.execute("gpu set --vram 8GiB");
  shell.execute("ram set --ram 16GiB");
  shell.execute("model select dense");
  shell.execute("config set context 8192");
  shell.execute("config set parallel 2");
  shell.execute("config set parallel 1");
  shell.execute("config set gpuLayers 0");
  shell.execute("config set precision int8");
  assert.deepEqual(lab.config, {
    hardware: { ...initial.hardware, vram: 8 * GiB, ram: 16 * GiB },
    model: "dense",
    context: 8192,
    parallel: 1,
    gpuLayers: 0,
    precision: "int8",
  });
  assert.match(shell.execute("reset"), /^Simulation/);
  assert.deepEqual(lab.config, initial);
  assert.equal(shell.execute("exit"), "exit");
});

test("shell escapes terminal controls in displayed configuration", () => {
  const lab = new Lab();
  const cpu = "CPU\u009b2J\u{e0001}";
  lab.update({ hardware: { ...lab.config.hardware, cpu } });
  const output = new Shell(lab).execute("hardware show");
  assert.match(output, /CPU\\u009b2J\\udb40\\udc01/);
  assert.equal(JSON.parse(output.slice("Simulation\n".length)).cpu, cpu);
});

test("llama-server maps exactly three supported flags to one configuration", () => {
  const lab = new Lab();
  const shell = new Shell(lab);
  shell.execute("model select dense");
  shell.execute("config set parallel 2");
  assert.match(shell.execute("llama-server -m virtual-model.gguf -ngl 32 -c 8192"), /^Simulation/);
  assert.equal(lab.config.model, "gqa");
  assert.equal(lab.config.context, 8192);
  assert.equal(lab.config.gpuLayers, 32);
  assert.equal(lab.config.parallel, 1);
  shell.execute("llama-server -c 4096 -m virtual-model.gguf -ngl 0");
  assert.equal(lab.config.context, 4096);
  assert.equal(lab.config.gpuLayers, 0);
});

test("shell rejects unsupported commands and malformed arguments before any configuration change", () => {
  const lab = new Lab();
  const shell = new Shell(lab);
  const initial = lab.config;
  for (const line of [
    "",
    "help extra",
    "help; exit",
    "help | exit",
    "help && exit",
    "help > output.txt",
    "help\nexit",
    "help\t",
    "help\u001b",
    "help\u202e",
    "powershell Get-ChildItem",
    "ollama run qwen3",
    "curl example.com",
    "model select missing",
    "gpu set --vram 8GB",
    "config set context 4.5",
    "config set parallel 0",
    "config set precision fp32",
    "config set unknown 1",
    "llama-server -m virtual-model.gguf -c 8192",
    "llama-server -m ./virtual-model.gguf -ngl 32 -c 8192",
    "llama-server -m virtual-model.gguf -ngl 32 -ngl 1",
    "llama-server -m virtual-model.gguf -ngl 32 -c 8192 --port 8080",
    "llama-server -m virtual-model.gguf -ngl 0 -c 9999999",
  ]) {
    assert.throws(() => shell.execute(line), Error, JSON.stringify(line));
    assert.deepEqual(lab.config, initial);
  }
});

test("shell restarts a simulation and labels event output", (t) => {
  const lab = new Lab();
  const shell = new Shell(lab);
  const restart = t.mock.method(lab, "restart");
  const first = shell.execute("step");
  assert.match(first, /^Simulation\n\{/);
  assert.match(shell.execute("pause"), /^Simulation/);
  assert.match(shell.execute("run"), /^Simulation\n\[/);
  assert.equal(restart.mock.callCount(), 0);
  assert.match(shell.execute("simulate"), /^Simulation\n\[/);
  assert.equal(restart.mock.callCount(), 1);
  assert.match(shell.execute("step"), /No pending events/);
});

test("virtual files are local to their instance and cat displays content as text", () => {
  const lab = new Lab();
  const shell = new Shell(lab);
  const content = "powershell Get-ChildItem; curl example.com\nexit";
  const initial = lab.config;
  lab.files.write("commands.txt", content);
  lab.files.write("config.json", '{\r\n\t"context": 8192\r\n}');
  assert.deepEqual(new VirtualFileSystem().list(), []);
  assert.equal(lab.files.read("config.json"), '{\n\t"context": 8192\n}');
  assert.equal(shell.execute("pwd"), "Simulation\n/");
  assert.equal(shell.execute("ls"), "Simulation\ncommands.txt\nconfig.json");
  assert.equal(shell.execute("cat commands.txt"), `Simulation\n${content}`);
  assert.deepEqual(lab.config, initial);
  assert.throws(() => shell.execute("cat missing.txt"), Error);
  assert.throws(() => shell.execute("cat commands.txt extra"), Error);
  assert.throws(() => shell.execute("cat ../commands.txt"), Error);
});

test("virtual files reject external paths and terminal controls", () => {
  const files = new VirtualFileSystem();
  files.write("safe.txt", "initial content");
  for (const path of [
    ".",
    "..",
    "../safe.txt",
    "..\\safe.txt",
    "/safe.txt",
    "C:\\Windows\\win.ini",
    "C:win.ini",
    "\\\\server\\share\\win.ini",
    "//server/share/win.ini",
    "%2e%2e%2fsafe.txt",
    "safe.txt:stream",
    "safe.txt\n",
  ]) {
    assert.throws(() => files.write(path, "text"), Error, JSON.stringify(path));
    assert.throws(() => files.read(path), Error, JSON.stringify(path));
  }
  for (const content of ["\u001b[2J", "\u009b2J", "a\u0000b", "a\rhelp", "a\u202eb"]) {
    assert.throws(() => files.write("safe.txt", content), Error);
  }
  assert.deepEqual(files.list(), ["safe.txt"]);
  assert.equal(files.read("safe.txt"), "initial content");
});
