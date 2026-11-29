import type { PDFPageProxy } from "pdfjs-dist";

const MAX_RENDER_PIXELS = 4_000_000;
const MAX_RENDER_EDGE = 4_096;
const DOCUMENT_OCR_TIMEOUT = 60_000;

export type OcrResponse = { text: string } | { failed: true };

/** A single recognizer per PDF. Neither rendered pages nor text leave the browser. */
export function createPdfOcr(signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(DOCUMENT_OCR_TIMEOUT);
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const worker = new Worker(new URL("./pdfOcr.worker.ts", import.meta.url), {
    type: "module",
  });

  async function recognizeImage(image: Blob) {
    active.throwIfAborted();

    let cleanup: (() => void) | undefined;

    try {
      return await new Promise<string>((resolve, reject) => {
        const onAbort = () => reject(active.reason);
        const onFailure = () => reject(new Error("Scan recognition failed"));
        const onMessage = ({ data }: MessageEvent<OcrResponse>) => {
          if (data && "text" in data && typeof data.text === "string") {
            resolve(data.text);
          } else {
            onFailure();
          }
        };

        cleanup = () => {
          active.removeEventListener("abort", onAbort);
          worker.removeEventListener("message", onMessage);
          worker.removeEventListener("error", onFailure);
          worker.removeEventListener("messageerror", onFailure);
        };

        active.addEventListener("abort", onAbort, { once: true });
        worker.addEventListener("message", onMessage);
        worker.addEventListener("error", onFailure);
        worker.addEventListener("messageerror", onFailure);
        worker.postMessage(image);
      });
    } finally {
      cleanup?.();
    }
  }

  return {
    async recognizePage(page: PDFPageProxy) {
      active.throwIfAborted();

      const { width, height } = page.getViewport({ scale: 1 });
      if (!Number.isFinite(width * height) || width <= 0 || height <= 0) {
        throw new Error("Invalid PDF page size");
      }

      const scale = Math.min(
        2.5,
        Math.sqrt(MAX_RENDER_PIXELS / (width * height)),
        MAX_RENDER_EDGE / Math.max(width, height),
      );
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));

      const rendering = page.render({ canvas, viewport });
      const cancelRender = () => rendering.cancel();

      try {
        active.addEventListener("abort", cancelRender, { once: true });
        await rendering.promise;
        active.throwIfAborted();

        const image = await new Promise<Blob | null>((resolve) => {
          canvas.toBlob(resolve, "image/png");
        });
        if (!image) throw new Error("PDF page could not be rendered as an image");
        return await recognizeImage(image);
      } finally {
        active.removeEventListener("abort", cancelRender);
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    close: () => worker.terminate(),
  };
}
