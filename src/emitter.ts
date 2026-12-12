export class TypedEmitter<E extends { [k: string]: any }> {
  private listeners = new Map<keyof E, Set<(p: any) => void>>();

  /** Subscribe. Returns a function that unsubscribes. */
  on<K extends keyof E>(event: K, fn: (payload: E[K]) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => this.off(event, fn);
  }

  once<K extends keyof E>(event: K, fn: (payload: E[K]) => void): () => void {
    const off = this.on(event, (p) => { off(); fn(p); });
    return off;
  }

  off<K extends keyof E>(event: K, fn: (payload: E[K]) => void): void { this.listeners.get(event)?.delete(fn); }

  removeAllListeners(): void { this.listeners.clear(); }

  /** Never throws: a failing listener must not break a live call. */
  protected emit<K extends keyof E>(event: K, payload: E[K]): void {
    const set = this.listeners.get(event);
    if (!set) return;
    for (const fn of [...set]) {
      try { fn(payload); } catch (e) { if (event !== 'error') this.emit('error' as K, (e instanceof Error ? e : new Error(String(e))) as E[K]); }
    }
  }
}
