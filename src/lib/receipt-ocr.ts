/**
 * Revisión automática del ticket (modo "confiar en el mesero"). La tablet lee el texto de la foto
 * con OCR y aquí se decide si el monto que escribió el mesero aparece en el ticket. Es código puro:
 * lo usan la tablet (al tomar la foto) y las pruebas.
 */

export type OcrStatus = "MATCH" | "MISMATCH" | "UNREADABLE" | "SKIPPED";

export type OcrCheck = {
  status: OcrStatus;
  /** Montos que se leyeron en el ticket (centavos), sin repetir, del más grande al más chico. */
  amounts: number[];
  /** El monto que parece ser el total del ticket (el del renglón "TOTAL", o el mayor). */
  totalGuess: number | null;
  /** El monto capturado apareció en el renglón del total (coincidencia fuerte). */
  onTotalLine: boolean;
};

/** Confusiones típicas del OCR en tickets térmicos, solo dentro de "palabras" que parecen números. */
const DIGIT_LOOKALIKE: Record<string, string> = {
  O: "0",
  o: "0",
  D: "0",
  Q: "0",
  S: "5",
  s: "5",
  l: "1",
  I: "1",
  i: "1",
  "|": "1",
  B: "8",
  Z: "2",
  z: "2",
  G: "6",
  g: "9",
};

const TOTAL_WORDS = /\b(total|t0tal|tota1|importe|a\s*pagar|neto|gran\s*total|su\s*pago|pagar)\b/i;
const NOT_TOTAL_WORDS =
  /\b(sub\s*-?\s*total|subtota[l1]|iva|impuesto|propina|cambio|efectivo|recibido|descuento|tarjeta|desc)\b/i;

/** Arregla letras que el OCR confunde con dígitos, solo en tramos que ya tienen algún dígito. */
function fixDigits(token: string) {
  if (!/\d/.test(token)) return token;
  return token.replace(/[OoDQSslIi|BZzGg]/g, (c) => DIGIT_LOOKALIKE[c] ?? c);
}

/**
 * Montos con centavos en un renglón: "$1,234.50", "1 234.50", "350.00", "350,00".
 * Se exigen los dos decimales: un "350" suelto suele ser cantidad, folio o mesa, no dinero.
 */
export function amountsInLine(line: string): number[] {
  const fixed = line
    .split(/(\s+)/)
    .map((t) => fixDigits(t))
    .join("");
  const out: number[] = [];
  const re = /(\d{1,3}(?:[,\s]\d{3})+|\d+)\s?[.,]\s?(\d{2})(?!\d)/g;
  for (const m of fixed.matchAll(re)) {
    const pesos = Number(m[1].replace(/[,\s]/g, ""));
    if (!Number.isFinite(pesos)) continue;
    const cents = pesos * 100 + Number(m[2]);
    if (cents > 0 && cents <= 50_000_000) out.push(cents);
  }
  return out;
}

/** Revisa si `amountCents` aparece en el texto del ticket. */
export function checkReceiptText(text: string, amountCents: number): OcrCheck {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const all = new Set<number>();
  const totals: number[] = [];
  let onTotalLine = false;
  lines.forEach((line, i) => {
    const found = amountsInLine(line);
    found.forEach((a) => all.add(a));
    const isTotal = TOTAL_WORDS.test(line) && !NOT_TOTAL_WORDS.test(line);
    if (!isTotal) return;
    // A veces el monto del total queda en el renglón de abajo.
    const here = found.length ? found : amountsInLine(lines[i + 1] ?? "");
    totals.push(...here);
    if (here.includes(amountCents)) onTotalLine = true;
  });
  const amounts = [...all].sort((a, b) => b - a);
  if (amounts.length === 0) return { status: "UNREADABLE", amounts, totalGuess: null, onTotalLine: false };
  // El monto del renglón TOTAL que más se repite (dos lecturas del mismo ticket deberían coincidir);
  // si empatan, el de la primera lectura. Sin renglón TOTAL: el monto mayor del ticket.
  const freq = new Map<number, number>();
  for (const t of totals) freq.set(t, (freq.get(t) ?? 0) + 1);
  const totalGuess = totals.length
    ? totals.reduce((best, t) => ((freq.get(t) ?? 0) > (freq.get(best) ?? 0) ? t : best), totals[0])
    : amounts[0];
  const status: OcrStatus = all.has(amountCents) ? "MATCH" : "MISMATCH";
  return { status, amounts: amounts.slice(0, 20), totalGuess, onTotalLine };
}

/**
 * Nitidez de una imagen en escala de grises: varianza del laplaciano (más alto = más nítida).
 * Una foto movida o desenfocada de un ticket da valores bajos.
 */
export function sharpness(gray: Uint8ClampedArray | Uint8Array, width: number, height: number): number {
  let sum = 0;
  let sumSq = 0;
  let n = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const v = gray[i - width] + gray[i + width] + gray[i - 1] + gray[i + 1] - 4 * gray[i];
      sum += v;
      sumSq += v * v;
      n++;
    }
  }
  if (n === 0) return 0;
  const mean = sum / n;
  return sumSq / n - mean * mean;
}

/** Por debajo de esto la foto se considera borrosa (medido en la imagen reducida a ~800 px). */
export const MIN_SHARPNESS = 60;
