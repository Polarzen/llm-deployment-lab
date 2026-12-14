export class VirtualFileSystem {
  #files = new Map<string, string>();

  write(path: string, content: string): void {
    this.#validatePath(path);
    const normalized = content.replaceAll("\r\n", "\n");
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(normalized.replace(/[\t\n]/g, ""))) {
      throw new Error("Virtual files must contain plain text");
    }
    this.#files.set(path, normalized);
  }

  read(path: string): string {
    this.#validatePath(path);
    const content = this.#files.get(path);
    if (content === undefined) {
      throw new Error("Virtual file does not exist");
    }
    return content;
  }

  list(): string[] {
    return [...this.#files.keys()].sort();
  }

  #validatePath(path: string): void {
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(path)) {
      throw new Error("Expected a file name in the virtual root");
    }
  }
}
