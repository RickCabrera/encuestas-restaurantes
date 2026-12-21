import "server-only";

/** Foto del ticket: tamaño máximo ya decodificada (la tablet la manda comprimida, ~150 KB). */
export const MAX_RECEIPT_BYTES = 1_500_000;
/** Largo máximo del data URL en el JSON (base64 crece ~4/3). */
export const MAX_RECEIPT_DATA_URL = 2_100_000;

const MIME_BY_MAGIC: { mime: string; test: (b: Buffer) => boolean }[] = [
  { mime: "image/jpeg", test: (b) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/png", test: (b) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) },
  {
    mime: "image/webp",
    test: (b) =>
      b.length > 12 && b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP",
  },
];

/**
 * Decodifica la foto que manda la tablet (`data:image/jpeg;base64,...`). El tipo se decide por los
 * bytes, no por lo que diga el texto. null si no es una imagen válida o pesa demasiado.
 */
export function decodeReceiptPhoto(dataUrl: string | null | undefined): { data: Buffer; mime: string } | null {
  if (!dataUrl || dataUrl.length > MAX_RECEIPT_DATA_URL) return null;
  const m = /^data:image\/(?:jpeg|jpg|png|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(dataUrl);
  if (!m) return null;
  const data = Buffer.from(m[1], "base64");
  if (data.length < 100 || data.length > MAX_RECEIPT_BYTES) return null;
  const kind = MIME_BY_MAGIC.find((k) => k.test(data));
  return kind ? { data, mime: kind.mime } : null;
}
