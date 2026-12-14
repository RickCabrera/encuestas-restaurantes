import "server-only";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db } from "@/db";
import { loyaltyTrustedDevices } from "@/db/schema";
import { randomToken, sha256 } from "./crypto";
import { logger } from "./logger";

/**
 * Celular de confianza (sesión larga) del programa de puntos.
 *
 * El primer código de WhatsApp se pide como siempre. Cuando el comensal lo confirma desde su propio
 * celular (encuesta por QR), el servidor le deja una cookie HttpOnly con un token aleatorio. Mientras
 * ese token siga vigente, al pedir puntos con ese mismo número en ese mismo navegador ya no se manda
 * WhatsApp (no se paga el mensaje). Cada uso alarga la vigencia otros TRUSTED_DAYS días.
 *
 * Nunca se usa en la tablet del restaurante: la comparten muchas personas.
 */

export const TRUSTED_COOKIE = "cuentanos_celular";
export const TRUSTED_DAYS = 90;
const TRUSTED_MS = TRUSTED_DAYS * 24 * 3600 * 1000;
/** Solo las rutas del código la necesitan. */
export const TRUSTED_COOKIE_PATH = "/api/loyalty";

/** Un token válido tiene 43 caracteres base64url (32 bytes). Cualquier otra cosa se ignora. */
function validToken(token: string | null | undefined): token is string {
  return !!token && /^[A-Za-z0-9_-]{43}$/.test(token);
}

/** Lee la cookie del encabezado (funciona con Request normal, también en pruebas). */
export function trustedTokenFromRequest(req: Request): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === TRUSTED_COOKIE) {
      const value = rest.join("=");
      return validToken(value) ? value : null;
    }
  }
  return null;
}

export function trustedCookie(token: string) {
  return {
    name: TRUSTED_COOKIE,
    value: token,
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    path: TRUSTED_COOKIE_PATH,
    maxAge: TRUSTED_DAYS * 24 * 3600,
  };
}

/**
 * ¿Este navegador ya confirmó este número en esta cadena? Si sí, alarga la vigencia.
 */
export async function isTrustedDevice(token: string | null | undefined, organizationId: string, phone: string) {
  if (!validToken(token)) return false;
  const now = new Date();
  const rows = await db
    .update(loyaltyTrustedDevices)
    .set({ lastUsedAt: now, expiresAt: new Date(now.getTime() + TRUSTED_MS) })
    .where(
      and(
        eq(loyaltyTrustedDevices.tokenHash, sha256(token)),
        eq(loyaltyTrustedDevices.organizationId, organizationId),
        eq(loyaltyTrustedDevices.phone, phone),
        isNull(loyaltyTrustedDevices.revokedAt),
        gt(loyaltyTrustedDevices.expiresAt, now),
      ),
    )
    .returning({ id: loyaltyTrustedDevices.id });
  return rows.length === 1;
}

/**
 * Recuerda este navegador para este número después de un código verificado. Reusa el token que ya
 * tenga el navegador (así un mismo celular puede guardar varios números) o crea uno nuevo.
 * Devuelve el token para guardarlo en la cookie.
 */
export async function trustDevice(existing: string | null | undefined, organizationId: string, phone: string) {
  const token = validToken(existing) ? existing : randomToken(32);
  const expiresAt = new Date(Date.now() + TRUSTED_MS);
  await db
    .insert(loyaltyTrustedDevices)
    .values({ organizationId, phone, tokenHash: sha256(token), expiresAt })
    .onConflictDoUpdate({
      target: [loyaltyTrustedDevices.tokenHash, loyaltyTrustedDevices.organizationId, loyaltyTrustedDevices.phone],
      set: { expiresAt, revokedAt: null },
    });
  logger.info("loyalty.device_trusted", { organizationId });
  return token;
}
