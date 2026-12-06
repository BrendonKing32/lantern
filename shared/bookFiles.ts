// The Markdown layout of one novel, shared by the browser's Markdown export and the Worker's
// Download everything, so import reads both the same way:
//
//   <book>/<book>.md                         the whole book, with exact titles
//   <book>/chapters/[NN act/]NN chapter.md   one file per chapter

export interface BookText {
  title: string;
  /** The act title, on the first chapter of each act. */
  part?: string;
  content: string;
}

/** A title made safe for a file or folder name. */
export function slug(title: string): string {
  const s = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/\s+/g, " ");
  return s || "Untitled";
}

/** The act title to show before each chapter: only on the first chapter of an act. */
export function partTitles(chapters: { act_id?: string | null }[], acts: { id: string; title: string }[]): (string | undefined)[] {
  const title = new Map(acts.map((a) => [a.id, a.title]));
  return chapters.map((c, i) => {
    const act = c.act_id && title.has(c.act_id) ? c.act_id : null;
    const prev = i > 0 ? chapters[i - 1].act_id : null;
    return act && act !== prev ? title.get(act) : undefined;
  });
}

const width = (n: number) => Math.max(2, String(n).length);

/**
 * The novel's Markdown files, keyed by path inside the zip, and each chapter's path in book order.
 * `dir` is the book's folder.
 */
export function markdownBookFiles(title: string, texts: BookText[], dir = slug(title)): { files: Record<string, string>; chapters: string[] } {
  const files: Record<string, string> = {};
  const chapters: string[] = [];
  const whole: string[] = [`# ${title}`];
  // With acts, each act is a folder and a "##" heading, and chapters drop to "###".
  const hasParts = texts.some((t) => t.part);
  const partWidth = width(texts.filter((t) => t.part).length);
  const chapterWidth = width(texts.length);
  let folder = "";
  let parts = 0;
  texts.forEach((t, i) => {
    if (t.part) {
      parts += 1;
      folder = `${String(parts).padStart(partWidth, "0")} ${slug(t.part)}/`;
      whole.push(`## ${t.part}`);
    }
    const n = String(i + 1).padStart(chapterWidth, "0");
    const path = `${dir}/chapters/${folder}${n} ${slug(t.title)}.md`;
    files[path] = t.content.endsWith("\n") ? t.content : `${t.content}\n`;
    chapters.push(path);
    whole.push(`${hasParts ? "###" : "##"} ${t.title}`, t.content.trim());
  });
  files[`${dir}/${dir}.md`] = `${whole.join("\n\n")}\n`;
  return { files, chapters };
}
