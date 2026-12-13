import { describe, expect, it } from "vitest";
import { DEFAULT_PUBLICATION } from "../../shared/types";
import { publication } from "../schemas";
import { publicationPages } from "./publication";

describe("publication pages", () => {
  it("orders non-empty matter independently from chapters without mutating its text", () => {
    const value = {
      ...DEFAULT_PUBLICATION, title_page: "Custom title", copyright: "My rights",
      dedication: " \r\n", epigraph: "*A thought*", acknowledgements: "Thank you.",
      about_author: "About me.",
    };
    const original = structuredClone(value);
    const pages = publicationPages(value);
    expect(pages.front.map((page) => page.kind)).toEqual(["copyright", "epigraph"]);
    expect(pages.back.map((page) => page.kind)).toEqual(["acknowledgements", "about_author"]);
    expect(pages.front[1].blocks).toEqual([{ kind: "para", runs: [{ text: "A thought", italic: true }], style: undefined }]);
    expect(value).toEqual(original);
  });

  it("validates publication responses rather than accepting an unsupported trim or missing matter", () => {
    expect(publication(DEFAULT_PUBLICATION, "")).toEqual(DEFAULT_PUBLICATION);
    expect(() => publication({ ...DEFAULT_PUBLICATION, trim: "poster" }, "")).toThrow();
    expect(() => publication({ ...DEFAULT_PUBLICATION, epigraph: null }, "")).toThrow();
  });
});
