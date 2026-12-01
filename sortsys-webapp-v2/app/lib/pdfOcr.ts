import type { PDFPageProxy } from "pdfjs-dist";

const MAX_RENDER_PIXELS = 4_000_000;
const MAX_RENDER_EDGE = 4_096;
const DOCUMENT_OCR_TIMEOUT = 60_000;

export type OcrRequest = { image: Blob; correctOrientation: boolean };
export type OcrResponse = { text: string } | { failed: true };

function renderScale(width: number, height: number, maxScale: number) {
  return Math.min(
    maxScale,
    Math.sqrt(MAX_RENDER_PIXELS / (width * height)),
    MAX_RENDER_EDGE / Math.max(width, height),
  );
}

/** A single local recognizer per document, including all pages of a PDF. */
export function createDocumentOcr(signal?: AbortSignal) {
  const deadline = AbortSignal.timeout(DOCUMENT_OCR_TIMEOUT);
  const active = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const worker = new Worker(new URL("./pdfOcr.worker.ts", import.meta.url), {
    type: "module",
  });

  async function recognizeCanvas(canvas: HTMLCanvasElement, correctOrientation: boolean) {
    const image = await new Promise<Blob | null>((resolve) => {
      canvas.toBlob(resolve, "image/png");
    });
    active.throwIfAborted();
    if (!image) throw new Error("Document could not be rendered as an image");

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
        worker.postMessage({ image, correctOrientation } satisfies OcrRequest);
      });
    } finally {
      cleanup?.();
    }
  }

  return {
    async recognizeBitmap(bitmap: ImageBitmap) {
      active.throwIfAborted();

      const { width, height } = bitmap;
      const scale = renderScale(width, height, 1);
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.floor(width * scale));
      canvas.height = Math.max(1, Math.floor(height * scale));

      try {
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) throw new Error("Image could not be rendered");

        context.fillStyle = "white";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        return await recognizeCanvas(canvas, true);
      } finally {
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    async recognizePage(page: PDFPageProxy) {
      active.throwIfAborted();

      const { width, height } = page.getViewport({ scale: 1 });
      if (!Number.isFinite(width * height) || width <= 0 || height <= 0) {
        throw new Error("Invalid PDF page size");
      }

      const scale = renderScale(width, height, 2.5);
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
        return await recognizeCanvas(canvas, false);
      } finally {
        active.removeEventListener("abort", cancelRender);
        canvas.width = 0;
        canvas.height = 0;
      }
    },
    close: () => worker.terminate(),
  };
}
