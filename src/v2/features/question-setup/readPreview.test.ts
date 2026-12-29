import { createHash } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { readPreview } from "./readPreview";

afterEach(() => vi.unstubAllGlobals());

it("previews exact uploaded bytes locally, with no second upload", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const bytes = "%PDF-1.7\nWorksheet";
  const result = await readPreview(
    { file: new File([bytes], "test.pdf") },
    new AbortController().signal,
  );
  expect(fetch).not.toHaveBeenCalled();
  expect(new TextDecoder().decode(result?.bytes)).toBe(bytes);
  expect(result?.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
});

it("uses only the public sample for early preview and tolerates a missing asset", async () => {
  const signal = new AbortController().signal;
  const input = { sampleId: "biology-short-answer" };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response("sample", {
        headers: { "Content-Type": "application/pdf" },
      }),
    )
    .mockResolvedValueOnce(
      new Response("index", { headers: { "Content-Type": "text/html" } }),
    );
  vi.stubGlobal("fetch", fetch);
  expect(
    new TextDecoder().decode((await readPreview(input, signal))?.bytes),
  ).toBe("sample");
  expect(fetch).toHaveBeenCalledWith(
    "/fixtures/claros-biology-short-answer.pdf",
    { signal },
  );
  expect(await readPreview(input, signal)).toBeUndefined();
});
