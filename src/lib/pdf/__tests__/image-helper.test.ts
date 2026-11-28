import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchImageForPdf } from "../image-helper";

afterEach(() => vi.unstubAllGlobals());

describe("pictures for PDFs", () => {
  it("asks for a stored photo in a way Cloudflare accepts", async () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      // Workers throw for cache modes such as "force-cache".
      if (init?.cache) throw new TypeError(`Unsupported cache mode: ${init.cache}`);
      return new Response(jpeg);
    });
    vi.stubGlobal("fetch", fetchMock);
    await expect(fetchImageForPdf("https://photos.example/a.webp")).resolves.toMatch(/^data:image\/jpeg;base64,/);
  });
});
