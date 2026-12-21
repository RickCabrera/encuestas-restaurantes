"use server";

import { and, eq, inArray, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { db } from "@/db";
import { loyaltyRewards, organizations, restaurants } from "@/db/schema";
import type { ActionState } from "@/lib/action-state";
import { requireAdmin, requireClientUser } from "@/lib/auth";
import { isUuid } from "@/lib/ids";
import { logger } from "@/lib/logger";
import {
  adjustPoints,
  EXPIRY_OPTIONS,
  LoyaltyError,
  MAX_EARNS_PER_DAY,
  MAX_POINTS_PER_SURVEY,
  redeemReward,
} from "@/lib/loyalty";
import { requestRedeemCode } from "@/lib/loyalty-otp";
import { PosError, testPosConnection } from "@/lib/loyalty-pos";
import { reviewReceipt } from "@/lib/loyalty-tickets";
import { createAgentPairCode } from "@/lib/pos-agent";
import { MAX_RATE_PESOS, MAX_RATE_POINTS } from "@/lib/loyalty-rate";

export type LoyaltyActionState = ActionState & { balance?: number };

const redeemSchema = z.object({
  phone: z.string().trim().min(1),
  restaurantId: z.string().refine(isUuid, "Elige una sucursal"),
  rewardId: z.string().refine(isUuid, "Elige un premio"),
  otpId: z.string().refine(isUuid).optional(),
  code: z.string().trim().max(10).optional(),
});

export type RedeemCodeState = {
  error?: string;
  /** Código mandado al WhatsApp del cliente para este premio y sucursal. */
  sent?: { otpId: string; maskedPhone: string; rewardId: string; restaurantId: string; at: number };
  /** WhatsApp no disponible en ese momento (cuenta sin pago, plantilla…): se canjeó sin código. */
  redeemed?: { message: string };
};

/** Paso 1 del canje: manda el código al WhatsApp del cliente. */
export async function requestRedeemCodeAction(_prev: RedeemCodeState, fd: FormData): Promise<RedeemCodeState> {
  const user = await requireClientUser();
  const parsed = redeemSchema.pick({ phone: true, restaurantId: true, rewardId: true }).safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { error: "Elige el premio y la sucursal" };
  try {
    const r = await requestRedeemCode(user, parsed.data);
    switch (r.status) {
      case "sent":
        return {
          sent: {
            otpId: r.otpId,
            maskedPhone: r.maskedPhone,
            rewardId: parsed.data.rewardId,
            restaurantId: parsed.data.restaurantId,
            at: Date.now(),
          },
        };
      case "invalid_number":
        return { error: "Ese número no tiene WhatsApp." };
      case "rate_limited":
        return { error: `Se pidieron muchos códigos. Intenta en ${Math.ceil(r.retryAfterSec / 60)} min.` };
      case "not_required": {
        // WhatsApp no está disponible ahora mismo: el canje no se traba, se hace sin código.
        const { balance, reward } = await redeemReward(user, parsed.data);
        revalidatePath("/admin/points");
        return {
          redeemed: {
            message: `Canjeado sin código (WhatsApp no disponible): ${reward.name}. Le quedan ${balance.toLocaleString("es-MX")} puntos.`,
          },
        };
      }
      default:
        return { error: "No se pudo mandar el código por WhatsApp. Intenta de nuevo." };
    }
  } catch (e) {
    if (e instanceof LoyaltyError) return { error: e.message };
    throw e;
  }
}

/** Canje de un premio. Lo pueden hacer administradores y gerentes (en sus sucursales). */
export async function redeemRewardAction(_prev: LoyaltyActionState, fd: FormData): Promise<LoyaltyActionState> {
  const user = await requireClientUser();
  const parsed = redeemSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  try {
    const { balance, reward } = await redeemReward(user, parsed.data);
    revalidatePath("/admin/points");
    return {
      ok: true,
      balance,
      message: `Canjeado: ${reward.name}. Le quedan ${balance.toLocaleString("es-MX")} puntos.`,
    };
  } catch (e) {
    if (e instanceof LoyaltyError) return { error: e.message };
    throw e;
  }
}

const adjustSchema = z.object({
  phone: z.string().trim().min(1),
  restaurantId: z.string().refine(isUuid, "Elige una sucursal"),
  points: z.coerce
    .number()
    .int("Usa números enteros")
    .refine((n) => n !== 0, "Escribe una cantidad distinta de cero"),
  note: z.string().trim().min(3, "Escribe el motivo").max(200),
});

/** Ajuste manual de puntos (solo administradores), p. ej. una compensación o una corrección. */
export async function adjustPointsAction(_prev: LoyaltyActionState, fd: FormData): Promise<LoyaltyActionState> {
  const admin = await requireAdmin();
  const parsed = adjustSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  try {
    const { balance } = await adjustPoints(admin, parsed.data);
    revalidatePath("/admin/points");
    return { ok: true, balance, message: `Listo. Saldo nuevo: ${balance.toLocaleString("es-MX")} puntos.` };
  } catch (e) {
    if (e instanceof LoyaltyError) return { error: e.message };
    throw e;
  }
}

const rewardSchema = z.object({
  name: z.string().trim().min(2, "Escribe un nombre").max(80),
  description: z.string().trim().max(200).default(""),
  pointsCost: z.coerce
    .number()
    .int("Usa números enteros")
    .min(1, "Debe costar al menos 1 punto")
    .max(1_000_000, "Demasiados puntos"),
});

export async function saveRewardAction(id: string | null, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const parsed = rewardSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) {
    return {
      fieldErrors: z.flattenError(parsed.error).fieldErrors,
      values: Object.fromEntries([...fd.entries()].map(([k, v]) => [k, String(v)])),
    };
  }
  if (id) {
    if (!isUuid(id)) return { error: "Premio no encontrado" };
    const rows = await db
      .update(loyaltyRewards)
      .set({ ...parsed.data, updatedAt: new Date() })
      .where(and(eq(loyaltyRewards.id, id), eq(loyaltyRewards.organizationId, admin.organizationId)))
      .returning({ id: loyaltyRewards.id });
    if (rows.length === 0) return { error: "Premio no encontrado" };
  } else {
    await db.insert(loyaltyRewards).values({ ...parsed.data, organizationId: admin.organizationId });
    logger.info("loyalty.reward_created", { organizationId: admin.organizationId });
  }
  revalidatePath("/admin/points", "layout");
  return { ok: true, message: id ? "Premio actualizado." : "Premio agregado." };
}

/** Activa o desactiva un premio (no se borran: los canjes pasados lo siguen nombrando). */
export async function setRewardActiveAction(id: string, active: boolean) {
  const admin = await requireAdmin();
  if (!isUuid(id)) return;
  await db
    .update(loyaltyRewards)
    .set({ active, updatedAt: new Date() })
    .where(and(eq(loyaltyRewards.id, id), eq(loyaltyRewards.organizationId, admin.organizationId)));
  revalidatePath("/admin/points", "layout");
}

/** Programa de puntos de toda la cadena: encendido/apagado y meses que duran los puntos. */
export async function saveLoyaltyProgramAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const enabled = fd.get("enabled") === "on";
  const months = Number(fd.get("expiryMonths"));
  if (!(EXPIRY_OPTIONS as readonly number[]).includes(months)) return { error: "Elige cuánto duran los puntos." };
  const verifyEachEarn = fd.get("verifyEachEarn") === "each";
  await db
    .update(organizations)
    .set({ loyaltyEnabled: enabled, loyaltyExpiryMonths: months, loyaltyVerifyEachEarn: verifyEachEarn })
    .where(eq(organizations.id, admin.organizationId));
  logger.info("loyalty.program_saved", { organizationId: admin.organizationId, enabled, months, verifyEachEarn });
  revalidatePath("/admin/points", "layout");
  return {
    ok: true,
    message: enabled
      ? `Programa de puntos activo. ${months > 0 ? `Los puntos duran ${months} ${months === 1 ? "mes" : "meses"}.` : "Los puntos no vencen."}`
      : "Programa de puntos desactivado: las encuestas ya no piden celular y no se gana ni se canjea. Los saldos se conservan.",
  };
}

/**
 * Cómo gana puntos cada sucursal. El formulario manda por renglón `mode:<id>` (FIXED, WAITER o POS),
 * `points:<id>` (fijos por encuesta), `ratePesos:<id>` y `ratePoints:<id>` (por consumo: cada X pesos
 * dan Y puntos) y `perday:<id>`. Solo se tocan restaurantes de la cadena del administrador.
 */
export async function saveSurveyPointsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  type Entry = { points?: number; perDay?: number; mode?: "FIXED" | "WAITER" | "POS"; ratePesos?: number; ratePoints?: number };
  const byId = new Map<string, Entry>();
  const FIELDS: Record<string, keyof Entry> = {
    points: "points",
    perday: "perDay",
    mode: "mode",
    ratePesos: "ratePesos",
    ratePoints: "ratePoints",
  };
  for (const [k, v] of fd.entries()) {
    const sep = k.indexOf(":");
    const field = sep > 0 ? FIELDS[k.slice(0, sep)] : undefined;
    if (!field) continue;
    const id = k.slice(sep + 1);
    if (!isUuid(id) || !admin.restaurantIds.includes(id)) continue;
    const raw = String(v).trim();
    const entry = byId.get(id) ?? {};
    if (field === "points") {
      const n = raw === "" ? 0 : Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > MAX_POINTS_PER_SURVEY) {
        return { error: `Los puntos por encuesta van de 0 a ${MAX_POINTS_PER_SURVEY.toLocaleString("es-MX")}.` };
      }
      entry.points = n;
    } else if (field === "perDay") {
      const n = raw === "" ? 1 : Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > MAX_EARNS_PER_DAY) {
        return { error: `Las veces por día van de 1 a ${MAX_EARNS_PER_DAY}.` };
      }
      entry.perDay = n;
    } else if (field === "mode") {
      if (raw !== "FIXED" && raw !== "WAITER" && raw !== "POS") return { error: "Elige cómo se ganan los puntos." };
      entry.mode = raw;
    } else {
      const n = Number(raw);
      const max = field === "ratePesos" ? MAX_RATE_PESOS : MAX_RATE_POINTS;
      if (!Number.isInteger(n) || n < 1 || n > max) {
        return {
          error: "En puntos por consumo escribe números enteros mayores a cero (por ejemplo: cada 100 pesos = 10 puntos).",
        };
      }
      entry[field] = n;
    }
    byId.set(id, entry);
  }
  const updates = [...byId].map(([id, e]) => ({ id, ...e }));
  if (updates.length === 0) return { error: "No hay sucursales que guardar." };

  // SoftRestaurant: solo en sucursales que ya tienen conectado Yo Controlo.
  const wantsPos = updates.filter((u) => u.mode === "POS").map((u) => u.id);
  if (wantsPos.length) {
    const rows = await db
      .select({ id: restaurants.id, name: restaurants.name, key: restaurants.posApiKey, agent: restaurants.posAgentTokenHash })
      .from(restaurants)
      .where(and(inArray(restaurants.id, wantsPos), eq(restaurants.organizationId, admin.organizationId)));
    const missing = rows.filter((r) => !r.key && !r.agent);
    if (missing.length) {
      return {
        error: `Para usar SoftRestaurant, primero conecta SoftRestaurant en ${missing.map((m) => m.name).join(", ")} (abajo, en "Conexión con SoftRestaurant").`,
      };
    }
  }

  await db.transaction(async (tx) => {
    for (const u of updates) {
      await tx
        .update(restaurants)
        .set({
          ...(u.points !== undefined ? { loyaltyPoints: u.points } : {}),
          ...(u.perDay !== undefined ? { loyaltyEarnsPerDay: u.perDay } : {}),
          ...(u.mode !== undefined ? { loyaltyEarnMode: u.mode } : {}),
          ...(u.ratePesos !== undefined ? { loyaltySpendPesos: u.ratePesos } : {}),
          ...(u.ratePoints !== undefined ? { loyaltySpendPoints: u.ratePoints } : {}),
        })
        .where(and(eq(restaurants.id, u.id), eq(restaurants.organizationId, admin.organizationId)));
    }
  });
  // Solo para el log: cuántas sucursales quedaron con puntos.
  const on = updates.filter((u) => (u.mode && u.mode !== "FIXED") || (u.points ?? 0) > 0).map((u) => u.id);
  logger.info("loyalty.points_configured", { organizationId: admin.organizationId, branchesOn: on.length });
  revalidatePath("/admin/points", "layout");
  return { ok: true, message: "Guardado. Las tablets lo toman en cerca de un minuto." };
}

/**
 * Conecta una sucursal con Yo Controlo (modo SoftRestaurant): guarda la dirección y la llave de
 * solo lectura y prueba que respondan. Sin llave nueva, se conserva la que ya tenía.
 */
export async function savePosConnectionAction(restaurantId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  if (!isUuid(restaurantId) || !admin.restaurantIds.includes(restaurantId)) return { error: "Sucursal no encontrada." };
  const url = String(fd.get("url") ?? "")
    .trim()
    .replace(/\/+$/, "");
  const newKey = String(fd.get("key") ?? "").trim();
  if (!/^https?:\/\/[^\s/]+[^\s]*$/i.test(url) || url.length > 300)
    return { error: "Escribe la dirección de Yo Controlo (https://…/api)." };
  if (newKey && (newKey.length < 16 || newKey.length > 200 || /\s/.test(newKey)))
    return { error: "La llave no parece correcta: cópiala completa." };
  const [current] = await db
    .select({ key: restaurants.posApiKey })
    .from(restaurants)
    .where(and(eq(restaurants.id, restaurantId), eq(restaurants.organizationId, admin.organizationId)));
  if (!current) return { error: "Sucursal no encontrada." };
  const key = newKey || current.key;
  if (!key) return { error: "Pega la llave que generaste en Yo Controlo." };
  try {
    await testPosConnection({ url, key });
  } catch (e) {
    return { error: e instanceof PosError ? e.message : "No se pudo probar la conexión con Yo Controlo." };
  }
  await db
    .update(restaurants)
    .set({ posApiUrl: url, posApiKey: key, posCheckedAt: new Date(), posLastError: null })
    .where(and(eq(restaurants.id, restaurantId), eq(restaurants.organizationId, admin.organizationId)));
  logger.info("loyalty.pos_connected", { restaurantId });
  revalidatePath("/admin/points", "layout");
  return { ok: true, message: "Conectada con Yo Controlo. Ya puedes elegir «desde SoftRestaurant» arriba." };
}

/** Quita la conexión con Yo Controlo. Si la sucursal daba puntos desde SoftRestaurant, pasa a puntos fijos. */
export async function disconnectPosAction(restaurantId: string) {
  const admin = await requireAdmin();
  if (!isUuid(restaurantId) || !admin.restaurantIds.includes(restaurantId)) return;
  await db
    .update(restaurants)
    .set({
      posApiUrl: null,
      posApiKey: null,
      posLastError: null,
      loyaltyEarnMode: sql`case when ${restaurants.loyaltyEarnMode} = 'POS' and ${restaurants.posAgentTokenHash} is null then 'FIXED'::loyalty_earn_mode else ${restaurants.loyaltyEarnMode} end`,
    })
    .where(and(eq(restaurants.id, restaurantId), eq(restaurants.organizationId, admin.organizationId)));
  logger.info("loyalty.pos_disconnected", { restaurantId });
  revalidatePath("/admin/points", "layout");
}

/** Revisión de un ticket del modo mesero: "ok" o "revoke" (quitar los puntos que dio). */
export async function reviewReceiptAction(id: string, action: "ok" | "revoke"): Promise<ActionState> {
  const user = await requireClientUser();
  if (!isUuid(id) || (action !== "ok" && action !== "revoke")) return { error: "Ticket no encontrado." };
  try {
    await reviewReceipt(user, id, action);
  } catch (e) {
    if (e instanceof LoyaltyError) return { error: e.message };
    throw e;
  }
  revalidatePath("/admin/points", "layout");
  return { ok: true, message: action === "ok" ? "Marcado como revisado." : "Se quitaron los puntos de ese ticket." };
}

/** Código de 6 dígitos para instalar el conector directo de SoftRestaurant en esa sucursal. */
export async function createSrAgentCodeAction(restaurantId: string) {
  const admin = await requireAdmin();
  if (!isUuid(restaurantId) || !admin.restaurantIds.includes(restaurantId)) return { error: "Sucursal no encontrada." };
  const { code, expiresAt } = await createAgentPairCode(restaurantId, admin.organizationId);
  logger.info("pos_agent.code_created", { restaurantId });
  return { code, expiresAt: expiresAt.toISOString() };
}

/** Quita el conector directo: su llave deja de servir. Si la sucursal no tiene Yo Controlo, pasa a puntos fijos. */
export async function disconnectSrAgentAction(restaurantId: string) {
  const admin = await requireAdmin();
  if (!isUuid(restaurantId) || !admin.restaurantIds.includes(restaurantId)) return;
  await db
    .update(restaurants)
    .set({
      posAgentTokenHash: null,
      posAgentPairCodeHash: null,
      posAgentPairExpiresAt: null,
      loyaltyEarnMode: sql`case when ${restaurants.loyaltyEarnMode} = 'POS' and ${restaurants.posApiKey} is null then 'FIXED'::loyalty_earn_mode else ${restaurants.loyaltyEarnMode} end`,
    })
    .where(and(eq(restaurants.id, restaurantId), eq(restaurants.organizationId, admin.organizationId)));
  logger.info("pos_agent.disconnected", { restaurantId });
  revalidatePath("/admin/points", "layout");
}
