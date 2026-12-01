import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { letterClipboard, letterDocx, letterFilename } from "./letter";

describe("letter export", () => {
  it("copies markdown as plain text and safe rich text while keeping scene breaks", () => {
    expect(letterClipboard("A **bold** and *soft* line.\n\n---\n\n<script>no</script>")).toEqual({
      plainText: "A bold and soft line.\n\n#\n\n<script>no</script>",
      html: "<p>A <strong>bold</strong> and <em>soft</em> line.</p>\n<p>#</p>\n<p>&lt;script&gt;no&lt;/script&gt;</p>",
    });
  });

  it("builds a titled Word file without a title page", () => {
    const files = unzipSync(letterDocx("Query letter", "Dear **agent**,"));
    const document = strFromU8(files["word/document.xml"]);
    expect(document).toContain("LetterTitle");
    expect(document).toContain("Query letter");
    expect(document).not.toContain("<w:titlePg/>");
    expect(document).not.toContain(">END<");
  });

  it("uses the novel and letter names in a safe download filename", () => {
    expect(letterFilename("My Novel", "One-page synopsis")).toBe("My Novel – One-page synopsis.docx");
    expect(letterFilename("A/Novel", "Bio: writer")).toBe("A-Novel – Bio- writer.docx");
  });
});
