export interface VirtualEntry {
  path: string;
  kind: "directory" | "text";
  text?: string;
}
export const virtualRoots: readonly VirtualEntry[] = [
  "/home",
  "/models",
  "/config",
  "/logs",
  "/tmp",
  "/opt",
  "/opt/ollama",
  "/opt/llama.cpp",
].map((path) => ({ path, kind: "directory" as const }));

export function virtualPath(path: string, cwd = "/"): string {
  if (
    typeof path !== "string" ||
    path.length === 0 ||
    !/^[a-zA-Z0-9_./-]{1,160}$/.test(path) ||
    path.includes("//")
  )
    throw new Error("Invalid virtual path");
  if (path === ".") return cwd;
  const resolved = path.startsWith("/") ? path : (cwd === "/" ? "/" : `${cwd}/`) + path;
  if (resolved === "/") return resolved;
  const segments = resolved.slice(1).split("/");
  if (
    resolved.length > 160 ||
    segments.length > 8 ||
    segments.some((x) => !/^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,47}$/.test(x) || x.endsWith("."))
  )
    throw new Error("Invalid virtual path component");
  return resolved;
}

const all = (files: readonly VirtualEntry[]) => [...virtualRoots, ...files];

export function virtualDirectory(files: readonly VirtualEntry[], path: string): boolean {
  return path === "/" || all(files).some((f) => f.path === path && f.kind === "directory");
}
export function virtualList(files: readonly VirtualEntry[], path: string): string[] {
  if (!virtualDirectory(files, path)) throw new Error("Virtual directory does not exist");
  const prefix = path === "/" ? "/" : `${path}/`;
  return all(files)
    .map((f) => f.path)
    .filter((x) => x.startsWith(prefix) && !x.slice(prefix.length).includes("/"))
    .map((x) => x.slice(prefix.length))
    .sort();
}
export function virtualRead(files: readonly VirtualEntry[], path: string): string {
  const entry = files.find((f) => f.path === path && f.kind === "text");
  if (!entry || entry.text === undefined) throw new Error("Virtual text file does not exist");
  return entry.text;
}
export function modifyVirtualFiles(
  files: VirtualEntry[],
  mode: "mkdir" | "touch" | "write" | "remove",
  rawPath: string,
  rawText?: string,
): boolean {
  if (!["mkdir", "touch", "write", "remove"].includes(mode))
    throw new Error("Invalid virtual file operation");
  const path = virtualPath(rawPath);
  if (path === "/" || virtualRoots.some((f) => f.path === path))
    throw new Error("Virtual root directories are protected");
  if (!virtualDirectory(files, path.slice(0, path.lastIndexOf("/")) || "/"))
    throw new Error("Virtual parent directory does not exist");
  const old = files.findIndex((f) => f.path === path);
  if (mode === "remove") {
    if (old === -1) throw new Error("Virtual entry does not exist");
    if (files.some((f) => f.path.startsWith(`${path}/`)))
      throw new Error("Virtual directory is not empty");
    files.splice(old, 1);
    return true;
  }
  if (old >= 0 && (mode === "mkdir" || files[old].kind === "directory"))
    throw new Error("Virtual entry already exists");
  if (mode === "touch" && old >= 0) return false;
  const next: VirtualEntry =
    mode === "mkdir"
      ? { path, kind: "directory" }
      : { path, kind: "text", text: mode === "touch" ? "" : rawText };
  if (
    next.kind === "text" &&
    (typeof next.text !== "string" ||
      new TextEncoder().encode(next.text).length > 8192 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(next.text.replace(/[\n\t]/g, "")))
  )
    throw new Error("Virtual files require bounded plain text");
  if (old >= 0) files[old] = next;
  else {
    if (files.length >= 128) throw new Error("Virtual file limit reached");
    files.push(next);
  }
  return true;
}
