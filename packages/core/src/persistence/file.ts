/** Node-only file persistence adapter. Kept out of src/index.ts so the browser
 * bundle never touches node:fs. Import via '@reflow/core/persistence/file'. */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { PersistenceAdapter } from "../variables.ts";

export class FileAdapter implements PersistenceAdapter {
  constructor(private path: string) {}

  load(): Record<string, unknown> {
    try {
      if (!existsSync(this.path)) return {};
      return JSON.parse(readFileSync(this.path, "utf8")) as Record<string, unknown>;
    } catch {
      return {};
    }
  }

  save(data: Record<string, unknown>): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = this.path + ".tmp";
    writeFileSync(tmp, JSON.stringify(data, null, 2));
    renameSync(tmp, this.path);
  }
}
