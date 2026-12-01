import { createWorker, OEM } from "tesseract.js";
import type { OcrRequest, OcrResponse } from "./pdfOcr";
import {
  OCR_ASSET_DIRECTORY,
  OCR_CORE_FILE,
  OCR_LANGUAGES,
  OCR_WORKER_FILE,
} from "./pdfOcrAssets";

const failed = () => self.postMessage({ failed: true } satisfies OcrResponse);

function openRecognizer() {
  const langPath = new URL(
    import.meta.env.BASE_URL + OCR_ASSET_DIRECTORY,
    self.location.origin,
  ).href;

  return createWorker([...OCR_LANGUAGES], OEM.LSTM_ONLY, {
    corePath: new URL(OCR_CORE_FILE, langPath).href,
    workerPath: new URL(OCR_WORKER_FILE, langPath).href,
    langPath,
    workerBlobURL: false,
    cacheMethod: "none",
    errorHandler: failed,
  });
}

let recognizer: ReturnType<typeof openRecognizer> | undefined;

function orientationScore({ text, confidence }: { text: string; confidence: number }) {
  // A few confidently recognized letters can come from sideways text.
  const letters = text.match(/[\p{L}\p{N}]/gu)?.length ?? 0;
  return confidence * Math.sqrt(letters);
}

async function recognizePhoto(
  worker: Awaited<ReturnType<typeof openRecognizer>>,
  image: Blob,
) {
  let { data: best } = await worker.recognize(image);
  let bestScore = orientationScore(best);

  const bitmap = await createImageBitmap(image);
  const canvas = new OffscreenCanvas(bitmap.height, bitmap.width);

  try {
    // Rotate into the full bounds; rotating inside the source rectangle clips tall photos.
    for (const turn of [1, -1, 2]) {
      canvas.width = turn === 2 ? bitmap.width : bitmap.height;
      canvas.height = turn === 2 ? bitmap.height : bitmap.width;

      const context = canvas.getContext("2d", { alpha: false });
      if (!context) break;

      context.translate(canvas.width / 2, canvas.height / 2);
      context.rotate(turn * Math.PI / 2);
      context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);

      const rotated = await canvas.convertToBlob();
      const { data: candidate } = await worker.recognize(rotated);
      const score = orientationScore(candidate);

      if (score > bestScore) {
        best = candidate;
        bestScore = score;
      }
    }
  } finally {
    bitmap.close();
    canvas.width = 0;
    canvas.height = 0;
  }

  return best.text;
}

self.onmessage = async ({ data }: MessageEvent<OcrRequest>) => {
  try {
    const worker = await (recognizer ??= openRecognizer());
    const { image, correctOrientation } = data;
    const text = correctOrientation
      ? await recognizePhoto(worker, image)
      : (await worker.recognize(image)).data.text;

    self.postMessage({ text } satisfies OcrResponse);
  } catch {
    failed();
  }
};
