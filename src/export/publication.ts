import { MATTER_PAGES, type MatterPage, type Publication } from "../../shared/types";
import { parseChapter, type Chapter } from "./model";

export interface Matter extends Chapter {
  kind: MatterPage;
}

export function publicationPages(publication: Publication): { front: Matter[]; back: Matter[] } {
  const pages = MATTER_PAGES
    .filter(({ id }) => id !== "title_page" && publication[id].trim())
    .map(({ id, label }) => ({ ...parseChapter(label, publication[id]), kind: id }));
  return {
    front: pages.filter(({ kind }) => kind === "copyright" || kind === "dedication" || kind === "epigraph"),
    back: pages.filter(({ kind }) => kind === "acknowledgements" || kind === "about_author"),
  };
}
