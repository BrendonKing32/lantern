import { describe, expect, it } from "vitest";
import { body, formData } from "./http";

describe("bounded request bodies", () => {
  it("parses JSON within the byte limit", async () => {
    const request = new Request("https://lantern.test/api", {
      method: "POST",
      body: JSON.stringify({ title: "A story" }),
    });

    await expect(body(request, 32)).resolves.toEqual({ title: "A story" });
  });

  it("rejects a streamed JSON body that exceeds the byte limit", async () => {
    const request = new Request("https://lantern.test/api", {
      method: "POST",
      body: JSON.stringify({ title: "A story" }),
    });

    await expect(body(request, 4)).rejects.toMatchObject({ status: 413 });
  });

  it("rejects oversized multipart bodies before parsing their fields", async () => {
    const input = new FormData();
    input.set("caption", "A caption");
    const request = new Request("https://lantern.test/api", { method: "POST", body: input });

    await expect(formData(request, 4)).rejects.toMatchObject({ status: 413 });
  });

  it("keeps malformed JSON as a client error", async () => {
    const request = new Request("https://lantern.test/api", {
      method: "POST",
      body: "{",
    });

    await expect(body(request, 8)).rejects.toMatchObject({ status: 400 });
  });
});
