// What a reader typed and sent in answer to a review link's questions, kept in their own browser by
// link and question (docs/design/reader-questions.md). The server never gives an answer back.

/** The longest answer the Worker takes, counted once the spaces around it are gone. */
export const MAX_ANSWER_LENGTH = 2000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One question's box: what is typed but not sent, and what the author has, with the words it answered. */
export interface KeptAnswer {
  draft: string | null;
  sent: { body: string; question: string } | null;
}

const NOTHING: KeptAnswer = { draft: null, sent: null };

/** Anything unexpected, from another version of this page or another script, is treated as not there. */
function parseKept(text: string | null): KeptAnswer {
  let value: unknown;
  try { value = JSON.parse(text ?? "null"); } catch { return NOTHING; }
  if (typeof value !== "object" || value === null) return NOTHING;
  const { draft, sent } = value as { draft?: unknown; sent?: unknown };
  const { body, question } = (typeof sent === "object" && sent !== null ? sent : {}) as { body?: unknown; question?: unknown };
  return {
    draft: typeof draft === "string" ? draft : null,
    sent: typeof body === "string" && typeof question === "string" ? { body, question } : null,
  };
}

/**
 * One link's answers in this browser. What can't be stored, because storage is blocked or full, is
 * held here until the page closes, so nothing typed goes while the reader moves between chapters.
 */
export class ReaderAnswers {
  private readonly unsaved = new Map<string, string | null>();
  private readonly prefix: string;

  constructor(
    token: string,
    private readonly storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null,
    private readonly makeKey: () => string = () => crypto.randomUUID(),
  ) {
    this.prefix = `lantern:answers:${token}:`;
  }

  private get(name: string): string | null {
    const held = this.unsaved.get(name);
    if (held !== undefined) return held;
    try { return this.storage?.getItem(this.prefix + name) ?? null; } catch { return null; }
  }

  private set(name: string, value: string | null) {
    try {
      if (!this.storage) throw new Error("No storage");
      if (value === null) this.storage.removeItem(this.prefix + name);
      else this.storage.setItem(this.prefix + name, value);
      this.unsaved.delete(name);
    } catch {
      this.unsaved.set(name, value);
    }
  }

  /** Whether a storage event is about this link's answers. A null key means everything was cleared. */
  owns(key: string | null): boolean {
    return key === null || key.startsWith(this.prefix);
  }

  /**
   * This browser's key for answers: random, made when the first is sent, and nothing to do with the
   * reading-progress key (`readerKeyFor`). The two must never go in one request, or the author could
   * tell which numbered reader gave a name.
   */
  key(): string {
    const kept = this.get("key");
    if (kept && UUID.test(kept)) return kept;
    const key = this.makeKey();
    this.set("key", key);
    return key;
  }

  /** The name given with answers, so changing one later doesn't take the name off it. */
  name(): string {
    return this.get("name") ?? "";
  }

  keepName(name: string) {
    this.set("name", name || null);
  }

  read(questionId: string): KeptAnswer {
    return parseKept(this.get(`question:${questionId}`));
  }

  private write(questionId: string, kept: KeptAnswer) {
    this.set(`question:${questionId}`, kept.draft === null && !kept.sent ? null : JSON.stringify(kept));
  }

  /** What the box for a question shows. */
  text(questionId: string): string {
    const { draft, sent } = this.read(questionId);
    return draft ?? sent?.body ?? "";
  }

  type(questionId: string, text: string) {
    const { sent } = this.read(questionId);
    this.write(questionId, { draft: text === (sent?.body ?? "") ? null : text, sent });
  }

  /** The author has `text`, sent from the box as it was then. What was typed since stays as a draft. */
  sent(questionId: string, question: string, text: string) {
    const body = text.trim();
    const now = this.text(questionId);
    this.write(questionId, { draft: now === text || now === body ? null : now, sent: { body, question } });
  }

  /**
   * Whether the author has what the box shows. An answer to other words isn't one to these: the
   * author can only reword a question after deleting its answers.
   */
  isSent(questionId: string, question: string): boolean {
    const { draft, sent } = this.read(questionId);
    return draft === null && sent?.question === question;
  }

  /** False when the browser couldn't keep this answer or the key that changes it. */
  isKept(questionId: string): boolean {
    return !this.unsaved.has("key") && !this.unsaved.has(`question:${questionId}`);
  }
}
