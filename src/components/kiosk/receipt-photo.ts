"use client";

import { checkReceiptText, MIN_SHARPNESS, type OcrCheck, sharpness } from "@/lib/receipt-ocr";

/** Lado mayor de la foto que se guarda (legible y ~150-300 KB en JPEG). */
const MAX_SIDE = 1600;
/** Límite del data URL que acepta el servidor (ver MAX_RECEIPT_DATA_URL). */
const MAX_DATA_URL = 1_900_000;
const OCR_TIMEOUT_MS = 30_000;

export type PreparedReceipt = {
  /** JPEG en data URL, listo para mandarse. */
  dataUrl: string;
  /** Imagen a tamaño de trabajo, para el OCR. */
  canvas: HTMLCanvasElement;
  /** Nitidez (varianza del laplaciano); menos de MIN_SHARPNESS = borrosa. */
  sharpness: number;
  blurry: boolean;
};

async function loadBitmap(file: Blob): Promise<CanvasImageSource & { width: number; height: number }> {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch {
      /* navegadores viejos: abajo */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

/** Reduce la foto, la convierte a JPEG y mide qué tan nítida está. */
export async function prepareReceipt(file: Blob): Promise<PreparedReceipt> {
  const bmp = await loadBitmap(file);
  const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(bmp, 0, 0, w, h);

  let dataUrl = canvas.toDataURL("image/jpeg", 0.78);
  for (const q of [0.65, 0.5, 0.4]) {
    if (dataUrl.length <= MAX_DATA_URL) break;
    dataUrl = canvas.toDataURL("image/jpeg", q);
  }

  // Nitidez medida a ~800 px (independiente de la resolución de la cámara).
  const s2 = Math.min(1, 800 / Math.max(w, h));
  const sw = Math.max(3, Math.round(w * s2));
  const sh = Math.max(3, Math.round(h * s2));
  const small = document.createElement("canvas");
  small.width = sw;
  small.height = sh;
  const sctx = small.getContext("2d", { willReadFrequently: true })!;
  sctx.drawImage(canvas, 0, 0, sw, sh);
  const px = sctx.getImageData(0, 0, sw, sh).data;
  const gray = new Uint8ClampedArray(sw * sh);
  for (let i = 0, j = 0; i < px.length; i += 4, j++) gray[j] = (px[i] * 299 + px[i + 1] * 587 + px[i + 2] * 114) / 1000;
  const sharp = sharpness(gray, sw, sh);
  return { dataUrl, canvas, sharpness: sharp, blurry: sharp < MIN_SHARPNESS };
}

type TessWorker = {
  recognize: (img: HTMLCanvasElement) => Promise<{ data: { text: string } }>;
  setParameters: (p: Record<string, string>) => Promise<unknown>;
};

let workerPromise: Promise<TessWorker> | null = null;

/** Prepara el OCR con anticipación (descarga ~7 MB la primera vez; luego queda en caché). */
export function warmUpOcr(): Promise<TessWorker> {
  if (!workerPromise) {
    workerPromise = import("tesseract.js")
      .then(({ createWorker }) =>
        createWorker("eng", 1, {
          workerPath: "/ocr/worker.min.js",
          corePath: "/ocr/core",
          langPath: "/ocr/lang",
          gzip: true,
          // La política de seguridad (CSP) no permite workers desde blob:, así que se carga el archivo.
          workerBlobURL: false,
        }),
      )
      .then((w) => w as unknown as TessWorker)
      .catch((e) => {
        workerPromise = null;
        throw e;
      });
  }
  return workerPromise;
}

function withTimeout<T>(p: Promise<T>, ms: number) {
  return Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error("timeout")), ms))]);
}

/** Versión en blanco y negro y más grande del ticket: ayuda con la tinta tenue de las impresoras térmicas. */
function highContrast(src: HTMLCanvasElement) {
  const c = document.createElement("canvas");
  c.width = src.width;
  c.height = src.height;
  const ctx = c.getContext("2d", { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  const d = img.data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 4) sum += (d[i] + d[i + 1] + d[i + 2]) / 3;
  const mean = sum / (d.length / 4);
  const cut = mean * 0.82;
  for (let i = 0; i < d.length; i += 4) {
    const v = (d[i] + d[i + 1] + d[i + 2]) / 3 < cut ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

/** Texto leído de una foto: la primera lectura y, si hizo falta, la de alto contraste. */
export type ReceiptReading = { text: string; passes: 1 | 2; failed: boolean };

/** Primera lectura del ticket (modo automático de página). Nunca lanza. */
export async function readReceipt(prepared: PreparedReceipt): Promise<ReceiptReading> {
  try {
    const worker = await withTimeout(warmUpOcr(), OCR_TIMEOUT_MS);
    await worker.setParameters({ tessedit_pageseg_mode: "3" });
    const r = await withTimeout(worker.recognize(prepared.canvas), OCR_TIMEOUT_MS);
    return { text: r.data.text, passes: 1, failed: false };
  } catch {
    return { text: "", passes: 1, failed: true };
  }
}

/** Segunda lectura (alto contraste, "bloque de texto"), sumada a la primera. Nunca lanza. */
export async function readReceiptHarder(prepared: PreparedReceipt, prev: ReceiptReading): Promise<ReceiptReading> {
  try {
    const worker = await withTimeout(warmUpOcr(), OCR_TIMEOUT_MS);
    await worker.setParameters({ tessedit_pageseg_mode: "6" });
    const r = await withTimeout(worker.recognize(highContrast(prepared.canvas)), OCR_TIMEOUT_MS);
    return { text: `${prev.text}\n${r.data.text}`, passes: 2, failed: false };
  } catch {
    return { ...prev, passes: 2, failed: prev.failed || !prev.text };
  }
}

/** Revisa el monto contra lo leído; si el OCR no pudo correr, SKIPPED. */
export function checkReading(reading: ReceiptReading, amountCents: number): OcrCheck {
  if (reading.failed && !reading.text) return { status: "SKIPPED", amounts: [], totalGuess: null, onTotalLine: false };
  return checkReceiptText(reading.text, amountCents);
}
