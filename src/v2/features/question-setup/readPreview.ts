export type WorksheetPreview = { bytes: ArrayBuffer; sha256: string };

// Keep a snapshot of the exact bytes rendered. The API remains authoritative
// for the source digest, page bounds and all question geometry.
export async function readPreview(
  input: { file?: File; sampleId?: string },
  signal: AbortSignal,
) {
  try {
    let source: Blob | undefined = input.file;
    if (!source && input.sampleId === "biology-short-answer") {
      const response = await fetch(
        "/fixtures/claros-biology-short-answer.pdf",
        { signal },
      );
      if (
        !response.ok ||
        !response.headers.get("content-type")?.startsWith("application/pdf")
      )
        return;
      source = await response.blob();
    }
    if (!source || signal.aborted) return;
    const bytes = await source.arrayBuffer();
    const hash = await crypto.subtle.digest("SHA-256", bytes);
    const sha256 = Array.from(new Uint8Array(hash), (byte) =>
      byte.toString(16).padStart(2, "0"),
    ).join("");
    return { bytes, sha256 };
  } catch {
    // An unavailable local preview must never block the authenticated viewer.
    return;
  }
}
