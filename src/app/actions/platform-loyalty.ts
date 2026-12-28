"use server";

import { and, eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { loyaltyRewards, organizations, restaurants } from "@/db/schema";
import type { ActionState } from "@/lib/action-state";
import { requirePlatformAdmin } from "@/lib/auth";
import { isUuid } from "@/lib/ids";
import { logger } from "@/lib/logger";
import { PosError, testPosConnection } from "@/lib/loyalty-pos";
import type { EarnMode } from "@/lib/loyalty-rate";
import { z } from "zod";
import { createAgentPairCode } from "@/lib/pos-agent";
import { resetOrganizationLoyalty } from "@/lib/loyalty-reset";
import { MAX_EARNS_PER_DAY } from "@/lib/loyalty";

/**
 * Configuración de puntos que solo hace el equipo de Cuéntanos (Administración → Clientes): cómo
 * gana puntos cada sucursal (fijos, mesero o SoftRestaurant) y la conexión con SoftRestaurant.
 * El restaurante solo elige la tasa, las veces por día y si se puede dividir la cuenta.
 */

/** La sucursal a configurar, solo si quien llama es administrador de la plataforma. */
async function platformBranch(restaurantId: string) {
  const me = await requirePlatformAdmin();
  if (!isUuid(restaurantId)) return null;
  const [r] = await db
    .select({
      id: restaurants.id,
      organizationId: restaurants.organizationId,
      posApiKey: restaurants.posApiKey,
      agent: restaurants.posAgentTokenHash,
    })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId));
  return r ? { me, r } : null;
}

function refresh(organizationId: string) {
  revalidatePath(`/plataforma/clientes/${organizationId}`);
  revalidatePath("/admin/points", "layout");
}

const MODES: readonly EarnMode[] = ["FIXED", "WAITER", "POS"];

export async function setEarnModeAction(restaurantId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const found = await platformBranch(restaurantId);
  if (!found) return { error: "Sucursal no encontrada." };
  const mode = String(fd.get("mode") ?? "") as EarnMode;
  if (!MODES.includes(mode)) return { error: "Elige cómo se ganan los puntos." };
  if (mode === "POS" && !found.r.posApiKey && !found.r.agent) {
    return { error: "Para dar puntos desde SoftRestaurant, primero instala el conector o conecta Yo Controlo (abajo)." };
  }
  await db.update(restaurants).set({ loyaltyEarnMode: mode }).where(eq(restaurants.id, restaurantId));
  logger.info("platform.loyalty_mode", { by: found.me.id, restaurantId, mode });
  refresh(found.r.organizationId);
  return { ok: true, message: "Guardado. Las tablets lo toman en cerca de un minuto." };
}

/**
 * Conecta una sucursal con Yo Controlo (modo SoftRestaurant): guarda la dirección y la llave de
 * solo lectura y prueba que respondan. Sin llave nueva, se conserva la que ya tenía.
 */
export async function savePosConnectionAction(restaurantId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const found = await platformBranch(restaurantId);
  if (!found) return { error: "Sucursal no encontrada." };
  const url = String(fd.get("url") ?? "")
    .trim()
    .replace(/\/+$/, "");
  const newKey = String(fd.get("key") ?? "").trim();
  if (!/^https?:\/\/[^\s/]+[^\s]*$/i.test(url) || url.length > 300)
    return { error: "Escribe la dirección de Yo Controlo (https://…/api)." };
  if (newKey && (newKey.length < 16 || newKey.length > 200 || /\s/.test(newKey)))
    return { error: "La llave no parece correcta: cópiala completa." };
  const key = newKey || found.r.posApiKey;
  if (!key) return { error: "Pega la llave que generaste en Yo Controlo." };
  try {
    await testPosConnection({ url, key });
  } catch (e) {
    return { error: e instanceof PosError ? e.message : "No se pudo probar la conexión con Yo Controlo." };
  }
  await db
    .update(restaurants)
    .set({ posApiUrl: url, posApiKey: key, posCheckedAt: new Date(), posLastError: null })
    .where(eq(restaurants.id, restaurantId));
  logger.info("loyalty.pos_connected", { by: found.me.id, restaurantId });
  refresh(found.r.organizationId);
  return { ok: true, message: "Conectada con Yo Controlo. Ya puedes elegir «desde SoftRestaurant» arriba." };
}

/** Quita la conexión con Yo Controlo. Si la sucursal daba puntos desde SoftRestaurant, pasa a puntos fijos. */
export async function disconnectPosAction(restaurantId: string) {
  const found = await platformBranch(restaurantId);
  if (!found) return;
  await db
    .update(restaurants)
    .set({
      posApiUrl: null,
      posApiKey: null,
      posLastError: null,
      loyaltyEarnMode: sql`case when ${restaurants.loyaltyEarnMode} = 'POS' and ${restaurants.posAgentTokenHash} is null then 'FIXED'::loyalty_earn_mode else ${restaurants.loyaltyEarnMode} end`,
    })
    .where(eq(restaurants.id, restaurantId));
  logger.info("loyalty.pos_disconnected", { by: found.me.id, restaurantId });
  refresh(found.r.organizationId);
}

/** Código de 6 dígitos para instalar el conector directo de SoftRestaurant en esa sucursal. */
export async function createSrAgentCodeAction(restaurantId: string) {
  const found = await platformBranch(restaurantId);
  if (!found) return { error: "Sucursal no encontrada." };
  const { code, expiresAt } = await createAgentPairCode(restaurantId, found.r.organizationId);
  logger.info("pos_agent.code_created", { by: found.me.id, restaurantId });
  return { code, expiresAt: expiresAt.toISOString() };
}

/** Quita el conector directo: su llave deja de servir. Si la sucursal no tiene Yo Controlo, pasa a puntos fijos. */
export async function disconnectSrAgentAction(restaurantId: string) {
  const found = await platformBranch(restaurantId);
  if (!found) return;
  await db
    .update(restaurants)
    .set({
      posAgentTokenHash: null,
      posAgentPairCodeHash: null,
      posAgentPairExpiresAt: null,
      loyaltyEarnMode: sql`case when ${restaurants.loyaltyEarnMode} = 'POS' and ${restaurants.posApiKey} is null then 'FIXED'::loyalty_earn_mode else ${restaurants.loyaltyEarnMode} end`,
    })
    .where(eq(restaurants.id, restaurantId));
  logger.info("pos_agent.disconnected", { by: found.me.id, restaurantId });
  refresh(found.r.organizationId);
}

const rulesSchema = z.object({
  basis: z.enum(["SPEND", "PERSONS"]),
  personPoints: z.coerce.number().int().min(1, "Al menos 1 punto por persona").max(1000),
  personProduct: z
    .string()
    .trim()
    .max(60, "Máximo 60 letras")
    .transform((v) => v || null),
  personShare: z.enum(["HOST", "EACH"]),
  nightFromHour: z
    .string()
    .trim()
    .transform((v, ctx) => {
      if (v === "") return null;
      const h = Number(v);
      if (!Number.isInteger(h) || h < 0 || h > 23) {
        ctx.addIssue({ code: "custom", message: "La hora va de 0 a 23" });
        return z.NEVER;
      }
      return h;
    }),
  nightEarnPercent: z.coerce.number().int().min(1).max(100),
  nightRedeemPercent: z.coerce.number().int().min(1).max(100),
  // Opcional: sin el campo, se queda como está.
  earnsPerDay: z.preprocess(
    (v) => (v === undefined || v === "" ? undefined : v),
    z.coerce
      .number()
      .int("Usa números enteros")
      .min(1, "Al menos 1 vez por día")
      .max(MAX_EARNS_PER_DAY, `Máximo ${MAX_EARNS_PER_DAY} veces por día`)
      .optional(),
  ),
  rules: z
    .string()
    .max(2000, "Máximo 2000 letras")
    .transform((v) => v.trim() || null),
});

/**
 * Reglas de puntos de una sucursal que solo configura el equipo de Cuéntanos: por persona (qué
 * producto cuenta una persona y a quién van los puntos), horario de noche y reglas propias para
 * "Reglas del juego".
 */
export async function savePointsRulesAction(restaurantId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const found = await platformBranch(restaurantId);
  if (!found) return { error: "Sucursal no encontrada." };
  const parsed = rulesSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Revisa los datos." };
  const v = parsed.data;
  await db
    .update(restaurants)
    .set({
      loyaltyPosBasis: v.basis,
      loyaltyPersonPoints: v.personPoints,
      loyaltyPersonProduct: v.personProduct,
      loyaltyPersonShare: v.personShare,
      loyaltyNightFromHour: v.nightFromHour,
      loyaltyNightEarnPercent: v.nightEarnPercent,
      loyaltyNightRedeemPercent: v.nightRedeemPercent,
      ...(v.earnsPerDay !== undefined ? { loyaltyEarnsPerDay: v.earnsPerDay } : {}),
      loyaltyRules: v.rules,
    })
    .where(eq(restaurants.id, restaurantId));
  logger.info("platform.loyalty_rules", { by: found.me.id, restaurantId, basis: v.basis });
  refresh(found.r.organizationId);
  return { ok: true, message: "Guardado." };
}

const clientRewardSchema = z.object({
  name: z.string().trim().min(2, "Escribe el nombre del premio").max(80),
  description: z.string().trim().max(200).default(""),
  pointsCost: z.coerce.number().int("Usa números enteros").min(1, "Debe costar al menos 1 punto").max(1_000_000),
});

/** El equipo de Cuéntanos agrega un premio al catálogo de un cliente (lo mismo que hace su administrador). */
export async function addClientRewardAction(organizationId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const me = await requirePlatformAdmin();
  if (!isUuid(organizationId)) return { error: "Cliente no encontrado." };
  const parsed = clientRewardSchema.safeParse(Object.fromEntries(fd));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Revisa los datos." };
  const [org] = await db.select({ id: organizations.id }).from(organizations).where(eq(organizations.id, organizationId));
  if (!org) return { error: "Cliente no encontrado." };
  await db.insert(loyaltyRewards).values({ ...parsed.data, organizationId });
  logger.info("platform.reward_created", { by: me.id, organizationId });
  refresh(organizationId);
  return { ok: true, message: "Premio agregado." };
}

/** Activa o desactiva un premio de un cliente (no se borran: los canjes pasados lo nombran). */
export async function setClientRewardActiveAction(organizationId: string, rewardId: string, active: boolean) {
  await requirePlatformAdmin();
  if (!isUuid(organizationId) || !isUuid(rewardId)) return;
  await db
    .update(loyaltyRewards)
    .set({ active, updatedAt: new Date() })
    .where(and(eq(loyaltyRewards.id, rewardId), eq(loyaltyRewards.organizationId, organizationId)));
  refresh(organizationId);
}

/**
 * Borra todos los puntos de un cliente (saldos, movimientos, tickets, cuentas de SoftRestaurant y
 * códigos). Para cuentas de prueba. Hay que escribir el nombre exacto del cliente para confirmar.
 */
export async function resetClientPointsAction(organizationId: string, _prev: ActionState, fd: FormData): Promise<ActionState> {
  const me = await requirePlatformAdmin();
  if (!isUuid(organizationId)) return { error: "Cliente no encontrado." };
  const [org] = await db
    .select({ id: organizations.id, name: organizations.name })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  if (!org) return { error: "Cliente no encontrado." };
  const typed = String(fd.get("confirmName") ?? "").trim();
  if (typed !== org.name.trim()) return { error: `Para confirmar, escribe el nombre exacto del cliente: ${org.name}` };
  const counts = await resetOrganizationLoyalty(organizationId);
  logger.info("platform.loyalty_reset", { by: me.id, organizationId, ...counts });
  refresh(organizationId);
  return {
    ok: true,
    message: `Listo: se borraron ${counts.transactions} movimientos de puntos, ${counts.receipts} tickets y ${counts.posChecks} cuentas de SoftRestaurant. Todos los saldos quedaron en cero.`,
  };
}
