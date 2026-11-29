import { createWorker, OEM } from "tesseract.js";
import type { OcrResponse } from "./pdfOcr";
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

self.onmessage = async ({ data }: MessageEvent<Blob>) => {
  try {
    const worker = await (recognizer ??= openRecognizer());
    const result = await worker.recognize(data);
    self.postMessage({ text: result.data.text } satisfies OcrResponse);
  } catch {
    failed();
  }
};
