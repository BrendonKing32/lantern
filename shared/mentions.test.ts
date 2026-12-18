import { describe, expect, it } from "vitest";
import { countMentions, mentionSummary } from "./mentions";
import { findLinks, linkKey, stripLinks } from "./wikilinks";

// The counting a novel entry's Mentioned in did inline in BibleView before it moved here, kept
// as it was so the shared version can be checked against it.
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
function before(text: string, names: string[]) {
  const wanted = new Set(names.map(linkKey));
  const plainRe = new RegExp(`(?<![\\p{L}\\p{N}])(?:${[...names].sort((a, b) => b.length - a.length).map(escapeRe).join("|")})(?![\\p{L}\\p{N}])`, "giu");
  const links = findLinks(text).filter((l) => wanted.has(linkKey(l.name))).length;
  const prose = stripLinks(text.replace(/\[\[[^[\]\n]*\]\]/g, " "));
  const plain = prose.match(plainRe)?.length ?? 0;
  return { links, plain };
}

describe("countMentions", () => {
  it("counts links by name and by other name, ignoring case and spacing", () => {
    expect(countMentions("[[Mara]] and [[ mara ]] and [[MARA]] and [[the Widow]]", ["Mara", "The Widow"])).toEqual({ links: 4, plain: 0 });
  });

  it("counts [[Name|shown]] as a link, not as an unlinked mention", () => {
    expect(countMentions("[[Mara|her]] smiled. [[Lamp|Mara's lamp]] glowed.", ["Mara"])).toEqual({ links: 1, plain: 0 });
  });

  it("counts whole-word unlinked mentions, ignoring case", () => {
    expect(countMentions("Mara left. MARA came back; mara's coat stayed.", ["Mara"])).toEqual({ links: 0, plain: 3 });
  });

  it("doesn't count a name inside a longer word or inside a link", () => {
    expect(countMentions("Marathon, Amara, Mara2 and [[Marable]].", ["Mara"])).toEqual({ links: 0, plain: 0 });
  });

  it("tries longer names first, so one mention is counted once", () => {
    expect(countMentions("Mara Vell arrived. Mara sat.", ["Mara", "Mara Vell"])).toEqual({ links: 0, plain: 2 });
  });

  it("counts nothing for no names", () => {
    expect(countMentions("Anything at all.", [])).toEqual({ links: 0, plain: 0 });
  });

  it("gives the same counts as the novel's Mentioned in did before", () => {
    const cases: [string, string[]][] = [
      ["[[Ash]] came in. Then [[ashen|the grey one]] sat. Ash, ASH, ash-blond, Ashtray.", ["Ash", "Ashen"]],
      ["[[Lamp (old)]] and the lamp (old) and lamp.", ["Lamp (old)", "lamp"]],
      ["Dr. Vell met dr. vell and [[Dr. Vell|him]].\n[[unclosed and Vell", ["Dr. Vell", "Vell"]],
      ["Éire and éire, Éireann.", ["Éire"]],
    ];
    for (const [text, names] of cases) expect(countMentions(text, names)).toEqual(before(text, names));
  });
});

describe("mentionSummary", () => {
  it("says links and unlinked mentions as the list shows them", () => {
    expect(mentionSummary({ links: 2, plain: 1 })).toBe("2 links, 1 unlinked");
    expect(mentionSummary({ links: 1, plain: 0 })).toBe("1 link");
    expect(mentionSummary({ links: 0, plain: 3 })).toBe("3 unlinked");
  });
});
