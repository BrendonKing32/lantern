// Reading files needs the zip library (fflate) for .docx and .zip, so the import
// dialog loads this on its own when a file is chosen.
import { parseDocx } from "./docx";
import { ImportFileError } from "./index";
import { parseMarkdown, parseMarkdownZip } from "./markdown";
import type { ParsedFile } from "./split";
import { parseText } from "./text";

/** Read a chosen file on the device into blocks or chapters. Nothing is uploaded. */
export function readImportFile(name: string, data: Uint8Array): ParsedFile {
  const lower = name.toLowerCase();
  const text = () => new TextDecoder("utf-8").decode(data);
  if (lower.endsWith(".md") || lower.endsWith(".markdown")) return parseMarkdown(text(), name);
  if (lower.endsWith(".txt")) return parseText(text(), name);
  if (lower.endsWith(".zip")) {
    try {
      return parseMarkdownZip(data, name);
    } catch (e) {
      if (e instanceof ImportFileError) throw e;
      throw new ImportFileError("This .zip couldn't be opened. Check that it's a .zip of Markdown files.");
    }
  }
  if (lower.endsWith(".docx")) {
    try {
      return parseDocx(data, name);
    } catch {
      throw new ImportFileError("This Word file couldn't be read. Open it in Word, save it again as .docx, then import that.");
    }
  }
  if (lower.endsWith(".doc")) {
    throw new ImportFileError("This looks like an older Word file (.doc). Open it in Word and save it as .docx, then import that.");
  }
  throw new ImportFileError("Lantern can import Word (.docx), Markdown (.md), a Markdown .zip or plain text (.txt).");
}
