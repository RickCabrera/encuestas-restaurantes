import "server-only";
import { and, eq, gt, gte, ilike, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { posChecks, posOpenTables, restaurants } from "@/db/schema";
import { randomToken, sha256, sixDigitCode } from "./crypto";
import { logger } from "./logger";
import type { PosTableData } from "./loyalty-pos";

/**
 * Conector directo con SoftRestaurant. Un script en la PC del restaurante (public/sr/, ver
 * docs/CONECTOR-SOFTRESTAURANT.md) lee SoftRestaurant con un usuario de solo lectura y manda cada
 * minuto las cuentas cobradas o canceladas de las últimas horas y las mesas abiertas. Es la misma
 * información que se le pide a Yo Controlo, para quien no lo tiene.
 */

/** Minutos que sirve el código para instalar el conector. */
const PAIR_CODE_MINUTES = 30;
/** Cuentas por envío (el conector manda las de ~36 h; un restaurante no se acerca). */
export const MAX_CHECKS_PER_SYNC = 3000;

export class PosAgentError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

/** Genera el código de 6 dígitos para instalar el conector en esa sucursal. */
export async function createAgentPairCode(restaurantId: string, organizationId: string) {
  const code = sixDigitCode();
  const expiresAt = new Date(Date.now() + PAIR_CODE_MINUTES * 60_000);
  await db
    .update(restaurants)
    .set({ posAgentPairCodeHash: sha256(`sr:${code}`), posAgentPairExpiresAt: expiresAt })
    .where(and(eq(restaurants.id, restaurantId), eq(restaurants.organizationId, organizationId)));
  return { code, expiresAt };
}

/** El script cambia el código por su llave. Una llave nueva reemplaza a la anterior. */
export async function pairAgent(code: string) {
  if (!/^\d{6}$/.test(code)) throw new PosAgentError("Escribe los 6 dígitos del código.");
  const [r] = await db
    .select({ id: restaurants.id, name: restaurants.name })
    .from(restaurants)
    .where(and(eq(restaurants.posAgentPairCodeHash, sha256(`sr:${code}`)), gt(restaurants.posAgentPairExpiresAt, new Date())));
  if (!r) throw new PosAgentError("Código incorrecto o vencido. Genera uno nuevo en Cuéntanos.", 404);
  const token = `csr_${randomToken()}`;
  await db
    .update(restaurants)
    .set({
      posAgentTokenHash: sha256(token),
      posAgentPairCodeHash: null,
      posAgentPairExpiresAt: null,
      posAgentSeenAt: new Date(),
      posLastError: null,
    })
    .where(eq(restaurants.id, r.id));
  logger.info("pos_agent.paired", { restaurantId: r.id });
  return { token, restaurantId: r.id, restaurantName: r.name };
}

export async function restaurantForAgentToken(token: string | null) {
  if (!token || !token.startsWith("csr_") || token.length > 200) return null;
  const [r] = await db
    .select({ id: restaurants.id, name: restaurants.name })
    .from(restaurants)
    .where(eq(restaurants.posAgentTokenHash, sha256(token)));
  return r ?? null;
}

const money = z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/)]).transform((v) => Math.round(Number(v) * 100));
const isoDate = z.string().refine((v) => Number.isFinite(Date.parse(v)), "fecha inválida");
const text = (max: number) => z.union([z.string(), z.number()]).transform((v) => String(v).trim().slice(0, max));

export const syncSchema = z.object({
  agent: z
    .object({
      version: text(40).nullable().optional(),
      srVersion: text(60).nullable().optional(),
      server: text(120).nullable().optional(),
      database: text(120).nullable().optional(),
      host: text(120).nullable().optional(),
      auth: text(40).nullable().optional(),
      error: text(500).nullable().optional(),
    })
    .partial()
    .optional(),
  capturedAt: isoDate,
  checks: z
    .array(
      z.object({
        key: text(60),
        folio: text(40),
        mesa: text(100).nullable().optional(),
        abiertoAt: isoDate,
        cerradoAt: isoDate.nullable().optional(),
        comensales: z.number().int().min(0).max(999).nullable().optional(),
        total: money,
        propina: money.optional(),
        cancelado: z.boolean().optional(),
        pagos: z
          .array(z.object({ forma: text(60), monto: money }))
          .max(50)
          .optional(),
        // Conector 1.1+: productos de la cuenta (para contar personas por producto y cortesías).
        partidas: z
          .array(
            z.object({
              clave: text(40).nullable().optional(),
              nombre: text(120).nullable().optional(),
              cantidad: z.union([z.number(), z.string().regex(/^-?\d+(\.\d+)?$/)]).transform(Number),
              importe: money,
            }),
          )
          .max(200)
          .optional(),
      }),
    )
    .max(MAX_CHECKS_PER_SYNC),
  open: z
    .array(
      z.object({
        mesa: text(100).nullable().optional(),
        folio: text(40).nullable().optional(),
        abiertoAt: isoDate,
        total: money,
      }),
    )
    .max(500)
    .optional(),
});

export type SyncInput = z.infer<typeof syncSchema>;

const cents = (c: number) => (c / 100).toFixed(2);

/** Guarda lo que mandó el conector: upsert de cuentas por folio de ticket y la foto de las mesas. */
export async function ingestAgentSync(restaurantId: string, input: SyncInput) {
  const now = new Date();
  await db.transaction(async (tx) => {
    for (let i = 0; i < input.checks.length; i += 500) {
      const batch = input.checks.slice(i, i + 500).map((c) => ({
        restaurantId,
        checkKey: c.key,
        folio: c.folio,
        mesa: c.mesa ?? null,
        openedAt: new Date(c.abiertoAt),
        closedAt: c.cerradoAt ? new Date(c.cerradoAt) : null,
        guests: c.comensales ?? null,
        totalCents: c.total,
        tipCents: c.propina ?? 0,
        cancelled: c.cancelado ?? false,
        payments: (c.pagos ?? []).map((p) => ({ forma: p.forma, monto: cents(p.monto) })),
        // Un conector viejo no manda productos: null (no "sin productos").
        lines: c.partidas
          ? c.partidas.map((l) => ({
              clave: l.clave ?? null,
              nombre: l.nombre ?? l.clave ?? "",
              cantidad: l.cantidad,
              importeCents: l.importe,
            }))
          : null,
        updatedAt: now,
      }));
      if (batch.length === 0) continue;
      await tx
        .insert(posChecks)
        .values(batch)
        .onConflictDoUpdate({
          target: [posChecks.restaurantId, posChecks.checkKey],
          set: {
            folio: sql`excluded.folio`,
            mesa: sql`excluded.mesa`,
            openedAt: sql`excluded.opened_at`,
            closedAt: sql`excluded.closed_at`,
            guests: sql`excluded.guests`,
            totalCents: sql`excluded.total_cents`,
            tipCents: sql`excluded.tip_cents`,
            cancelled: sql`excluded.cancelled`,
            payments: sql`excluded.payments`,
            lines: sql`excluded.lines`,
            updatedAt: sql`excluded.updated_at`,
          },
        });
    }
    const tables = (input.open ?? []).map((o) => ({
      mesa: o.mesa ?? null,
      folio: o.folio ?? null,
      abiertoAt: new Date(o.abiertoAt).toISOString(),
      total: cents(o.total),
    }));
    await tx
      .insert(posOpenTables)
      .values({ restaurantId, capturedAt: new Date(input.capturedAt), tables })
      .onConflictDoUpdate({ target: posOpenTables.restaurantId, set: { capturedAt: new Date(input.capturedAt), tables } });
    await tx
      .update(restaurants)
      .set({ posAgentSeenAt: now, posAgentInfo: { ...(input.agent ?? {}), checks: input.checks.length, open: tables.length } })
      .where(eq(restaurants.id, restaurantId));
  });
  // Se guardan 45 días de cuentas: alcanza para cualquier pendiente (que vence a las 24 h).
  if (Math.random() < 0.02) {
    await db
      .delete(posChecks)
      .where(and(eq(posChecks.restaurantId, restaurantId), lte(posChecks.updatedAt, new Date(now.getTime() - 45 * 86_400_000))));
  }
  return { checks: input.checks.length, open: (input.open ?? []).length };
}

/** Lo mismo que contesta Yo Controlo, pero desde lo que mandó el conector directo. */
export async function localTableChecks(
  restaurantId: string,
  q: { mesa: string; desde: Date; hasta: Date },
): Promise<PosTableData> {
  const buscada = q.mesa
    .trim()
    .replace(/^mesa\s*/i, "")
    .replace(/^0+(?=\d)/, "");
  const like = `%${buscada.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const rows = await db
    .select()
    .from(posChecks)
    .where(
      and(
        eq(posChecks.restaurantId, restaurantId),
        gte(posChecks.closedAt, q.desde),
        lte(posChecks.closedAt, q.hasta),
        ilike(posChecks.mesa, like),
      ),
    )
    .limit(200);
  const [snap] = await db
    .select()
    .from(posOpenTables)
    .where(inArray(posOpenTables.restaurantId, [restaurantId]));
  // Una foto de hace más de 10 minutos ya no dice qué sigue abierto: el conector dejó de mandar.
  const fresh = snap && Date.now() - snap.capturedAt.getTime() < 10 * 60_000;
  return {
    cuentas: rows.map((c) => ({
      folio: c.folio,
      mesa: c.mesa,
      abiertoAt: c.openedAt.toISOString(),
      cerradoAt: c.closedAt?.toISOString() ?? null,
      comensales: c.guests,
      total: cents(c.totalCents),
      cancelado: c.cancelled,
      pagos: c.payments,
      partidas: c.lines ?? undefined,
    })),
    abiertas: fresh ? snap.tables.filter((t) => (t.mesa ?? "").toLowerCase().includes(buscada.toLowerCase())) : [],
  };
}
