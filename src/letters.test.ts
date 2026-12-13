import { strFromU8, unzipSync } from "fflate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDocx } from "./export/docx";
import { clearDraft, copyLetter, draftsAvailable, lengthLine, letterHtml, letterPlain, readDraft, writeDraft } from "./letters";

function memoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
}
afterEach(() => vi.unstubAllGlobals());

describe("letter lengths", () => {
  it("counts words for a query, and words and pages for a synopsis", () => {
    expect(lengthLine("query", 312)).toBe("312 words");
    expect(lengthLine("query", 1)).toBe("1 word");
    expect(lengthLine("synopsis", 1140)).toBe("1,140 words · about 3 pages");
    expect(lengthLine("synopsis", 500)).toBe("500 words · about 1 page");
    expect(lengthLine("other", 0)).toBe("0 words · about 1 page");
  });
});

describe("copying a letter", () => {
  const md = "Dear Ms *Reed*,\n\nMy novel, **The Lamp**, is [[Mara|a story]] of loss.\n\n***\n\nThank you.";

  it("makes plain text without markdown marks, keeping scene-break lines", () => {
    expect(letterPlain(md)).toBe("Dear Ms Reed,\n\nMy novel, The Lamp, is a story of loss.\n\n***\n\nThank you.");
  });

  it("makes HTML with italics and bold", () => {
    const html = letterHtml(md);
    expect(html).toContain("<p>Dear Ms <em>Reed</em>,</p>");
    expect(html).toContain("<strong>The Lamp</strong>");
    expect(html).toContain('<p style="text-align:center">***</p>');
    expect(letterHtml("A < B & C")).toContain("A &lt; B &amp; C");
  });

  it("keeps underline and strikethrough in copied HTML, not plain text", () => {
    expect(letterHtml("<u>~~Quiet~~ **night**</u>")).toBe("<p><u><del>Quiet</del></u><u> </u><u><strong>night</strong></u></p>");
    expect(letterPlain("<u>~~Quiet~~ **night**</u>")).toBe("Quiet night");
    expect(letterHtml('<u onclick="alert(1)">text</u>')).toContain("&lt;u onclick=");
  });

  it("puts HTML and plain text on the clipboard, or plain text alone", async () => {
    const write = vi.fn(async () => {});
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("ClipboardItem", class { constructor(public items: Record<string, Blob>) {} });
    vi.stubGlobal("navigator", { clipboard: { write, writeText } });
    await copyLetter("*Hi*");
    expect(write).toHaveBeenCalledOnce();
    const item = (write.mock.calls[0] as unknown as [{ items: Record<string, Blob> }[]])[0][0];
    expect(await item.items["text/html"].text()).toBe("<p><em>Hi</em></p>");
    expect(await item.items["text/plain"].text()).toBe("Hi");
    expect(writeText).not.toHaveBeenCalled();

    vi.stubGlobal("ClipboardItem", undefined);
    await copyLetter("*Hi*");
    expect(writeText).toHaveBeenCalledWith("Hi");
  });
});

describe("letter drafts on this device", () => {
  it("writes, reads and clears a draft", () => {
    vi.stubGlobal("localStorage", memoryStorage());
    expect(draftsAvailable()).toBe(true);
    writeDraft("l1", { content: "Dear", base_version: 2, saved_at: 5 });
    expect(readDraft("l1")).toEqual({ content: "Dear", base_version: 2, saved_at: 5 });
    expect(readDraft("l2")).toBeNull();
    clearDraft("l1");
    expect(readDraft("l1")).toBeNull();
  });

  it("knows when the browser won't keep drafts", () => {
    vi.stubGlobal("localStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => {} });
    expect(draftsAvailable()).toBe(false);
    expect(readDraft("l1")).toBeNull();
    expect(() => writeDraft("l1", { content: "x", base_version: 0, saved_at: 0 })).toThrow();
  });
});

describe("exporting a letter to Word", () => {
  it("leaves out the title page and END when asked", () => {
    const xml = (titlePage?: boolean) => strFromU8(unzipSync(buildDocx({
      id: "x", title: "The Lamp", author: "A. Writer", words: 3, titlePage,
      chapters: [{ title: "Synopsis", blocks: [{ kind: "para", runs: [{ text: "It begins." }] }] }],
    }))["word/document.xml"]);
    const letter = xml(false);
    expect(letter).not.toContain('w:val="Title"');
    expect(letter).not.toContain(">END<");
    expect(letter).toContain('w:val="DocumentTitle"');
    expect(letter).toContain("Synopsis");
    expect(xml()).toContain('w:val="Title"');
    expect(xml()).toContain(">END<");
  });
});
