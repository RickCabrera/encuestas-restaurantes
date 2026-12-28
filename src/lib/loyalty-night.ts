import { APP_TIMEZONE } from "./dates";

/**
 * Horario de noche del programa de puntos (p. ej. desde las 6 de la tarde el buffet cuesta más):
 * al ganar, cada persona puede dar menos puntos; al canjear, cada punto puede valer menos (los premios
 * cuestan más). Puro, sin base de datos.
 */

/** Hora (0-23) de un instante en la zona del negocio. */
export function hourInTz(at: Date, tz = APP_TIMEZONE) {
  return Number(new Intl.DateTimeFormat("en-US", { timeZone: tz, hour: "2-digit", hourCycle: "h23" }).format(at)) % 24;
}

export function isNight(nightFromHour: number | null | undefined, at: Date) {
  return nightFromHour !== null && nightFromHour !== undefined && hourInTz(at) >= nightFromHour;
}

/** Lo que cuesta un premio en este momento: de noche, si cada punto vale `percent` %, cuesta más. */
export function rewardCostNow(cost: number, night: { fromHour: number | null; redeemPercent: number }, at = new Date()) {
  if (!isNight(night.fromHour, at) || night.redeemPercent >= 100) return cost;
  return Math.ceil((cost * 100) / Math.max(1, night.redeemPercent));
}
