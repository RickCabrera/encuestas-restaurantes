"use server";

import { and, eq } from "drizzle-orm";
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
 * Puntos por encuesta y veces por día de cada sucursal. El formulario manda `points:<restaurantId>`
 * y `perday:<restaurantId>` por renglón; solo se tocan restaurantes de la cadena del administrador.
 */
export async function saveSurveyPointsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  const admin = await requireAdmin();
  const byId = new Map<string, { points?: number; perDay?: number }>();
  for (const [k, v] of fd.entries()) {
    const field = k.startsWith("points:") ? "points" : k.startsWith("perday:") ? "perDay" : null;
    if (!field) continue;
    const id = k.slice(k.indexOf(":") + 1);
    if (!isUuid(id) || !admin.restaurantIds.includes(id)) continue;
    const raw = String(v).trim();
    const entry = byId.get(id) ?? {};
    if (field === "points") {
      const n = raw === "" ? 0 : Number(raw);
      if (!Number.isInteger(n) || n < 0 || n > MAX_POINTS_PER_SURVEY) {
        return { error: `Los puntos por encuesta van de 0 a ${MAX_POINTS_PER_SURVEY.toLocaleString("es-MX")}.` };
      }
      entry.points = n;
    } else {
      const n = raw === "" ? 1 : Number(raw);
      if (!Number.isInteger(n) || n < 1 || n > MAX_EARNS_PER_DAY) {
        return { error: `Las veces por día van de 1 a ${MAX_EARNS_PER_DAY}.` };
      }
      entry.perDay = n;
    }
    byId.set(id, entry);
  }
  const updates = [...byId].map(([id, e]) => ({ id, ...e }));
  if (updates.length === 0) return { error: "No hay sucursales que guardar." };
  await db.transaction(async (tx) => {
    for (const u of updates) {
      await tx
        .update(restaurants)
        .set({
          ...(u.points !== undefined ? { loyaltyPoints: u.points } : {}),
          ...(u.perDay !== undefined ? { loyaltyEarnsPerDay: u.perDay } : {}),
        })
        .where(and(eq(restaurants.id, u.id), eq(restaurants.organizationId, admin.organizationId)));
    }
  });
  // Solo para el log: cuántas sucursales quedaron con puntos.
  const on = updates.filter((u) => (u.points ?? 0) > 0).map((u) => u.id);
  logger.info("loyalty.points_configured", { organizationId: admin.organizationId, branchesOn: on.length });
  revalidatePath("/admin/points", "layout");
  return { ok: true, message: "Guardado. Las tablets lo toman en cerca de un minuto." };
}
