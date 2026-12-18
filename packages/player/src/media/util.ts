const loaded = new Map<string, Promise<void>>();

export function loadScript(src: string): Promise<void> {
  let p = loaded.get(src);
  if (!p) {
    p = new Promise<void>((resolve, reject) => {
      const s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => reject(new Error(`Failed to load ${src}`));
      document.head.appendChild(s);
    });
    loaded.set(src, p);
  }
  return p;
}

/** Providers without frequent time events are polled while playing (~4 Hz). */
export class TimePoller {
  private id: ReturnType<typeof setInterval> | null = null;
  constructor(
    private readonly tick: () => void,
    private readonly ms = 250,
  ) {}
  start() {
    if (!this.id) this.id = setInterval(this.tick, this.ms);
  }
  stop() {
    if (this.id) clearInterval(this.id);
    this.id = null;
  }
}
