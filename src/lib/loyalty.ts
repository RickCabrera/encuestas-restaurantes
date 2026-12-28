import "server-only";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db, type Tx } from "@/db";
import { loyaltyRewards, loyaltyTransactions, organizations, restaurants } from "@/db/schema";
import { isNight, rewardCostNow } from "./loyalty-night";
import type { SessionUser } from "./auth";
import { dayInTz } from "./dates";
import { logger } from "./logger";
import { consumeDeviceRedeem, consumeRedeemCode, type KioskDevice } from "./loyalty-otp";
import { normalizePhone } from "./phone";
import { loyaltyVerificationEnabled } from "./whatsapp";

/**
 * Programa de puntos. El comensal deja su celular al terminar la encuesta y gana los puntos que
 * tenga configurados esa sucursal (restaurants.loyalty_points). El saldo es de la cadena completa:
 * gana en una sucursal y canjea en cualquiera. Todo movimiento queda en loyalty_transactions.
 */

/** Tope de puntos por encuesta y por ajuste manual (evita errores de dedo). */
export const MAX_POINTS_PER_SURVEY = 1000;
/** Tope de veces al día que el administrador puede permitir por celular y sucursal. */
export const MAX_EARNS_PER_DAY = 100;
export const MAX_ADJUST_POINTS = 100_000;

export class LoyaltyError extends Error {}

type Ex = Pick<Tx, "execute">;

/** Restaurantes de la cadena (subconsulta). */
const orgRestaurants = (organizationId: string) =>
  sql`(select ${restaurants.id} from ${restaurants} where ${restaurants.organizationId} = ${organizationId})`;

/** Opciones de vigencia de los puntos (meses). 0 = no vencen. */
export const EXPIRY_OPTIONS = [0, 1, 2, 3, 6, 12] as const;

/**
 * Fecha antes de la cual los puntos ganados ya vencieron, según la cadena (-infinity si no vencen).
 */
const expiryCutoff = (organizationId: string) => sql`(
  select case when o.loyalty_expiry_months > 0
    then now() - make_interval(months => o.loyalty_expiry_months)
    else '-infinity'::timestamptz end
  from ${organizations} o where o.id = ${organizationId}
)`;

/**
 * Saldo (agregado sobre los movimientos de un celular) con vencimiento "primero en entrar,
 * primero en salir": lo gastado (canjes y ajustes negativos) consume primero los puntos más
 * viejos; de lo ganado antes del corte, lo que no se gastó ya venció.
 *   saldo = ganado vigente − max(0, gastado − ganado vencido)
 */
const balanceAgg = (cutoff: ReturnType<typeof sql>) => sql`greatest(0,
  coalesce(sum(points) filter (where points > 0 and created_at >= ${cutoff}), 0)
  - greatest(0,
      coalesce(-sum(points) filter (where points < 0), 0)
      - coalesce(sum(points) filter (where points > 0 and created_at < ${cutoff}), 0)))::int`;

/** Saldo del celular en toda la cadena (sin los puntos vencidos). */
export async function getBalance(organizationId: string, phone: string, ex: Ex = db): Promise<number> {
  const [row] = await ex.execute<{ balance: number }>(sql`
    select ${balanceAgg(expiryCutoff(organizationId))} as balance from loyalty_transactions
    where phone = ${phone} and restaurant_id in ${orgRestaurants(organizationId)}
  `);
  return Number(row?.balance ?? 0);
}

/** Puntos que ya vencieron sin gastarse (para mostrarlos en la ficha del celular). */
async function getExpired(organizationId: string, phone: string): Promise<number> {
  const [row] = await db.execute<{ expired: number }>(sql`
    select greatest(0,
      coalesce(sum(points) filter (where points > 0 and created_at < ${expiryCutoff(organizationId)}), 0)
      - coalesce(-sum(points) filter (where points < 0), 0))::int as expired
    from loyalty_transactions
    where phone = ${phone} and restaurant_id in ${orgRestaurants(organizationId)}
  `);
  return Number(row?.expired ?? 0);
}

/** Ajustes del programa de puntos de la cadena. */
export async function getLoyaltySettings(organizationId: string, ex: Pick<Tx, "select"> = db) {
  const [o] = await ex
    .select({
      enabled: organizations.loyaltyEnabled,
      expiryMonths: organizations.loyaltyExpiryMonths,
      verifyEachEarn: organizations.loyaltyVerifyEachEarn,
    })
    .from(organizations)
    .where(eq(organizations.id, organizationId));
  return { enabled: o?.enabled ?? true, expiryMonths: o?.expiryMonths ?? 3, verifyEachEarn: o?.verifyEachEarn ?? false };
}

async function assertProgramOn(organizationId: string, ex: Pick<Tx, "select"> = db) {
  if (!(await getLoyaltySettings(organizationId, ex)).enabled) {
    throw new LoyaltyError("El programa de puntos está desactivado. Actívalo en Puntos → Premios y configuración.");
  }
}

/** Serializa los movimientos que restan puntos a un mismo celular de una cadena (no sobregirar). */
async function lockMember(tx: Ex, organizationId: string, phone: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`loyalty:${organizationId}:${phone}`}, 0))`);
}

export type EarnResult =
  | { status: "earned"; points: number; balance: number }
  /** Ya llegó al límite de hoy en esta sucursal: la encuesta se guarda, pero sin puntos. */
  | { status: "already_today"; balance: number }
  | { status: "invalid_phone" }
  /** Se pidió verificación por WhatsApp y no llegó un código verificado: la encuesta se guarda sin puntos. */
  | { status: "unverified" }
  /** Modo POS: se acredita cuando SoftRestaurant cobre la cuenta de la mesa. */
  | { status: "pending" };

/**
 * Cuántas veces al día ya ganó este celular en esta sucursal, y el siguiente lugar libre.
 */
export async function earnsToday(ex: Pick<Tx, "select">, restaurantId: string, phone: string, day: string) {
  const [r] = await ex
    .select({
      count: sql<number>`count(*)::int`,
      maxSlot: sql<number>`coalesce(max(${loyaltyTransactions.earnSlot}), 0)::int`,
    })
    .from(loyaltyTransactions)
    .where(
      and(
        eq(loyaltyTransactions.restaurantId, restaurantId),
        eq(loyaltyTransactions.phone, phone),
        eq(loyaltyTransactions.kind, "EARN"),
        eq(loyaltyTransactions.earnDay, day),
      ),
    );
  return { count: r?.count ?? 0, nextSlot: (r?.maxSlot ?? 0) + 1 };
}

/**
 * Da los puntos de una respuesta recién guardada (dentro de la misma transacción), respetando
 * cuántas veces al día puede ganar un celular en esa sucursal (`earnsPerDay`, lo elige el
 * administrador). El candado del celular y el índice único por lugar del día evitan que dos envíos
 * al mismo tiempo pasen del límite.
 */
export async function earnForResponse(
  tx: Tx,
  p: {
    organizationId: string;
    restaurantId: string;
    responseId: string;
    phone: string;
    points: number;
    earnsPerDay: number;
    at: Date;
    /** Por consumo: lo que consumió (centavos), para el historial. */
    spendCents?: number | null;
  },
): Promise<EarnResult> {
  const phone = normalizePhone(p.phone);
  if (!phone) return { status: "invalid_phone" };
  await lockMember(tx, p.organizationId, phone);
  const day = dayInTz(p.at);
  const today = await earnsToday(tx, p.restaurantId, phone, day);
  const limit = Math.max(1, p.earnsPerDay);
  const rows =
    today.count >= limit
      ? []
      : await tx
          .insert(loyaltyTransactions)
          .values({
            restaurantId: p.restaurantId,
            phone,
            kind: "EARN",
            points: p.points,
            earnDay: day,
            earnSlot: today.nextSlot,
            responseId: p.responseId,
            spendCents: p.spendCents ?? null,
            createdAt: p.at,
          })
          .onConflictDoNothing()
          .returning({ id: loyaltyTransactions.id });
  const balance = await getBalance(p.organizationId, phone, tx);
  if (rows.length === 0) return { status: "already_today", balance };
  return { status: "earned", points: p.points, balance };
}

/** Horario de noche de la sucursal para canjes: desde qué hora y cuánto vale cada punto. */
export async function redeemNight(restaurantId: string) {
  const [r] = await db
    .select({ fromHour: restaurants.loyaltyNightFromHour, redeemPercent: restaurants.loyaltyNightRedeemPercent })
    .from(restaurants)
    .where(eq(restaurants.id, restaurantId));
  return r ?? { fromHour: null, redeemPercent: 100 };
}

/** Premio con lo que cuesta ahora en esa sucursal (de noche puede costar más). */
export async function rewardWithCostNow<T extends { pointsCost: number }>(restaurantId: string, reward: T, at = new Date()) {
  const night = await redeemNight(restaurantId);
  return { ...reward, pointsCost: rewardCostNow(reward.pointsCost, night, at), baseCost: reward.pointsCost };
}

function assertBranch(user: SessionUser, restaurantId: string) {
  if (!user.restaurantIds.includes(restaurantId)) throw new LoyaltyError("Elige una sucursal");
}

/**
 * Canjea un premio del catálogo en una sucursal del usuario. Devuelve el saldo que queda.
 * Con WhatsApp configurado exige el código que le llegó al comensal (`otpId` + `code`).
 */
export async function redeemReward(
  user: SessionUser,
  input: { phone: string; restaurantId: string; rewardId: string; otpId?: string | null; code?: string | null },
) {
  const phone = normalizePhone(input.phone);
  if (!phone) throw new LoyaltyError("Celular inválido");
  assertBranch(user, input.restaurantId);
  await assertProgramOn(user.organizationId);
  if (loyaltyVerificationEnabled()) {
    if (!input.otpId || !input.code) throw new LoyaltyError("Escribe el código que le llegó al cliente por WhatsApp");
    await consumeRedeemCode(user, {
      otpId: input.otpId,
      code: input.code,
      phone,
      restaurantId: input.restaurantId,
      rewardId: input.rewardId,
    });
  }
  const found = await db.query.loyaltyRewards.findFirst({
    where: and(eq(loyaltyRewards.id, input.rewardId), eq(loyaltyRewards.organizationId, user.organizationId)),
  });
  if (!found || !found.active) throw new LoyaltyError("Ese premio ya no está disponible");
  // De noche (si la sucursal lo tiene así) cada punto vale menos y el premio cuesta más.
  const reward = await rewardWithCostNow(input.restaurantId, found);

  const balance = await db.transaction(async (tx) => {
    await lockMember(tx, user.organizationId, phone);
    const current = await getBalance(user.organizationId, phone, tx);
    if (current < reward.pointsCost) {
      throw new LoyaltyError(
        `No le alcanza: tiene ${current.toLocaleString("es-MX")} puntos y el premio cuesta ${reward.pointsCost.toLocaleString("es-MX")}.`,
      );
    }
    await tx.insert(loyaltyTransactions).values({
      restaurantId: input.restaurantId,
      phone,
      kind: "REDEEM",
      points: -reward.pointsCost,
      rewardId: reward.id,
      rewardName: reward.name,
      createdById: user.id,
      createdByName: user.name,
    });
    return current - reward.pointsCost;
  });
  logger.info("loyalty.redeemed", { restaurantId: input.restaurantId, rewardId: reward.id, points: reward.pointsCost });
  return { balance, reward };
}

/**
 * Canje desde la tablet del restaurante (botón "Canjear puntos"). El comensal confirma con su
 * WhatsApp; queda registrado a nombre de la tablet.
 */
export async function redeemRewardFromDevice(
  device: KioskDevice,
  input: { phone: string; rewardId: string; otpId?: string | null; code?: string | null },
) {
  const phone = normalizePhone(input.phone);
  if (!phone) throw new LoyaltyError("Celular inválido");
  await assertProgramOn(device.organizationId);
  if (loyaltyVerificationEnabled()) {
    if (!input.otpId) throw new LoyaltyError("Falta que el comensal confirme con WhatsApp.");
    await consumeDeviceRedeem(device, { otpId: input.otpId, code: input.code, phone, rewardId: input.rewardId });
  }
  const found = await db.query.loyaltyRewards.findFirst({
    where: and(eq(loyaltyRewards.id, input.rewardId), eq(loyaltyRewards.organizationId, device.organizationId)),
  });
  if (!found || !found.active) throw new LoyaltyError("Ese premio ya no está disponible.");
  const reward = await rewardWithCostNow(device.restaurantId, found);
  const balance = await db.transaction(async (tx) => {
    await lockMember(tx, device.organizationId, phone);
    const current = await getBalance(device.organizationId, phone, tx);
    if (current < reward.pointsCost) {
      throw new LoyaltyError(
        `No le alcanza: tiene ${current.toLocaleString("es-MX")} puntos y el premio cuesta ${reward.pointsCost.toLocaleString("es-MX")}.`,
      );
    }
    await tx.insert(loyaltyTransactions).values({
      restaurantId: device.restaurantId,
      phone,
      kind: "REDEEM",
      points: -reward.pointsCost,
      rewardId: reward.id,
      rewardName: reward.name,
      createdById: null,
      createdByName: `Tablet · ${device.name}`,
    });
    return current - reward.pointsCost;
  });
  logger.info("loyalty.redeemed_tablet", { restaurantId: device.restaurantId, rewardId: reward.id, points: reward.pointsCost });
  return { balance, reward };
}

/** Lo que la tablet muestra al escribir el celular para canjear: saldo y premios. */
export async function kioskRedeemInfo(device: KioskDevice, rawPhone: string) {
  const phone = normalizePhone(rawPhone);
  if (!phone) throw new LoyaltyError("Escribe un celular de 10 dígitos.");
  await assertProgramOn(device.organizationId);
  const balance = await getBalance(device.organizationId, phone);
  const night = await redeemNight(device.restaurantId);
  const now = new Date();
  const rewards = (await listRewards(device.organizationId))
    .filter((r) => r.active)
    .map((r) => ({ id: r.id, name: r.name, description: r.description, pointsCost: rewardCostNow(r.pointsCost, night, now) }));
  const nightPricing = isNight(night.fromHour, now) && night.redeemPercent < 100;
  return { phone, balance, rewards, nightPricing };
}

/** Ajuste manual (solo administradores): suma o resta puntos con un motivo. No deja el saldo en negativo. */
export async function adjustPoints(
  user: SessionUser,
  input: { phone: string; restaurantId: string; points: number; note: string },
) {
  if (user.role !== "ADMIN") throw new LoyaltyError("Solo un administrador puede ajustar puntos");
  const phone = normalizePhone(input.phone);
  if (!phone) throw new LoyaltyError("Celular inválido");
  assertBranch(user, input.restaurantId);
  await assertProgramOn(user.organizationId);
  if (!Number.isInteger(input.points) || input.points === 0 || Math.abs(input.points) > MAX_ADJUST_POINTS)
    throw new LoyaltyError("Escribe una cantidad de puntos válida");
  const note = input.note.trim();
  if (note.length < 3) throw new LoyaltyError("Escribe el motivo del ajuste");

  const balance = await db.transaction(async (tx) => {
    await lockMember(tx, user.organizationId, phone);
    const current = await getBalance(user.organizationId, phone, tx);
    if (current + input.points < 0)
      throw new LoyaltyError(`El saldo quedaría en negativo (tiene ${current.toLocaleString("es-MX")}).`);
    await tx.insert(loyaltyTransactions).values({
      restaurantId: input.restaurantId,
      phone,
      kind: "ADJUST",
      points: input.points,
      note: note.slice(0, 200),
      createdById: user.id,
      createdByName: user.name,
    });
    return current + input.points;
  });
  logger.info("loyalty.adjusted", { restaurantId: input.restaurantId, points: input.points });
  return { balance };
}

/** Ficha de un celular: saldo de la cadena y sus últimos movimientos (de cualquier sucursal de la cadena). */
export async function getMember(user: SessionUser, rawPhone: string) {
  const phone = normalizePhone(rawPhone);
  if (!phone) return null;
  const inOrg = sql`${loyaltyTransactions.restaurantId} in ${orgRestaurants(user.organizationId)}`;
  const [totals] = await db
    .select({
      balance: sql<number>`${balanceAgg(expiryCutoff(user.organizationId))}`,
      earned: sql<number>`coalesce(sum(${loyaltyTransactions.points}) filter (where ${loyaltyTransactions.kind} = 'EARN'), 0)::int`,
      visits: sql<number>`count(*) filter (where ${loyaltyTransactions.kind} = 'EARN')::int`,
      redemptions: sql<number>`count(*) filter (where ${loyaltyTransactions.kind} = 'REDEEM')::int`,
      firstAt: sql<Date | null>`min(${loyaltyTransactions.createdAt})`,
    })
    .from(loyaltyTransactions)
    .where(and(eq(loyaltyTransactions.phone, phone), inOrg));
  const history = await db
    .select({
      id: loyaltyTransactions.id,
      kind: loyaltyTransactions.kind,
      points: loyaltyTransactions.points,
      rewardName: loyaltyTransactions.rewardName,
      note: loyaltyTransactions.note,
      spendCents: loyaltyTransactions.spendCents,
      createdByName: loyaltyTransactions.createdByName,
      createdAt: loyaltyTransactions.createdAt,
      restaurantName: restaurants.name,
    })
    .from(loyaltyTransactions)
    .innerJoin(restaurants, eq(restaurants.id, loyaltyTransactions.restaurantId))
    .where(and(eq(loyaltyTransactions.phone, phone), inOrg))
    .orderBy(desc(loyaltyTransactions.createdAt))
    .limit(100);
  const expired = await getExpired(user.organizationId, phone);
  return {
    phone,
    balance: Number(totals?.balance ?? 0),
    /** Puntos que vencieron sin gastarse. */
    expired,
    earned: Number(totals?.earned ?? 0),
    visits: Number(totals?.visits ?? 0),
    redemptions: Number(totals?.redemptions ?? 0),
    firstAt: totals?.firstAt ? new Date(totals.firstAt) : null,
    history,
  };
}

/** Resumen del programa en las sucursales que ve el usuario (últimos 30 días + totales). */
export async function getLoyaltyOverview(user: SessionUser) {
  if (user.restaurantIds.length === 0) {
    return { members: 0, outstanding: 0, earned30: 0, redeemed30: 0, redemptions30: 0, recent: [] };
  }
  const since = new Date(Date.now() - 30 * 24 * 3600 * 1000);
  // En plantillas `sql` crudas el driver no convierte Date: va como texto ISO con cast.
  const sinceTs = sql`${since.toISOString()}::timestamptz`;
  const scope = inArray(loyaltyTransactions.restaurantId, user.restaurantIds);
  const [t] = await db
    .select({
      members: sql<number>`count(distinct ${loyaltyTransactions.phone})::int`,
      earned30: sql<number>`coalesce(sum(${loyaltyTransactions.points}) filter (where ${loyaltyTransactions.kind} = 'EARN' and ${loyaltyTransactions.createdAt} >= ${sinceTs}), 0)::int`,
      redeemed30: sql<number>`coalesce(-sum(${loyaltyTransactions.points}) filter (where ${loyaltyTransactions.kind} = 'REDEEM' and ${loyaltyTransactions.createdAt} >= ${sinceTs}), 0)::int`,
      redemptions30: sql<number>`count(*) filter (where ${loyaltyTransactions.kind} = 'REDEEM' and ${loyaltyTransactions.createdAt} >= ${sinceTs})::int`,
    })
    .from(loyaltyTransactions)
    .where(scope);
  // Puntos sin canjear de toda la cadena (el saldo no es de una sucursal).
  const [o] = await db.execute<{ outstanding: number }>(sql`
    select coalesce(sum(b), 0)::int as outstanding from (
      select ${balanceAgg(expiryCutoff(user.organizationId))} as b from loyalty_transactions
      where restaurant_id in ${orgRestaurants(user.organizationId)}
      group by phone
    ) t
  `);
  const recent = await db
    .select({
      id: loyaltyTransactions.id,
      phone: loyaltyTransactions.phone,
      kind: loyaltyTransactions.kind,
      points: loyaltyTransactions.points,
      rewardName: loyaltyTransactions.rewardName,
      createdAt: loyaltyTransactions.createdAt,
      restaurantName: restaurants.name,
    })
    .from(loyaltyTransactions)
    .innerJoin(restaurants, eq(restaurants.id, loyaltyTransactions.restaurantId))
    .where(and(scope, gte(loyaltyTransactions.createdAt, since)))
    .orderBy(desc(loyaltyTransactions.createdAt))
    .limit(25);
  return {
    members: Number(t?.members ?? 0),
    outstanding: user.role === "ADMIN" ? Number(o?.outstanding ?? 0) : null,
    earned30: Number(t?.earned30 ?? 0),
    redeemed30: Number(t?.redeemed30 ?? 0),
    redemptions30: Number(t?.redemptions30 ?? 0),
    recent,
  };
}

/** Premios de la cadena; `activeOnly` para el formulario de canje. */
export async function listRewards(organizationId: string, opts: { activeOnly?: boolean } = {}) {
  return db.query.loyaltyRewards.findMany({
    where: and(eq(loyaltyRewards.organizationId, organizationId), opts.activeOnly ? eq(loyaltyRewards.active, true) : undefined),
    orderBy: (r, { asc }) => [asc(r.pointsCost), asc(r.name)],
  });
}
