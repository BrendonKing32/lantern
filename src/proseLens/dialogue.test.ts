import { describe, expect, it } from "vitest";
import { look } from "../proseLensEditor";
import { DEFAULT_LENS_OPTIONS } from "../proseLensSettings";
import { dialogue } from "./dialogue";
import { LENSES } from "./index";

const find = (text: string, ignored: string[] = [], lens = dialogue) =>
  look(text, { lens, names: new Set(), ignored: new Set(ignored), options: DEFAULT_LENS_OPTIONS });
const marked = (text: string, mark: string, ignored?: string[]) =>
  find(text, ignored).filter((f) => f.mark === mark).map((f) => text.slice(f.from, f.to));
/** Every tag, in order: said and asked in brackets. */
const tags = (text: string, ignored?: string[]) =>
  find(text, ignored).filter((f) => f.mark !== "run").map((f) => (f.mark === "quiet" ? `(${text.slice(f.from, f.to)})` : text.slice(f.from, f.to)));
const runs = (text: string) => find(text).filter((f) => f.mark === "run").map((f) => f.note);
const lines = (n: number) => Array.from({ length: n }, (_, i) => `“Line ${i + 1}.”`).join("\n\n");

describe("dialogue tags", () => {
  it("are found after speech, among the first five words", () => {
    expect(tags("“No,” said Mara.")).toEqual(["(said)"]);
    expect(tags("“No!” old Tom Hale growled.")).toEqual(["growled"]);
    expect(tags("“No,” the tall grim old man growled.")).toEqual([]); // the sixth word
    expect(tags("“No,” the tall man growled, and muttered on.")).toEqual(["growled"]);
  });

  it("aren't found after a full stop, or past the end of a sentence", () => {
    expect(tags("“No.” She sighed.")).toEqual([]);
    expect(tags("*“No.”* She sighed.")).toEqual([]);
    expect(tags("“He told me ‘no.’” She sighed.")).toEqual([]);
    for (const end of [".", "!", "?", ";", ":"]) expect(tags(`“No?” She turned${end} He sighed.`)).toEqual([]);
  });

  it("are found after an ellipsis, which isn't a full stop", () => {
    expect(tags("“No...” she sighed. “No…” he breathed.")).toEqual(["sighed", "breathed"]);
  });

  it("are found before speech, among the last six words of the sentence", () => {
    expect(tags("Mara whispered, “No.”")).toEqual(["whispered"]);
    expect(tags("Mara whispered: “No.”")).toEqual(["whispered"]);
    expect(tags("Mara whispered. “No.”")).toEqual([]);
    expect(tags("Mara whispered. Then, “No.”")).toEqual([]);
    expect(tags("Mara whispered to the grim old man there, “No.”")).toEqual([]);
    expect(tags("Mara whispered to the old man, “No.”")).toEqual(["whispered"]);
    expect(tags("She muttered and then whispered, “No.”")).toEqual(["whispered"]);
  });

  it("are found past the full stop in a title or an initial", () => {
    for (const name of ["Mr. Hale", "Mrs. Hale", "old Dr. Hale", "J. Hale", "J.R. Hale", "[[Mr. Hale]]", "Mr. [[Tom Hale|Hale]]"]) {
      expect(tags(`“No,” ${name} said.`), name).toEqual(["(said)"]);
      expect(tags(`“No?” ${name} growled.`), name).toEqual(["growled"]);
      expect(tags(`Mara whispered to ${name}, “No.”`), name).toEqual(["whispered"]);
    }
    expect(tags("“No?” She saw Mr. Hale. He sighed.")).toEqual([]);
    expect(tags("“Who?” It was I. She sighed.")).toEqual([]);
    expect(tags("“No?” She took it from him. Mara sighed.")).toEqual([]);
  });

  it("are found once between two halves of a sentence", () => {
    expect(tags("“If you go,” she murmured, “I go.”")).toEqual(["murmured"]);
    expect(tags("“If you go,” said Mara, and whispered, “I go.”")).toEqual(["(said)"]);
    expect(tags("“Go.” She turned and whispered, “Now.”")).toEqual(["whispered"]);
    expect(tags("“Go,” she hissed. Tom replied, “Now?”")).toEqual(["hissed"]);
  });

  it("are found with every kind of quotation mark", () => {
    for (const [open, close] of ["“”", '""', "‘’", "''"]) {
      expect(tags(`${open}Don’t,${close} Mara hissed.\n\nTom replied, ${open}Why?${close}`), open).toEqual(["hissed", "replied"]);
    }
  });

  it("are found through markdown, where they were written", () => {
    expect(tags("“No,” *whispered* [[Mara|her sister]].")).toEqual(["whispered"]);
    expect(tags("*“No,”* [[Mara Vale]] **said**.")).toEqual(["(said)"]);
    expect(tags("[[Mara]] whispered, *“No.”*")).toEqual(["whispered"]);
  });

  it("are never found inside speech, or in what a reader doesn't see", () => {
    expect(tags("“He shouted at me,” she said.")).toEqual(["(said)"]);
    expect(tags("# “No,” she muttered\n\n<!-- “No,” she muttered -->\n\n```\n“No,” she muttered\n```")).toEqual([]);
  });

  it("are found when speech is broken off with a dash", () => {
    expect(tags("“I didn’t—” she began.")).toEqual(["began"]);
    expect(tags("“You”—she sighed—“are wrong.”")).toEqual(["sighed"]);
  });

  it("belong to their own paragraph", () => {
    expect(tags("“No,”\nshe muttered.")).toEqual([]);
  });

  it("say the verb as written, and tint said, says, asked and asks without stopping", () => {
    expect(find("“No,” Whispers Tom.")).toMatchObject([{ note: "“Whispers”", mark: "word", stop: true, word: "whispers" }]);
    const plain = find("“No,” he says. “No,” she said. “No?” he asks. “No?” she asked.");
    expect(plain).toHaveLength(4);
    for (const f of plain) {
      expect(f).toMatchObject({ mark: "quiet", stop: false });
      expect(f.word).toBeUndefined();
    }
  });

  it("can be ignored, one form at a time, and said can't", () => {
    const text = "“No,” she whispered. “No,” he whispers. “No,” she said.";
    expect(tags(text, ["whispered", "said"])).toEqual(["whispers", "(said)"]);
  });
});

describe("runs of speech", () => {
  it("are six lines or more, marked from first to last", () => {
    expect(runs(lines(5))).toEqual([]);
    expect(runs(lines(6))).toEqual(["6 lines of speech with no speaker named"]);
    expect(marked(`She sat.\n\n${lines(8)}\n\nHe left.`, "run")).toEqual([lines(8)]);
    expect(runs(lines(6).replace(/\n\n/g, "\n"))).toHaveLength(1);
    expect(find(lines(6))[0]).toMatchObject({ stop: true });
    expect(find(lines(6))[0].word).toBeUndefined();
  });

  it("end at any words outside the speech", () => {
    for (const line of ["He left.", "“No,” she said.", "“No.” She turned."]) {
      expect(runs(`${lines(5)}\n\n${line}\n\n${lines(5)}`), line).toEqual([]);
      expect(runs(`${lines(6)}\n\n${line}\n\n${lines(7)}`), line).toHaveLength(2);
    }
  });

  it("end at a scene break or heading, but not at a comment", () => {
    for (const line of ["***", "---", "#", "## Later"]) expect(runs(`${lines(3)}\n\n${line}\n\n${lines(3)}`), line).toEqual([]);
    expect(runs(`${lines(3)}\n\n<!-- “who?” -->\n\n${lines(3)}`)).toHaveLength(1);
  });

  it("end at speech left open, which isn't counted", () => {
    expect(runs(`${lines(3)}\n\n“It was long ago.\n\n${lines(3)}`)).toEqual([]);
    expect(runs(`${lines(5)}\n\n“It was long ago.`)).toEqual([]);
    expect(runs(`${lines(5)}\n\n"It was long ago.`)).toEqual([]);
    expect(runs(`“It was long ago.\n\n${lines(6)}`)).toEqual(["6 lines of speech with no speaker named"]);
  });

  it("are found in single quotation marks and emphasis", () => {
    expect(runs(Array(6).fill("‘Don’t.’").join("\n\n"))).toHaveLength(1);
    expect(runs(Array(6).fill("*“No.”*").join("\n\n"))).toHaveLength(1);
  });
});

it("tallies what it found, leaving out what it didn't", () => {
  const tally = (text: string) => {
    const findings = find(text);
    return dialogue.tally?.(findings.filter((f) => f.stop).length, findings);
  };
  const other = "“No,” she hissed.\n\n";
  const said = "“No,” she said.\n\n";
  expect(tally(other.repeat(3) + lines(6) + "\n\n" + said.repeat(2))).toBe("3 other tags, 1 run, 2 said or asked");
  expect(tally(other)).toBe("1 other tag");
  expect(tally(`${lines(6)}\n\n${said}${lines(6)}`)).toBe("2 runs, 1 said or asked");
});

it("gives its findings in order, and reads a 20,000-word chapter as fast as the slowest other lens", () => {
  const scene = `“If you go,” she murmured, “I go with you.” He looked out at the river and the cold grey road beyond it.\n\n“No,” said Tom.\n\n${lines(6)}\n\n`;
  const text = scene.repeat(Math.ceil(20_000 / 37));
  const findings = find(text);
  expect(findings.every((f, i) => i === 0 || findings[i - 1].from <= f.from)).toBe(true);
  // The best of several, so a pause on a busy runner doesn't decide it.
  const time = (lens: typeof dialogue) =>
    Math.min(...Array.from({ length: 5 }, () => {
      const start = performance.now();
      find(text, [], lens);
      return performance.now() - start;
    }));
  const times = Object.fromEntries(LENSES.map((lens) => [lens.id, time(lens)]));
  const { dialogue: own, ...others } = times;
  expect(own, JSON.stringify(times)).toBeLessThanOrEqual(Math.max(...Object.values(others)));
}, 30_000);
