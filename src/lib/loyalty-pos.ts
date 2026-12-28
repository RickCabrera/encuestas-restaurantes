import "server-only";
import { and, asc, eq, inArray, lte, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  loyaltyPointFractions,
  loyaltyPosClaims,
  loyaltyReceipts,
  organizations,
  type PosBasis,
  type PosLine,
  restaurants,
} from "@/db/schema";
import { hourInTz } from "./loyalty-night";
import { earnForResponse } from "./loyalty";
import { pointsForSpend } from "./loyalty-rate";
import { logger } from "./logger";
import { localTableChecks } from "./pos-agent";

/**
 * Puntos por consumo desde SoftRestaurant (modo POS).
 *
 * El comensal deja su celular en la encuesta (tablet o QR de la mesa) y queda un "pendiente" con su
 * mesa y la hora (loyalty_pos_claims). Cuando SoftRestaurant cobra la cuenta de esa mesa, Yo Controlo
 * la recibe de su agente y aquí se lee: el total, en cuántas cuentas se dividió, cuántos pagos y
 * cuántos comensales. El consumo se reparte en partes iguales entre las personas de la mesa y cada
 * celular que dejó su número gana los puntos de su parte (como máximo tantos celulares como partes).
 *
 * Contrato con Yo Controlo (panel-one, `GET /integraciones/cuentanos/cuentas`, llave `X-Cuentanos-Key`):
 *   { cuentas: PosCheck[], abiertas: PosOpen[] }
 */

export type PosCheck = {
  folio: string;
  mesa: string | null;
  abiertoAt: string;
  cerradoAt: string | null;
  comensales: number | null;
  total: string;
  cancelado: boolean;
  pagos: { forma: string; monto: string }[];
  /** Solo el conector directo 1.1+: los productos de la cuenta. Yo Controlo no los manda. */
  partidas?: PosLine[];
};
export type PosOpen = { mesa: string | null; folio: string | null; abiertoAt: string; total: string };
export type PosTableData = { cuentas: PosCheck[]; abiertas: PosOpen[] };

/** La cuenta pudo cobrarse un rato ANTES de que el comensal contestara (pagó y luego hizo la encuesta). */
const CLOSED_BEFORE_TOLERANCE_MS = 90 * 60_000;
/** O se abrió poco después (la tablet adelantada o la cuenta se reabrió). */
const OPENED_AFTER_TOLERANCE_MS = 15 * 60_000;
/** Hasta cuándo se espera a que la cuenta se cobre. Después el pendiente vence sin puntos. */
export const POS_CLAIM_MAX_AGE_MS = 24 * 3600_000;
/** Si a las 6 h sigue abierta una parte de la mesa, se reparte con lo ya cobrado. */
const WAIT_OPEN_PART_MS = 6 * 3600_000;
const FETCH_TIMEOUT_MS = 10_000;

/** "Mesa 05" → "5"; "15-A" → "15"; "Terraza 3-b" → "terraza3". Para comparar la mesa de la encuesta con la de SR. */
export function tableKey(raw: string | null | undefined): string {
  if (!raw) return "";
  let t = raw
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\bmesa\b/g, "")
    .replace(/\s+/g, "");
  // Cuenta dividida en SR: "15-A", "15-B", "15-1"…
  t = t.replace(/-[a-z0-9]{1,2}$/, "");
  t = t.replace(/^0+(?=\d)/, "");
  return t;
}

const money = (s: string | number | null | undefined) => Math.round(Number(s ?? 0) * 100) || 0;

export class PosError extends Error {}

/** Consulta a Yo Controlo las cuentas de una mesa en un rango de horas. */
export async function fetchTableChecks(
  conn: { url: string; key: string },
  q: { mesa: string; desde: Date; hasta: Date },
): Promise<PosTableData> {
  const base = conn.url.replace(/\/+$/, "");
  const url = `${base}/integraciones/cuentanos/cuentas?${new URLSearchParams({
    mesa: q.mesa,
    desde: q.desde.toISOString(),
    hasta: q.hasta.toISOString(),
  })}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: { "X-Cuentanos-Key": conn.key, Accept: "application/json" },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      cache: "no-store",
    });
  } catch (e) {
    throw new PosError(
      `No se pudo conectar con Yo Controlo (${(e as Error).name === "TimeoutError" ? "tardó demasiado" : "sin conexión"})`,
    );
  }
  if (res.status === 401 || res.status === 403) throw new PosError("Yo Controlo no reconoce la llave de esta sucursal");
  if (!res.ok) throw new PosError(`Yo Controlo respondió ${res.status}`);
  const body = (await res.json().catch(() => null)) as Partial<PosTableData> | null;
  if (!body || !Array.isArray(body.cuentas)) throw new PosError("Yo Controlo contestó algo que no se entiende");
  return { cuentas: body.cuentas, abiertas: Array.isArray(body.abiertas) ? body.abiertas : [] };
}

/** Prueba la conexión (desde el panel, al guardarla). */
export async function testPosConnection(conn: { url: string; key: string }) {
  const now = new Date();
  await fetchTableChecks(conn, { mesa: "1", desde: new Date(now.getTime() - 3600_000), hasta: now });
}

export type PosGroup = {
  ref: string;
  folios: string[];
  totalCents: number;
  /** Personas entre las que se reparte. */
  parts: number;
  shareCents: number;
  checks: PosCheck[];
};

/**
 * La "visita" de la mesa que corresponde a una encuesta: las cuentas cobradas (no canceladas) de esa
 * mesa, incluidas sus divisiones (15, 15-A, 15-B), que estaban abiertas alrededor de la hora en que
 * se contestó. `waitFor`: hay una parte de la mesa todavía abierta (esperar a que se cobre).
 */
export function matchVisit(
  data: PosTableData,
  tableRef: string,
  submittedAt: Date,
  now = new Date(),
): { group: PosGroup | null; waitFor: boolean } {
  const key = tableKey(tableRef);
  const t = submittedAt.getTime();
  const closed = data.cuentas.filter((c) => {
    if (c.cancelado || !c.cerradoAt || tableKey(c.mesa) !== key) return false;
    const opened = Date.parse(c.abiertoAt);
    const closedAt = Date.parse(c.cerradoAt);
    return opened <= t + OPENED_AFTER_TOLERANCE_MS && closedAt >= t - CLOSED_BEFORE_TOLERANCE_MS && money(c.total) > 0;
  });
  const openSameVisit = data.abiertas.some(
    (o) => tableKey(o.mesa) === key && Date.parse(o.abiertoAt) <= t + OPENED_AFTER_TOLERANCE_MS,
  );
  const waitFor = openSameVisit && now.getTime() - t < WAIT_OPEN_PART_MS;
  if (closed.length === 0 || waitFor) return { group: null, waitFor: openSameVisit };

  // Si la mesa se ocupó dos veces en el rango, se queda la visita más cercana a la encuesta:
  // las cuentas que se abrieron dentro de 20 min de la que contiene la hora de la encuesta.
  const containing =
    closed.find((c) => Date.parse(c.abiertoAt) <= t && Date.parse(c.cerradoAt!) >= t) ??
    [...closed].sort((a, b) => Math.abs(Date.parse(a.cerradoAt!) - t) - Math.abs(Date.parse(b.cerradoAt!) - t))[0];
  const anchor = Date.parse(containing.abiertoAt);
  const checks = closed
    .filter((c) => Math.abs(Date.parse(c.abiertoAt) - anchor) <= 20 * 60_000)
    .sort((a, b) => a.folio.localeCompare(b.folio, "es", { numeric: true }));
  const totalCents = checks.reduce((s, c) => s + money(c.total), 0);
  const people = checks.reduce((s, c) => s + Math.max(1, Number(c.comensales) || 1), 0);
  const payments = checks.reduce((s, c) => s + Math.max(1, c.pagos?.length ?? 0), 0);
  const parts = Math.max(1, people, checks.length, payments);
  const folios = checks.map((c) => c.folio);
  return {
    group: { ref: folios.join("+"), folios, totalCents, parts, shareCents: Math.floor(totalCents / parts), checks },
    waitFor: false,
  };
}

const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export type PersonsRule = {
  /** Puntos por persona. */
  personPoints: number;
  /** Texto del nombre del producto que cuenta una persona (BUFFET). Vacío: los comensales. */
  product: string | null;
  /** Desde esta hora local rige el horario de noche (null: no hay). */
  nightFromHour: number | null;
  /** % de los puntos que da cada persona de noche (50 = medio punto). */
  nightPercent: number;
};

export type PersonsCount = {
  persons: number;
  /** Productos de persona cobrados en $0 (cortesía, cumpleañero): no cuentan. */
  free: number;
  /** De dónde salió: los productos de la cuenta o los comensales que capturó el mesero. */
  source: "products" | "guests";
  night: boolean;
  /** Puntos en décimas (medio punto = 5). */
  tenths: number;
};

/**
 * Personas de una visita y los puntos que dan. Con producto configurado (p. ej. BUFFET) y los
 * productos de la cuenta a la mano (conector directo 1.1+), cada uno cobrado es una persona y el que
 * se cobró en $0 (el cumpleañero, una cortesía) no cuenta: así no aplica con otras promociones. Si
 * no hay productos (Yo Controlo o un conector viejo), se usan los comensales que capturó el mesero.
 * De noche (cobrada desde `nightFromHour`) cada persona da `nightPercent` % de sus puntos.
 */
export function personsForVisit(group: PosGroup, rule: PersonsRule): PersonsCount {
  const want = rule.product ? fold(rule.product) : "";
  const withLines = !!want && group.checks.every((c) => Array.isArray(c.partidas));
  let persons = 0;
  let free = 0;
  if (withLines) {
    for (const c of group.checks)
      for (const l of c.partidas ?? []) {
        if (!fold(l.nombre ?? "").includes(want)) continue;
        const qty = Math.max(0, Math.round(Number(l.cantidad) || 0));
        if (l.importeCents > 0) persons += qty;
        else free += qty;
      }
  } else {
    persons = group.checks.reduce((sum, c) => sum + Math.max(1, Number(c.comensales) || 1), 0);
  }
  const closedAt = Math.max(...group.checks.map((c) => Date.parse(c.cerradoAt ?? c.abiertoAt)));
  const night = rule.nightFromHour !== null && hourInTz(new Date(closedAt)) >= rule.nightFromHour;
  const percent = night ? rule.nightPercent : 100;
  return {
    persons,
    free,
    source: withLines ? "products" : "guests",
    night,
    tenths: Math.floor((persons * rule.personPoints * percent) / 10),
  };
}

/** "3", "1.5", "0.5" puntos. */
export const tenthsLabel = (t: number) => (t % 10 === 0 ? String(t / 10) : (t / 10).toFixed(1));

/** Siguiente revisión: 2, 4, 8… hasta cada 15 minutos. */
function backoff(attempts: number) {
  return Math.min(15, 2 ** Math.min(attempts + 1, 4)) * 60_000;
}

const lastRun = new Map<string, number>();

/**
 * Cuando el conector manda una mesa recién cobrada, sus pendientes se revisan ya (sin esperar el
 * siguiente intento, que con una mesa larga puede tardar hasta 15 min) y la revisión de la sucursal
 * corre en este envío.
 */
export async function wakeClaimsForClosedTables(restaurantId: string, mesas: (string | null | undefined)[]) {
  const keys = new Set(mesas.map(tableKey).filter(Boolean));
  if (!keys.size) return 0;
  const pending = await db
    .select({ id: loyaltyPosClaims.id, tableRef: loyaltyPosClaims.tableRef })
    .from(loyaltyPosClaims)
    .where(and(eq(loyaltyPosClaims.restaurantId, restaurantId), eq(loyaltyPosClaims.status, "PENDING")));
  const ids = pending.filter((c) => keys.has(tableKey(c.tableRef))).map((c) => c.id);
  if (!ids.length) return 0;
  await db.update(loyaltyPosClaims).set({ nextCheckAt: new Date() }).where(inArray(loyaltyPosClaims.id, ids));
  lastRun.delete(restaurantId);
  return ids.length;
}

const RUN_EVERY_MS = 60_000;

/**
 * Revisa los pendientes de una sucursal, como mucho una vez por minuto por proceso. Lo llaman la
 * tablet al pedir su configuración, el envío de encuestas y el panel (en segundo plano con after()).
 */
export async function maybeResolvePosClaims(restaurantId: string) {
  const now = Date.now();
  if (now - (lastRun.get(restaurantId) ?? 0) < RUN_EVERY_MS) return;
  lastRun.set(restaurantId, now);
  try {
    await resolvePosClaims(restaurantId);
  } catch (e) {
    logger.error("loyalty.pos_resolve_failed", { restaurantId, message: (e as Error).message });
  }
}

/** Acredita los pendientes de la sucursal cuyas cuentas ya se cobraron. Devuelve cuántos se resolvieron. */
export async function resolvePosClaims(restaurantId: string, opts: { now?: Date; fetcher?: typeof fetchTableChecks } = {}) {
  const now = opts.now ?? new Date();
  const [r] = await db
    .select({
      id: restaurants.id,
      organizationId: restaurants.organizationId,
      mode: restaurants.loyaltyEarnMode,
      url: restaurants.posApiUrl,
      key: restaurants.posApiKey,
      agent: restaurants.posAgentTokenHash,
      agentSeenAt: restaurants.posAgentSeenAt,
      pesos: restaurants.loyaltySpendPesos,
      points: restaurants.loyaltySpendPoints,
      earnsPerDay: restaurants.loyaltyEarnsPerDay,
      programOn: organizations.loyaltyEnabled,
      basis: restaurants.loyaltyPosBasis,
      personPoints: restaurants.loyaltyPersonPoints,
      personProduct: restaurants.loyaltyPersonProduct,
      personShare: restaurants.loyaltyPersonShare,
      nightFromHour: restaurants.loyaltyNightFromHour,
      nightPercent: restaurants.loyaltyNightEarnPercent,
    })
    .from(restaurants)
    .innerJoin(organizations, eq(organizations.id, restaurants.organizationId))
    .where(eq(restaurants.id, restaurantId));
  if (!r) return 0;
  // De dónde salen las cuentas: el conector directo (si está mandando datos) o Yo Controlo.
  const agentAlive = !!r.agent && !!r.agentSeenAt && now.getTime() - r.agentSeenAt.getTime() < 15 * 60_000;
  const remote = r.url && r.key ? { url: r.url, key: r.key } : null;
  if (!agentAlive && !remote && !r.agent) return 0;
  const read = (q: { mesa: string; desde: Date; hasta: Date }): Promise<PosTableData> => {
    if (opts.fetcher) return opts.fetcher(remote ?? { url: "", key: "" }, q);
    if (agentAlive || !remote) {
      if (!agentAlive) throw new PosError("El conector de SoftRestaurant no ha mandado datos en los últimos 15 minutos");
      return localTableChecks(r.id, q);
    }
    return fetchTableChecks(remote, q);
  };

  const due = await db
    .select()
    .from(loyaltyPosClaims)
    .where(
      and(
        eq(loyaltyPosClaims.restaurantId, restaurantId),
        eq(loyaltyPosClaims.status, "PENDING"),
        lte(loyaltyPosClaims.nextCheckAt, now),
      ),
    )
    .orderBy(asc(loyaltyPosClaims.submittedAt))
    .limit(100);
  if (due.length === 0) return 0;

  // Vencidos: más de 24 h sin que se cobrara una cuenta que coincida.
  const expired = due.filter((c) => now.getTime() - c.submittedAt.getTime() > POS_CLAIM_MAX_AGE_MS);
  if (expired.length) {
    await db
      .update(loyaltyPosClaims)
      .set({ status: "EXPIRED", resolvedAt: now, detail: "No se encontró la cuenta cobrada de la mesa en 24 h" })
      .where(
        inArray(
          loyaltyPosClaims.id,
          expired.map((c) => c.id),
        ),
      );
  }
  const live = due.filter((c) => !expired.includes(c));
  let resolved = expired.length;

  // Una consulta por mesa.
  const byTable = new Map<string, typeof live>();
  for (const c of live) {
    const k = tableKey(c.tableRef);
    byTable.set(k, [...(byTable.get(k) ?? []), c]);
  }
  for (const claims of byTable.values()) {
    const first = Math.min(...claims.map((c) => c.submittedAt.getTime()));
    let data: PosTableData;
    try {
      data = await read({ mesa: claims[0].tableRef, desde: new Date(first - 12 * 3600_000), hasta: now });
      await db.update(restaurants).set({ posCheckedAt: now, posLastError: null }).where(eq(restaurants.id, r.id));
    } catch (e) {
      const msg = (e as Error).message.slice(0, 200);
      await db.update(restaurants).set({ posCheckedAt: now, posLastError: msg }).where(eq(restaurants.id, r.id));
      await retryLater(claims, now);
      continue;
    }
    for (const claim of claims) {
      if (await resolveOne(r, claim, data, now)) resolved++;
    }
  }
  return resolved;
}

async function retryLater(claims: { id: string; attempts: number }[], now: Date) {
  for (const c of claims) {
    await db
      .update(loyaltyPosClaims)
      .set({ attempts: c.attempts + 1, nextCheckAt: new Date(now.getTime() + backoff(c.attempts)) })
      .where(eq(loyaltyPosClaims.id, c.id));
  }
}

type Restaurant = {
  id: string;
  organizationId: string;
  pesos: number;
  points: number;
  earnsPerDay: number;
  programOn: boolean;
  basis: PosBasis;
  personPoints: number;
  personProduct: string | null;
  personShare: "HOST" | "EACH";
  nightFromHour: number | null;
  nightPercent: number;
};

async function resolveOne(r: Restaurant, claim: typeof loyaltyPosClaims.$inferSelect, data: PosTableData, now: Date) {
  const { group } = matchVisit(data, claim.tableRef, claim.submittedAt, now);
  if (!group) {
    await retryLater([claim], now);
    return false;
  }
  return db.transaction(async (tx) => {
    // Un solo proceso reparte una misma cuenta a la vez.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`pos:${r.id}:${group.ref}`}, 0))`);
    const [fresh] = await tx.select().from(loyaltyPosClaims).where(eq(loyaltyPosClaims.id, claim.id)).for("update");
    if (!fresh || fresh.status !== "PENDING") return false;
    const finish = (status: "AWARDED" | "LIMIT" | "NO_MATCH", detail: string, extra: { points?: number } = {}) =>
      tx
        .update(loyaltyPosClaims)
        .set({
          status,
          detail,
          groupRef: status === "AWARDED" ? group.ref : null,
          amountCents: group.shareCents,
          points: extra.points ?? 0,
          resolvedAt: now,
          attempts: fresh.attempts + 1,
        })
        .where(eq(loyaltyPosClaims.id, fresh.id));

    if (!r.programOn) {
      await finish("NO_MATCH", "El programa de puntos estaba apagado al cobrarse la cuenta");
      return true;
    }
    const awarded = await tx
      .select({ phone: loyaltyPosClaims.phone })
      .from(loyaltyPosClaims)
      .where(
        and(
          eq(loyaltyPosClaims.restaurantId, r.id),
          eq(loyaltyPosClaims.groupRef, group.ref),
          eq(loyaltyPosClaims.status, "AWARDED"),
        ),
      );
    const folios = `cuenta ${group.folios.join(", ")}`;
    if (awarded.some((a) => a.phone === fresh.phone)) {
      await finish("LIMIT", `Este celular ya ganó puntos por la ${folios}`);
      return true;
    }

    // Por persona. HOST (lo normal): todos los puntos de la mesa son para el primer celular que se
    // registró. EACH: cada celular gana lo de una persona, hasta tantos celulares como personas.
    if (r.basis === "PERSONS") {
      const full = personsForVisit(group, {
        personPoints: r.personPoints,
        product: r.personProduct,
        nightFromHour: r.nightFromHour,
        nightPercent: r.nightPercent,
      });
      if (r.personShare === "HOST" && awarded.length >= 1) {
        await finish("LIMIT", `Los puntos de la ${folios} ya se los llevó otro celular de la mesa`);
        return true;
      }
      if (r.personShare === "EACH" && awarded.length >= full.persons) {
        await finish("LIMIT", `La ${folios} ya repartió los puntos de sus ${full.persons} personas`);
        return true;
      }
      const count =
        r.personShare === "EACH" && full.persons > 0 ? { ...full, tenths: Math.floor(full.tenths / full.persons) } : full;
      const what = `${count.persons} ${count.persons === 1 ? "persona" : "personas"}${
        count.free ? ` (+${count.free} sin costo, no cuentan)` : ""
      }${count.night ? ", de noche" : ""}`;
      if (count.tenths <= 0) {
        await finish("NO_MATCH", `${folios}: ${what}, no da puntos`);
        return true;
      }
      const phone = fresh.phone;
      await tx.insert(loyaltyPointFractions).values({ organizationId: r.organizationId, phone, tenths: 0 }).onConflictDoNothing();
      const [frac] = await tx
        .select({ tenths: loyaltyPointFractions.tenths })
        .from(loyaltyPointFractions)
        .where(and(eq(loyaltyPointFractions.organizationId, r.organizationId), eq(loyaltyPointFractions.phone, phone)))
        .for("update");
      const total = (frac?.tenths ?? 0) + count.tenths;
      const points = Math.floor(total / 10);
      const keep = (carry: number) =>
        tx
          .update(loyaltyPointFractions)
          .set({ tenths: carry, updatedAt: now })
          .where(and(eq(loyaltyPointFractions.organizationId, r.organizationId), eq(loyaltyPointFractions.phone, phone)));
      if (points > 0) {
        const result = await earnForResponse(tx, {
          organizationId: r.organizationId,
          restaurantId: r.id,
          responseId: fresh.responseId,
          phone,
          points,
          earnsPerDay: r.earnsPerDay,
          at: fresh.submittedAt,
          spendCents: group.totalCents,
        });
        if (result.status !== "earned") {
          await finish("LIMIT", "Ya había ganado puntos las veces permitidas ese día en la sucursal");
          return true;
        }
      }
      await keep(total % 10);
      const saved = total % 10 ? `; guardó ${tenthsLabel(total % 10)} de punto para la siguiente` : "";
      await finish("AWARDED", `${folios}: ${what} = ${tenthsLabel(count.tenths)} puntos${saved}`, { points });
      await tx
        .insert(loyaltyReceipts)
        .values({
          restaurantId: r.id,
          responseId: fresh.responseId,
          source: "POS",
          tableRef: fresh.tableRef,
          amountCents: Math.max(1, group.totalCents),
          points,
          posRef: group.folios.join(", "),
          posDetail: {
            basis: "PERSONS",
            totalCents: group.totalCents,
            persons: count.persons,
            free: count.free,
            source: count.source,
            night: count.night,
            tenths: count.tenths,
            checks: group.checks.map((c) => ({
              folio: c.folio,
              mesa: c.mesa,
              total: c.total,
              comensales: c.comensales,
              pagos: c.pagos,
              cerradoAt: c.cerradoAt,
            })),
          },
        })
        .onConflictDoNothing();
      logger.info("loyalty.pos_awarded", {
        restaurantId: r.id,
        basis: "PERSONS",
        points,
        persons: count.persons,
        free: count.free,
        night: count.night,
      });
      return true;
    }

    if (awarded.length >= group.parts) {
      await finish("LIMIT", `La ${folios} ya repartió sus ${group.parts} partes`);
      return true;
    }
    const points = pointsForSpend(group.shareCents, { pesos: r.pesos, points: r.points });
    if (points <= 0) {
      await finish("NO_MATCH", `La parte del consumo (${(group.shareCents / 100).toFixed(2)}) no alcanza para un punto`);
      return true;
    }
    const result = await earnForResponse(tx, {
      organizationId: r.organizationId,
      restaurantId: r.id,
      responseId: fresh.responseId,
      phone: fresh.phone,
      points,
      earnsPerDay: r.earnsPerDay,
      at: fresh.submittedAt,
      spendCents: group.shareCents,
    });
    if (result.status !== "earned") {
      await finish("LIMIT", "Ya había ganado puntos las veces permitidas ese día en la sucursal");
      return true;
    }
    await finish("AWARDED", `${folios}: total ${(group.totalCents / 100).toFixed(2)} entre ${group.parts}`, { points });
    await tx
      .insert(loyaltyReceipts)
      .values({
        restaurantId: r.id,
        responseId: fresh.responseId,
        source: "POS",
        tableRef: fresh.tableRef,
        amountCents: group.shareCents,
        points,
        posRef: group.folios.join(", "),
        posDetail: {
          totalCents: group.totalCents,
          parts: group.parts,
          checks: group.checks.map((c) => ({
            folio: c.folio,
            mesa: c.mesa,
            total: c.total,
            comensales: c.comensales,
            pagos: c.pagos,
            cerradoAt: c.cerradoAt,
          })),
        },
      })
      .onConflictDoNothing();
    logger.info("loyalty.pos_awarded", { restaurantId: r.id, points, parts: group.parts });
    return true;
  });
}
