/** How often, at most, the reader page sends a growing furthest point. */
export const PROGRESS_INTERVAL_MS = 15_000;

/** The reader's key for a link, kept in this browser. Falls back to one for this page's lifetime. */
export function readerKeyFor(token: string, storage: Pick<Storage, "getItem" | "setItem"> | null, make: () => string): string {
  const name = `lantern:reader:${token}`;
  try {
    const saved = storage?.getItem(name);
    if (saved) return saved;
    const key = make();
    storage?.setItem(name, key);
    return key;
  } catch {
    return make();
  }
}

/** The parts of `document` used to find the character offset at a point on screen. */
export interface CaretDocument {
  caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  caretRangeFromPoint?: (x: number, y: number) => { startContainer: Node; startOffset: number } | null;
}

export interface ManuscriptBox {
  /** The manuscript `<pre>`'s position on screen. */
  rect: { top: number; bottom: number; left: number; right: number; height: number };
  /** The node holding the manuscript text, and its length. */
  textNode: Node | null;
  length: number;
}

/**
 * The character offset of the manuscript text at screen height `y` (the bottom of the
 * viewport for progress, the top for a stop marker). Uses the caret under that point when
 * the browser can tell, or else the fraction of the manuscript above `y`.
 */
export function offsetAtHeight(doc: CaretDocument, box: ManuscriptBox, y: number): number {
  const { rect, length } = box;
  if (length === 0 || rect.height <= 0) return 0;
  if (y <= rect.top) return 0;
  if (y >= rect.bottom) return length;
  const x = rect.left + 1;
  const position = doc.caretPositionFromPoint?.(x, y);
  if (position && position.offsetNode === box.textNode) return Math.min(position.offset, length);
  const range = !position ? doc.caretRangeFromPoint?.(x, y) : null;
  if (range && range.startContainer === box.textNode) return Math.min(range.startOffset, length);
  return Math.round(((y - rect.top) / rect.height) * length);
}

/**
 * Sends a chapter's furthest point when it grows, at most every 15 seconds, and straight
 * away (with keepalive) when the page is hidden.
 */
export class ProgressReporter {
  private furthest = 0;
  private sent = 0;
  private lastSend = -Infinity;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly send: (furthest: number, keepalive: boolean) => void,
    private readonly clock: () => number = () => Date.now(),
    // Wrapped so the browser's timers are never called detached from window ("Illegal invocation").
    private readonly schedule: (fn: () => void, ms: number) => ReturnType<typeof setTimeout> = (fn, ms) => setTimeout(fn, ms),
    private readonly cancel: (timer: ReturnType<typeof setTimeout>) => void = (timer) => clearTimeout(timer),
  ) {}

  /** Report the furthest point now on screen. Only growth is ever sent. */
  seen(offset: number) {
    if (offset <= this.furthest) return;
    this.furthest = offset;
    const wait = this.lastSend + PROGRESS_INTERVAL_MS - this.clock();
    if (wait <= 0) this.flush(false);
    else this.timer ??= this.schedule(() => { this.timer = null; this.flush(false); }, wait);
  }

  /** Send anything unsent, for example when the page is hidden. */
  flush(keepalive: boolean) {
    if (this.timer) { this.cancel(this.timer); this.timer = null; }
    if (this.furthest <= this.sent) return;
    this.sent = this.furthest;
    this.lastSend = this.clock();
    this.send(this.furthest, keepalive);
  }

  stop() {
    if (this.timer) this.cancel(this.timer);
    this.timer = null;
  }
}
