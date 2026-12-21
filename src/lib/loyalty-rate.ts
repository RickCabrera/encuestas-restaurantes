/**
 * Puntos por consumo: reglas que comparten el servidor, la tablet y el panel (sin dependencias de
 * servidor, para poder usarlas en el navegador).
 */

export type EarnMode = "FIXED" | "WAITER" | "POS";

/** Consumo máximo que se acepta por comensal (evita errores de dedo: $500,000). */
export const MAX_SPEND_CENTS = 50_000_000;
/** Tope de puntos por una sola ganada por consumo. */
export const MAX_SPEND_POINTS = 100_000;
/** Límites de la tasa que configura el administrador. */
export const MAX_RATE_PESOS = 100_000;
export const MAX_RATE_POINTS = 100_000;

export type SpendRate = { pesos: number; points: number };

/**
 * Puntos que da un consumo: cada `rate.pesos` pesos dan `rate.points` puntos, proporcional y
 * redondeado hacia abajo. Con 100 → 10: $350 dan 35 puntos y $99 dan 9.
 */
export function pointsForSpend(amountCents: number, rate: SpendRate): number {
  if (!Number.isFinite(amountCents) || amountCents <= 0) return 0;
  if (!(rate.pesos > 0) || !(rate.points > 0)) return 0;
  const raw = Math.floor((Math.round(amountCents) * rate.points) / (rate.pesos * 100));
  return Math.max(0, Math.min(MAX_SPEND_POINTS, raw));
}

/** Convierte lo que escribe el mesero ("1,234.50", "$350") a centavos. null si no es un monto válido. */
export function parseAmountToCents(input: string): number | null {
  const clean = input.replace(/[$\s,]/g, "");
  if (!/^\d{1,7}(\.\d{0,2})?$/.test(clean)) return null;
  const cents = Math.round(Number(clean) * 100);
  if (!Number.isFinite(cents) || cents <= 0 || cents > MAX_SPEND_CENTS) return null;
  return cents;
}

export function formatPesos(cents: number) {
  return (cents / 100).toLocaleString("es-MX", { style: "currency", currency: "MXN" });
}

/** "Cada $100 = 10 puntos" */
export function rateLabel(rate: SpendRate) {
  const pts = rate.points === 1 ? "1 punto" : `${rate.points.toLocaleString("es-MX")} puntos`;
  return `Cada ${formatPesos(rate.pesos * 100).replace(/\.00$/, "")} de consumo = ${pts}`;
}

export const EARN_MODE_LABEL: Record<EarnMode, string> = {
  FIXED: "Puntos fijos por encuesta",
  WAITER: "Por consumo: lo captura el mesero con foto del ticket",
  POS: "Por consumo: desde SoftRestaurant (Yo Controlo)",
};
