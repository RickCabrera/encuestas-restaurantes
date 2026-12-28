import "server-only";
import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { loyaltyOtps, loyaltyRewards, organizations, restaurants, surveys } from "@/db/schema";
import type { SessionUser } from "./auth";
import { dayInTz } from "./dates";
import { logger } from "./logger";
import { earnsToday, getBalance, LoyaltyError, rewardWithCostNow } from "./loyalty";
import { isTrustedDevice } from "./loyalty-trusted-device";
import { maskPhone, normalizePhone } from "./phone";
import { rateLimit } from "./rate-limit";
import { inboundEnabled, inboundLink, loyaltyVerificationEnabled, sendVerificationCode } from "./whatsapp";

/**
 * Códigos de WhatsApp del programa de puntos:
 * - Ganar: el comensal pide el código al final de la encuesta, lo escribe y la respuesta se envía
 *   con el id del código verificado. Los puntos solo se dan si el código se verificó.
 * - Canjear: el personal pide el código desde el panel; el comensal se lo dicta y solo así se canjea.
 *   Así un mesero que vio el número no puede gastar los puntos de otra persona.
 */

export const CODE_TTL_MIN = 10;
export const MAX_ATTEMPTS = 5;
/** Tiempo para enviar la encuesta después de verificar (la tablet puede tardar en mandarla). */
const VERIFIED_VALID_HOURS = 24;
/** Segundos antes de poder pedir otro código. */
export const RESEND_AFTER_SEC = 30;

function secret() {
  const s = process.env.AUTH_SECRET;
  if (!s) throw new Error("Falta AUTH_SECRET");
  return s;
}

function hashCode(otpId: string, code: string) {
  return createHmac("sha256", secret()).update(`${otpId}:${code}`).digest("hex");
}

function codeMatches(otpId: string, code: string, stored: string) {
  const a = Buffer.from(hashCode(otpId, code.trim()), "hex");
  const b = Buffer.from(stored, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

function newCode() {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export type RequestCodeResult =
  | { status: "sent"; otpId: string; maskedPhone: string; resendInSec: number }
  /** Confirmación al revés: el comensal manda el código desde su WhatsApp (waLink). */
  | { status: "inbound"; otpId: string; code: string; waLink: string; expiresInSec: number }
  /** Celular de confianza: ya confirmó este número en este navegador; no se manda WhatsApp. */
  | { status: "trusted"; otpId: string }
  /** WhatsApp no está configurado: se ganan puntos sin código (comportamiento anterior). */
  | { status: "not_required" }
  /** Ya llegó al límite de hoy en esta sucursal: no se gasta un mensaje. */
  | { status: "already_today"; balance: number }
  | { status: "invalid_phone" }
  | { status: "invalid_number" }
  | { status: "rate_limited"; retryAfterSec: number }
  | { status: "send_failed" }
  | { status: "off" };

async function phoneLimits(organizationId: string, phone: string) {
  const short = await rateLimit(`otp:phone:${organizationId}:${phone}`, 3, 10 * 60);
  if (!short.ok) return short;
  return rateLimit(`otp:phone-day:${organizationId}:${phone}`, 10, 24 * 3600);
}

async function createAndSend(p: {
  organizationId: string;
  restaurantId: string;
  phone: string;
  purpose: "EARN" | "REDEEM";
  rewardId?: string;
  requestedById?: string;
}): Promise<RequestCodeResult> {
  const code = newCode();
  const [row] = await db
    .insert(loyaltyOtps)
    .values({
      organizationId: p.organizationId,
      restaurantId: p.restaurantId,
      phone: p.phone,
      purpose: p.purpose,
      codeHash: "pendiente",
      rewardId: p.rewardId,
      requestedById: p.requestedById,
      expiresAt: new Date(Date.now() + CODE_TTL_MIN * 60_000),
    })
    .returning({ id: loyaltyOtps.id });
  const sent = await sendVerificationCode(p.phone, code);
  if (!sent.ok && sent.reason === "invalid_number") {
    await db.delete(loyaltyOtps).where(eq(loyaltyOtps.id, row.id));
    return { status: "invalid_number" };
  }
  if (!sent.ok) {
    // Problema de la cuenta de WhatsApp (pago, plantilla…): no se deja al comensal sin puntos ni
    // al personal sin poder canjear. Se sigue sin código, como si WhatsApp estuviera apagado.
    logger.warn("loyalty.otp_fallback_no_whatsapp", { purpose: p.purpose, restaurantId: p.restaurantId });
    if (p.purpose === "REDEEM") {
      await db.delete(loyaltyOtps).where(eq(loyaltyOtps.id, row.id));
      return { status: "not_required" };
    }
    // Ganar: un código ya verificado (se gasta una sola vez al guardar la respuesta).
    await db
      .update(loyaltyOtps)
      .set({ codeHash: "sin-whatsapp", verifiedAt: new Date(), deliveryStatus: "fallback_no_whatsapp" })
      .where(eq(loyaltyOtps.id, row.id));
    return { status: "trusted", otpId: row.id };
  }
  await db
    .update(loyaltyOtps)
    .set({ codeHash: hashCode(row.id, code), waMessageId: sent.messageId, deliveryStatus: "sent" })
    .where(eq(loyaltyOtps.id, row.id));
  logger.info("loyalty.otp_sent", { purpose: p.purpose, restaurantId: p.restaurantId });
  return { status: "sent", otpId: row.id, maskedPhone: maskPhone(p.phone), resendInSec: RESEND_AFTER_SEC };
}

/** Marcas de códigos que se dieron por buenos sin que el comensal confirmara nada en ese momento. */
const NOT_A_REAL_CHECK = ["dispositivo-de-confianza", "sin-whatsapp", "verificado-antes"];

/** ¿Este número ya confirmó alguna vez con WhatsApp (código o mensaje) en esta cadena? */
export async function phoneVerifiedBefore(organizationId: string, phone: string) {
  const [row] = await db
    .select({ id: loyaltyOtps.id })
    .from(loyaltyOtps)
    .where(
      and(
        eq(loyaltyOtps.organizationId, organizationId),
        eq(loyaltyOtps.phone, phone),
        isNotNull(loyaltyOtps.verifiedAt),
        notInArray(loyaltyOtps.codeHash, NOT_A_REAL_CHECK),
      ),
    )
    .limit(1);
  return !!row;
}

/**
 * El comensal pide el código para ganar puntos al final de la encuesta.
 * `trustedToken`: la cookie del celular de confianza (solo desde el celular del comensal, nunca la
 * tablet). Si es válida para este número, no se manda WhatsApp: se crea un código ya verificado.
 */
export async function requestEarnCode(input: { surveyId: string; phone: string; rateKey: string; trustedToken?: string | null }) {
  if (!loyaltyVerificationEnabled()) return { status: "not_required" } as RequestCodeResult;
  const phone = normalizePhone(input.phone);
  if (!phone) return { status: "invalid_phone" } as RequestCodeResult;

  const [s] = await db
    .select({
      restaurantId: restaurants.id,
      organizationId: restaurants.organizationId,
      points: restaurants.loyaltyPoints,
      mode: restaurants.loyaltyEarnMode,
      earnsPerDay: restaurants.loyaltyEarnsPerDay,
      active: restaurants.active,
      programOn: organizations.loyaltyEnabled,
      verifyEachEarn: organizations.loyaltyVerifyEachEarn,
    })
    .from(surveys)
    .innerJoin(restaurants, eq(restaurants.id, surveys.restaurantId))
    .innerJoin(organizations, eq(organizations.id, restaurants.organizationId))
    .where(eq(surveys.id, input.surveyId));
  // Por consumo (mesero o SoftRestaurant) los puntos dependen del ticket: el programa está activo.
  const givesPoints = s ? (s.mode === "FIXED" ? s.points > 0 : true) : false;
  if (!s || !s.active || !givesPoints || !s.programOn) return { status: "off" } as RequestCodeResult;

  // Ya llegó al límite de hoy en esta sucursal: no se gasta un mensaje.
  const today = await earnsToday(db, s.restaurantId, phone, dayInTz(new Date()));
  const earned = today.count >= Math.max(1, s.earnsPerDay);
  if (earned) return { status: "already_today", balance: await getBalance(s.organizationId, phone) } as RequestCodeResult;

  const byClient = await rateLimit(`otp:client:${input.rateKey}`, 10, 10 * 60);
  if (!byClient.ok) return { status: "rate_limited", retryAfterSec: byClient.retryAfterSec } as RequestCodeResult;

  // Si la cadena pide confirmar cada vez que gana puntos, no hay atajos.
  const trustedDevice = !s.verifyEachEarn && (await isTrustedDevice(input.trustedToken, s.organizationId, phone));
  // El número ya se confirmó antes con WhatsApp en esta cadena (en cualquier celular o tablet):
  // para ganar puntos ya no se vuelve a pedir. Canjear sí pide confirmar cada vez.
  if (trustedDevice || (!s.verifyEachEarn && (await phoneVerifiedBefore(s.organizationId, phone)))) {
    // Mismo flujo que un código verificado (se gasta una sola vez al guardar la respuesta), sin mensaje.
    const now = new Date();
    const [row] = await db
      .insert(loyaltyOtps)
      .values({
        organizationId: s.organizationId,
        restaurantId: s.restaurantId,
        phone,
        purpose: "EARN",
        codeHash: trustedDevice ? "dispositivo-de-confianza" : "verificado-antes",
        expiresAt: new Date(now.getTime() + CODE_TTL_MIN * 60_000),
        verifiedAt: now,
        deliveryStatus: trustedDevice ? "trusted_device" : "verified_before",
      })
      .returning({ id: loyaltyOtps.id });
    logger.info("loyalty.otp_skipped_trusted", { restaurantId: s.restaurantId, trustedDevice });
    return { status: "trusted", otpId: row.id } as RequestCodeResult;
  }

  const byPhone = await phoneLimits(s.organizationId, phone);
  if (!byPhone.ok) return { status: "rate_limited", retryAfterSec: byPhone.retryAfterSec } as RequestCodeResult;

  if (inboundEnabled()) return createInbound({ organizationId: s.organizationId, restaurantId: s.restaurantId, phone });
  return createAndSend({ organizationId: s.organizationId, restaurantId: s.restaurantId, phone, purpose: "EARN" });
}

export type VerifyResult =
  | { status: "verified" }
  | { status: "wrong_code"; attemptsLeft: number }
  | { status: "expired" }
  | { status: "too_many_attempts" };

/**
 * Revisa un código. Los intentos fallidos se guardan aunque la operación que sigue falle
 * (por eso corre en su propia transacción). `consume` lo marca como usado (canje).
 */
async function checkCode(
  otpId: string,
  code: string,
  where: { purpose: "EARN" | "REDEEM"; consume: boolean },
): Promise<VerifyResult & { otp?: typeof loyaltyOtps.$inferSelect; fresh?: boolean }> {
  return db.transaction(async (tx) => {
    const [otp] = await tx
      .select()
      .from(loyaltyOtps)
      .where(and(eq(loyaltyOtps.id, otpId), eq(loyaltyOtps.purpose, where.purpose)))
      .for("update");
    if (!otp || otp.consumedAt) return { status: "expired" };
    if (otp.verifiedAt && !where.consume) return { status: "verified", otp };
    if (otp.expiresAt.getTime() < Date.now()) return { status: "expired" };
    if (otp.attempts >= MAX_ATTEMPTS) return { status: "too_many_attempts" };
    if (!/^\d{6}$/.test(code.trim()) || !codeMatches(otp.id, code, otp.codeHash)) {
      const attempts = otp.attempts + 1;
      await tx.update(loyaltyOtps).set({ attempts }).where(eq(loyaltyOtps.id, otp.id));
      return attempts >= MAX_ATTEMPTS
        ? { status: "too_many_attempts" }
        : { status: "wrong_code", attemptsLeft: MAX_ATTEMPTS - attempts };
    }
    const now = new Date();
    await tx
      .update(loyaltyOtps)
      .set(where.consume ? { verifiedAt: now, consumedAt: now } : { verifiedAt: now })
      .where(eq(loyaltyOtps.id, otp.id));
    // fresh: el código se revisó en esta llamada (no es un reintento de uno ya verificado).
    return { status: "verified", otp, fresh: true };
  });
}

/** El comensal escribe el código que le llegó. */
export async function verifyEarnCode(otpId: string, code: string): Promise<VerifyResult> {
  const { result } = await verifyEarnCodeWithOwner(otpId, code);
  return result;
}

/**
 * Igual que verifyEarnCode, pero también dice de qué cadena y número era el código (para recordar
 * el celular de confianza). Solo para el servidor: no se manda al navegador.
 */
export async function verifyEarnCodeWithOwner(
  otpId: string,
  code: string,
): Promise<{ result: VerifyResult; owner: { organizationId: string; phone: string } | null }> {
  const r = await checkCode(otpId, code, { purpose: "EARN", consume: false });
  const result: VerifyResult =
    r.status === "wrong_code" ? { status: r.status, attemptsLeft: r.attemptsLeft } : { status: r.status };
  const owner = r.status === "verified" && r.fresh && r.otp ? { organizationId: r.otp.organizationId, phone: r.otp.phone } : null;
  return { result, owner };
}

/**
 * Al guardar la respuesta: usa el código verificado (una sola vez). Debe ser del mismo celular y
 * de la misma sucursal de la encuesta.
 */
export async function consumeEarnCode(tx: Tx, p: { otpId: string; organizationId: string; restaurantId: string; phone: string }) {
  const rows = await tx
    .update(loyaltyOtps)
    .set({ consumedAt: new Date() })
    .where(
      and(
        eq(loyaltyOtps.id, p.otpId),
        eq(loyaltyOtps.organizationId, p.organizationId),
        eq(loyaltyOtps.restaurantId, p.restaurantId),
        eq(loyaltyOtps.phone, p.phone),
        eq(loyaltyOtps.purpose, "EARN"),
        isNotNull(loyaltyOtps.verifiedAt),
        isNull(loyaltyOtps.consumedAt),
        gt(loyaltyOtps.verifiedAt, sql`now() - make_interval(hours => ${VERIFIED_VALID_HOURS})`),
      ),
    )
    .returning({ id: loyaltyOtps.id });
  return rows.length === 1;
}

/** El personal pide el código para canjear un premio (le llega al WhatsApp del comensal). */
export async function requestRedeemCode(
  user: SessionUser,
  input: { phone: string; restaurantId: string; rewardId: string },
): Promise<RequestCodeResult> {
  if (!loyaltyVerificationEnabled()) return { status: "not_required" };
  const phone = normalizePhone(input.phone);
  if (!phone) return { status: "invalid_phone" };
  if (!user.restaurantIds.includes(input.restaurantId)) throw new LoyaltyError("Elige una sucursal");
  const found = await db.query.loyaltyRewards.findFirst({
    where: and(eq(loyaltyRewards.id, input.rewardId), eq(loyaltyRewards.organizationId, user.organizationId)),
  });
  if (!found || !found.active) throw new LoyaltyError("Ese premio ya no está disponible");
  const reward = await rewardWithCostNow(input.restaurantId, found);
  const balance = await getBalance(user.organizationId, phone);
  if (balance < reward.pointsCost) {
    throw new LoyaltyError(
      `No le alcanza: tiene ${balance.toLocaleString("es-MX")} puntos y el premio cuesta ${reward.pointsCost.toLocaleString("es-MX")}.`,
    );
  }
  const byUser = await rateLimit(`otp:user:${user.id}`, 20, 10 * 60);
  if (!byUser.ok) return { status: "rate_limited", retryAfterSec: byUser.retryAfterSec };
  const byPhone = await phoneLimits(user.organizationId, phone);
  if (!byPhone.ok) return { status: "rate_limited", retryAfterSec: byPhone.retryAfterSec };
  return createAndSend({
    organizationId: user.organizationId,
    restaurantId: input.restaurantId,
    phone,
    purpose: "REDEEM",
    rewardId: reward.id,
    requestedById: user.id,
  });
}

/**
 * Revisa y gasta el código de un canje. Tiene que ser para ese celular, ese premio, esa sucursal y
 * esa cadena. Lanza LoyaltyError con un mensaje para el personal si no es válido.
 */
export async function consumeRedeemCode(
  user: SessionUser,
  p: { otpId: string; code: string; phone: string; restaurantId: string; rewardId: string },
) {
  const r = await checkCode(p.otpId, p.code, { purpose: "REDEEM", consume: true });
  if (r.status === "wrong_code") {
    throw new LoyaltyError(`Código incorrecto. Le quedan ${r.attemptsLeft} ${r.attemptsLeft === 1 ? "intento" : "intentos"}.`);
  }
  if (r.status === "too_many_attempts") throw new LoyaltyError("Demasiados intentos. Envía un código nuevo.");
  if (r.status === "expired" || !r.otp) throw new LoyaltyError("El código venció. Envía uno nuevo.");
  const o = r.otp;
  if (
    o.organizationId !== user.organizationId ||
    o.phone !== p.phone ||
    o.restaurantId !== p.restaurantId ||
    o.rewardId !== p.rewardId
  ) {
    throw new LoyaltyError("Ese código es para otro canje. Envía uno nuevo.");
  }
}

/** Avisos del webhook: estado de entrega de los mensajes (para saber si un código no llegó). */
export async function recordDeliveryStatus(messageId: string, status: string) {
  await db.update(loyaltyOtps).set({ deliveryStatus: status }).where(eq(loyaltyOtps.waMessageId, messageId));
}

// ───────── Confirmación al revés: el comensal escribe primero ─────────

const INBOUND_TTL_MIN = 15;
const INBOUND_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin 0/O ni 1/I
const INBOUND_PREFIX = "in:";

function newInboundCode() {
  let c = "";
  for (let i = 0; i < 6; i++) c += INBOUND_ALPHABET[randomInt(0, INBOUND_ALPHABET.length)];
  return c;
}

/**
 * Crea la confirmación pendiente. El código se muestra en pantalla (no es secreto): lo que
 * confirma el número es que el mensaje llegue desde ese WhatsApp.
 */
async function createInbound(p: {
  organizationId: string;
  restaurantId: string;
  phone: string;
  purpose?: "EARN" | "REDEEM";
  rewardId?: string;
}): Promise<RequestCodeResult> {
  const code = newInboundCode();
  const [row] = await db
    .insert(loyaltyOtps)
    .values({
      organizationId: p.organizationId,
      restaurantId: p.restaurantId,
      phone: p.phone,
      purpose: p.purpose ?? "EARN",
      rewardId: p.rewardId ?? null,
      codeHash: INBOUND_PREFIX + code,
      deliveryStatus: "inbound_pending",
      expiresAt: new Date(Date.now() + INBOUND_TTL_MIN * 60_000),
    })
    .returning({ id: loyaltyOtps.id });
  logger.info("loyalty.inbound_created", { restaurantId: p.restaurantId });
  return { status: "inbound", otpId: row.id, code, waLink: inboundLink(code), expiresInSec: INBOUND_TTL_MIN * 60 };
}

export type InboundStatus = "pending" | "verified" | "expired";

/** La pantalla pregunta cada pocos segundos si ya llegó el mensaje. */
export async function inboundStatus(
  otpId: string,
  purpose: "EARN" | "REDEEM" = "EARN",
  organizationId?: string,
): Promise<{ status: InboundStatus; owner: { organizationId: string; phone: string } | null }> {
  const otp = await db.query.loyaltyOtps.findFirst({ where: and(eq(loyaltyOtps.id, otpId), eq(loyaltyOtps.purpose, purpose)) });
  if (otp && organizationId && otp.organizationId !== organizationId) return { status: "expired", owner: null };
  if (!otp || otp.consumedAt) return { status: "expired", owner: null };
  if (otp.verifiedAt) return { status: "verified", owner: { organizationId: otp.organizationId, phone: otp.phone } };
  if (otp.expiresAt.getTime() < Date.now()) return { status: "expired", owner: null };
  return { status: "pending", owner: null };
}

export type InboundResult =
  | { status: "verified"; restaurantId?: string }
  | { status: "mismatch"; maskedPhone: string }
  | { status: "expired" }
  | { status: "not_found" };

/**
 * Llegó un mensaje al WhatsApp de Cuéntanos (webhook). `fromWaId` lo pone Meta (no se puede
 * falsificar): si trae un código pendiente y es del mismo número que escribió el comensal, se
 * confirma.
 */
export async function confirmInbound(fromWaId: string, text: string): Promise<InboundResult> {
  const candidates = [...new Set(text.toUpperCase().match(/\b[A-HJ-NP-Z2-9]{6}\b/g) ?? [])].slice(0, 5);
  if (candidates.length === 0) return { status: "not_found" };
  const rows = await db
    .select()
    .from(loyaltyOtps)
    .where(
      and(
        // Ganar o canjear: el mensaje confirma cualquiera de los dos.
        isNull(loyaltyOtps.consumedAt),
        inArray(
          loyaltyOtps.codeHash,
          candidates.map((c) => INBOUND_PREFIX + c),
        ),
      ),
    )
    .orderBy(desc(loyaltyOtps.createdAt))
    .limit(1);
  const otp = rows[0];
  if (!otp) return { status: "not_found" };
  if (otp.verifiedAt) return { status: "verified", restaurantId: otp.restaurantId };
  if (otp.expiresAt.getTime() < Date.now()) return { status: "expired" };
  const phone = normalizePhone(fromWaId);
  if (phone !== otp.phone) {
    logger.info("loyalty.inbound_mismatch", { restaurantId: otp.restaurantId });
    return { status: "mismatch", maskedPhone: maskPhone(otp.phone) };
  }
  await db
    .update(loyaltyOtps)
    .set({ verifiedAt: new Date(), deliveryStatus: "inbound_verified" })
    .where(eq(loyaltyOtps.id, otp.id));
  logger.info("loyalty.inbound_verified", { restaurantId: otp.restaurantId });
  return { status: "verified", restaurantId: otp.restaurantId };
}

// ───────── Canjear desde la tablet ─────────

export type KioskDevice = { id: string; name: string; restaurantId: string; organizationId: string };

/**
 * La tablet pide confirmar un canje. El comensal tiene que confirmar con su WhatsApp cada vez
 * (aunque su número ya esté verificado): son sus puntos los que se gastan.
 */
export async function requestRedeemFromDevice(
  device: KioskDevice,
  input: { phone: string; rewardId: string },
): Promise<RequestCodeResult> {
  const phone = normalizePhone(input.phone);
  if (!phone) return { status: "invalid_phone" };
  const found = await db.query.loyaltyRewards.findFirst({
    where: and(eq(loyaltyRewards.id, input.rewardId), eq(loyaltyRewards.organizationId, device.organizationId)),
  });
  if (!found || !found.active) throw new LoyaltyError("Ese premio ya no está disponible.");
  const reward = await rewardWithCostNow(device.restaurantId, found);
  const balance = await getBalance(device.organizationId, phone);
  if (balance < reward.pointsCost) {
    throw new LoyaltyError(
      `No le alcanza: tiene ${balance.toLocaleString("es-MX")} puntos y el premio cuesta ${reward.pointsCost.toLocaleString("es-MX")}.`,
    );
  }
  if (!loyaltyVerificationEnabled()) return { status: "not_required" };
  const byDevice = await rateLimit(`otp:device:${device.id}`, 20, 10 * 60);
  if (!byDevice.ok) return { status: "rate_limited", retryAfterSec: byDevice.retryAfterSec };
  const byPhone = await phoneLimits(device.organizationId, phone);
  if (!byPhone.ok) return { status: "rate_limited", retryAfterSec: byPhone.retryAfterSec };
  const base = { organizationId: device.organizationId, restaurantId: device.restaurantId, phone, rewardId: reward.id };
  if (inboundEnabled()) return createInbound({ ...base, purpose: "REDEEM" });
  return createAndSend({ ...base, purpose: "REDEEM" });
}

/**
 * Gasta la confirmación de un canje de la tablet: con `code` (código que le llegó por WhatsApp)
 * o sin él si confirmó mandando el mensaje. Tiene que ser para ese celular, premio y sucursal.
 */
export async function consumeDeviceRedeem(
  device: KioskDevice,
  p: { otpId: string; code?: string | null; phone: string; rewardId: string },
) {
  let otp: typeof loyaltyOtps.$inferSelect | undefined;
  if (p.code) {
    const r = await checkCode(p.otpId, p.code, { purpose: "REDEEM", consume: true });
    if (r.status === "wrong_code") {
      throw new LoyaltyError(`Código incorrecto. Le quedan ${r.attemptsLeft} ${r.attemptsLeft === 1 ? "intento" : "intentos"}.`);
    }
    if (r.status === "too_many_attempts") throw new LoyaltyError("Demasiados intentos. Empieza de nuevo.");
    if (r.status === "expired" || !r.otp) throw new LoyaltyError("El código venció. Empieza de nuevo.");
    otp = r.otp;
  } else {
    // Confirmó mandando el mensaje: se marca como usada una sola vez.
    [otp] = await db
      .update(loyaltyOtps)
      .set({ consumedAt: new Date() })
      .where(
        and(
          eq(loyaltyOtps.id, p.otpId),
          eq(loyaltyOtps.purpose, "REDEEM"),
          isNotNull(loyaltyOtps.verifiedAt),
          isNull(loyaltyOtps.consumedAt),
          gt(loyaltyOtps.expiresAt, new Date()),
        ),
      )
      .returning();
    if (!otp) throw new LoyaltyError("Falta que el comensal confirme con WhatsApp (o ya venció).");
  }
  if (
    otp.organizationId !== device.organizationId ||
    otp.restaurantId !== device.restaurantId ||
    otp.phone !== p.phone ||
    otp.rewardId !== p.rewardId
  ) {
    throw new LoyaltyError("Esa confirmación es para otro canje. Empieza de nuevo.");
  }
}
