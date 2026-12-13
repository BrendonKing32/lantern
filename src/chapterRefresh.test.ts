import { describe, expect, it, vi } from "vitest";
import type { ChapterVersion, ChapterWithContent } from "../shared/types";
import { ApiError } from "./api";
import { refreshChapter, type RefreshHost } from "./chapterRefresh";

const server = (version: number): ChapterWithContent => ({
  id: "c", project_id: "p", title: "Chapter", synopsis: "", revision_status: "drafting", position: 0,
  word_count: 3, version, updated_at: "now", act_id: null, content: `Text at ${version}.`,
});

function setup(remote: number, held = 3) {
  let quiet = true;
  const host = {
    quiet: () => quiet,
    version: () => held,
    apply: vi.fn<RefreshHost["apply"]>(),
    signedOut: vi.fn(),
  };
  const client = {
    chapterVersion: vi.fn(async (id: string): Promise<ChapterVersion> => ({ id, version: remote, word_count: 3, updated_at: "now" })),
    getChapter: vi.fn(async (_id: string) => server(remote)),
  };
  return { host, client, setQuiet: (q: boolean) => { quiet = q; } };
}

describe("checking an open chapter for changes saved elsewhere", () => {
  it("makes no full text request when the version is unchanged", async () => {
    const { host, client } = setup(3);
    expect(await refreshChapter("c", host, client)).toBe("unchanged");
    expect(client.chapterVersion).toHaveBeenCalledWith("c");
    expect(client.getChapter).not.toHaveBeenCalled();
    expect(host.apply).not.toHaveBeenCalled();
  });

  it("makes exactly one full text request for a newer version, and applies it", async () => {
    const { host, client } = setup(4);
    expect(await refreshChapter("c", host, client)).toBe("applied");
    expect(client.getChapter).toHaveBeenCalledTimes(1);
    expect(host.apply).toHaveBeenCalledWith(server(4));
  });

  it("makes no full text request and applies nothing while the editor is busy", async () => {
    const { host, client, setQuiet } = setup(4);
    setQuiet(false);
    expect(await refreshChapter("c", host, client)).toBe("busy");
    expect(client.getChapter).not.toHaveBeenCalled();
    expect(host.apply).not.toHaveBeenCalled();
  });

  it("applies nothing if the writer starts typing while the text downloads", async () => {
    const { host, client, setQuiet } = setup(4);
    client.getChapter.mockImplementation(async () => {
      setQuiet(false);
      return server(4);
    });
    expect(await refreshChapter("c", host, client)).toBe("busy");
    expect(host.apply).not.toHaveBeenCalled();
  });

  it("applies nothing if the downloaded text is no newer than the editor's", async () => {
    const { host, client } = setup(4);
    client.getChapter.mockResolvedValue(server(3));
    expect(await refreshChapter("c", host, client)).toBe("unchanged");
    expect(host.apply).not.toHaveBeenCalled();
  });

  it("changes nothing on a server error or a deleted chapter, and the next check tries again", async () => {
    const { host, client } = setup(4);
    client.chapterVersion.mockRejectedValueOnce(new ApiError(500, "Server error", null));
    expect(await refreshChapter("c", host, client)).toBe("failed");
    client.chapterVersion.mockRejectedValueOnce(new ApiError(404, "Chapter not found", null));
    expect(await refreshChapter("c", host, client)).toBe("failed");
    client.getChapter.mockRejectedValueOnce(new ApiError(500, "Server error", null));
    expect(await refreshChapter("c", host, client)).toBe("failed");
    client.chapterVersion.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await refreshChapter("c", host, client)).toBe("failed");
    expect(host.apply).not.toHaveBeenCalled();
    expect(host.signedOut).not.toHaveBeenCalled();
    // The next tick works normally.
    expect(await refreshChapter("c", host, client)).toBe("applied");
  });

  it("shows Signed out when either request finds the sign-in has lapsed", async () => {
    const { host, client } = setup(4);
    client.chapterVersion.mockRejectedValueOnce(new ApiError(401, "Not signed in", null));
    expect(await refreshChapter("c", host, client)).toBe("signedout");
    client.getChapter.mockRejectedValueOnce(new ApiError(401, "Not signed in", null));
    expect(await refreshChapter("c", host, client)).toBe("signedout");
    expect(host.signedOut).toHaveBeenCalledTimes(2);
    expect(host.apply).not.toHaveBeenCalled();
  });
});
