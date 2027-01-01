import { expect, it } from "vitest";
import { derivedId } from "./derivedIds";

it("makes the ids imports have always used, so one retried across a deploy finds its novel", async () => {
  const request = "00000000-0000-4000-8000-000000000001";
  expect(await derivedId(request, "project")).toBe("61254e77-9ba9-4958-8d8f-b4ec2c6987ed");
  expect(await derivedId(request, "chapter:0")).toBe("2e6d7714-9a80-40c2-adaf-c0a9dacee927");
  expect(await derivedId(request, "act:1")).toBe("e8a20e05-585d-42d9-bba9-7a3e869135bf");
  expect(await derivedId(request, "note:0")).toBe("ddf43e2f-091b-485c-8022-d7a87f639d9d");
});
