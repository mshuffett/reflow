/** Variable store with automatic persistence.
 *
 * Every variable is either **persistent** (auto-loaded on startup, auto-saved on
 * write through the adapter, debounced) or **ephemeral** (session-only). Persistence
 * is a property of the variable, declared once — writes are identical either way.
 */

export interface PersistenceAdapter {
  load(): Record<string, unknown>;
  save(data: Record<string, unknown>): void;
}

/** In-memory adapter (unit tests, or an explicit "no persistence" engine). */
export class MemoryAdapter implements PersistenceAdapter {
  data: Record<string, unknown> = {};
  load(): Record<string, unknown> {
    return structuredClone(this.data);
  }
  save(data: Record<string, unknown>): void {
    this.data = structuredClone(data);
  }
}

/** Browser adapter over localStorage. */
export class LocalStorageAdapter implements PersistenceAdapter {
  constructor(private key = "reflow:vars") {}
  load(): Record<string, unknown> {
    try {
      const raw = (globalThis as { localStorage?: Storage }).localStorage?.getItem(this.key);
      return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  save(data: Record<string, unknown>): void {
    (globalThis as { localStorage?: Storage }).localStorage?.setItem(
      this.key,
      JSON.stringify(data),
    );
  }
}

interface VarEntry {
  value: unknown;
  persistent: boolean;
}

export class VariableStore {
  private vars = new Map<string, VarEntry>();
  private persisted: Record<string, unknown>;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<(name: string) => void>();

  constructor(
    private adapter: PersistenceAdapter | null = null,
    private saveDebounceMs = 50,
  ) {
    this.persisted = adapter ? adapter.load() : {};
  }

  onChange(fn: (name: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /**
   * Idempotent declaration. For persistent variables a previously-saved value
   * wins over `initial` — that's what makes them "automatically persistent".
   * Re-declaring can flip persistence (e.g. user toggles var(0) → pvar(0)).
   */
  declare(name: string, initial: unknown, persistent: boolean): void {
    const existing = this.vars.get(name);
    if (existing) {
      if (existing.persistent !== persistent) {
        existing.persistent = persistent;
        this.scheduleSave();
      }
      return;
    }
    const value =
      persistent && Object.prototype.hasOwnProperty.call(this.persisted, name)
        ? this.persisted[name]
        : initial;
    this.vars.set(name, { value, persistent });
    if (persistent) this.scheduleSave();
    this.emit(name);
  }

  has(name: string): boolean {
    return this.vars.has(name);
  }

  get(name: string): unknown {
    return this.vars.get(name)?.value;
  }

  isPersistent(name: string): boolean {
    return this.vars.get(name)?.persistent ?? false;
  }

  /** Set a value. Undeclared names are implicitly declared ephemeral. */
  set(name: string, value: unknown): void {
    let entry = this.vars.get(name);
    if (!entry) {
      entry = { value, persistent: false };
      this.vars.set(name, entry);
    } else {
      if (Object.is(entry.value, value)) return;
      entry.value = value;
    }
    if (entry.persistent) this.scheduleSave();
    this.emit(name);
  }

  names(): string[] {
    return [...this.vars.keys()];
  }

  snapshot(): Record<string, { value: unknown; persistent: boolean }> {
    const out: Record<string, { value: unknown; persistent: boolean }> = {};
    for (const [k, v] of this.vars) out[k] = { value: v.value, persistent: v.persistent };
    return out;
  }

  private persistentSnapshot(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [k, v] of this.vars) if (v.persistent) out[k] = v.value;
    return out;
  }

  private scheduleSave(): void {
    if (!this.adapter) return;
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flushSave(), this.saveDebounceMs);
  }

  /** Force pending persistence to disk/storage now (tests, beforeunload). */
  flushSave(): void {
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    if (!this.adapter) return;
    this.persisted = this.persistentSnapshot();
    this.adapter.save(this.persisted);
  }

  private emit(name: string): void {
    for (const fn of this.listeners) fn(name);
  }
}
