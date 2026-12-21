"use server";

import { eq, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { db } from "@/db";
import { restaurants } from "@/db/schema";
import type { ActionState } from "@/lib/action-state";
import { requirePlatformAdmin } from "@/lib/auth";
import { isUuid } from "@/lib/ids";
import { logger } from "@/lib/logger";
import { PosError, testPosConnection } from "@/lib/loyalty-pos";
import type { EarnMode } from "@/lib/loyalty-rate";
import { createAgentPairCode } from "@/lib/pos-agent";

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
