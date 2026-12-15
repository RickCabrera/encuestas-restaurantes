import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import * as s from "@/db/schema";
import type { SessionUser } from "@/lib/auth";
import { getBalance, getLoyaltyOverview, getMember, LoyaltyError, redeemReward } from "@/lib/loyalty";
import { requestEarnCode } from "@/lib/loyalty-otp";
import { getActiveRunnerSurvey } from "@/lib/queries/public";
import { submitResponse } from "@/lib/submit-response";
import { answersFor, createOrg, createRestaurantWithSurvey, createUser, resetDb, sessionFor } from "./helpers";

const ctx = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth")>()),
  requireAdmin: async () => ctx.user as SessionUser,
}));
const { saveLoyaltyProgramAction } = await import("@/app/actions/loyalty");

beforeEach(resetDb);
afterAll(resetDb);

const PHONE = "5512345678";
const DAY = 24 * 3600 * 1000;
const ago = (days: number) => new Date(Date.now() - days * DAY);

async function setup() {
  const org = await createOrg("Cadena");
  const one = await createRestaurantWithSurvey("uno", "ACTIVE", org.id);
  await db.update(s.restaurants).set({ loyaltyPoints: 10 });
  const admin = await createUser(org.id, "admin@c.test", "ADMIN");
  const session = await sessionFor(admin.id);
  ctx.user = session;
  return { org, one, admin: session };
}

/** Movimiento con fecha (ganar +, canjear o ajustar −). */
async function move(restaurantId: string, points: number, at: Date) {
  await db.insert(s.loyaltyTransactions).values({
    restaurantId,
    phone: PHONE,
    kind: points > 0 ? "ADJUST" : "REDEEM",
    points,
    createdAt: at,
  });
}

const form = (e: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(e)) fd.set(k, v);
  return fd;
};

describe("los puntos vencen (3 meses de fábrica, primero en entrar, primero en salir)", () => {
  it("los puntos de hace más de 3 meses ya no cuentan; los recientes sí", async () => {
    const c = await setup();
    await move(c.one.restaurant.id, 100, ago(120));
    await move(c.one.restaurant.id, 30, ago(10));
    expect(await getBalance(c.org.id, PHONE)).toBe(30);
    const m = await getMember(c.admin, PHONE);
    expect(m).toMatchObject({ balance: 30, expired: 100 });
  });

  it("los canjes gastan primero los puntos más viejos", async () => {
    const c = await setup();
    await move(c.one.restaurant.id, 100, ago(120)); // ya vencieron 100…
    await move(c.one.restaurant.id, -80, ago(100)); // …pero 80 se canjearon antes de vencer
    await move(c.one.restaurant.id, 50, ago(5));
    // De los 100 viejos, 80 se gastaron y 20 vencieron: quedan los 50 nuevos.
    expect(await getBalance(c.org.id, PHONE)).toBe(50);
    expect((await getMember(c.admin, PHONE))?.expired).toBe(20);
  });

  it("si el canje gastó más que lo viejo, también descuenta de lo nuevo", async () => {
    const c = await setup();
    await move(c.one.restaurant.id, 40, ago(120));
    await move(c.one.restaurant.id, 100, ago(20));
    await move(c.one.restaurant.id, -70, ago(10));
    // 70 gastados: 40 de los viejos y 30 de los nuevos.
    expect(await getBalance(c.org.id, PHONE)).toBe(70);
  });

  it("con 'No vencen' cuenta todo", async () => {
    const c = await setup();
    await db.update(s.organizations).set({ loyaltyExpiryMonths: 0 }).where(eq(s.organizations.id, c.org.id));
    await move(c.one.restaurant.id, 100, ago(400));
    expect(await getBalance(c.org.id, PHONE)).toBe(100);
  });

  it("no se pueden canjear puntos vencidos y el total sin canjear los descuenta", async () => {
    const c = await setup();
    await move(c.one.restaurant.id, 100, ago(120));
    const [r] = await db
      .insert(s.loyaltyRewards)
      .values({ organizationId: c.org.id, name: "Postre", pointsCost: 50 })
      .returning();
    await expect(redeemReward(c.admin, { phone: PHONE, restaurantId: c.one.restaurant.id, rewardId: r.id })).rejects.toThrow(
      LoyaltyError,
    );
    expect((await getLoyaltyOverview(c.admin)).outstanding).toBe(0);
  });
});

describe("apagar el programa de puntos", () => {
  it("la encuesta deja de pedir celular, no se gana y no se canjea; los saldos se conservan", async () => {
    const c = await setup();
    await move(c.one.restaurant.id, 80, ago(1));
    expect((await saveLoyaltyProgramAction({ ok: false }, form({ expiryMonths: "3" }))).ok).toBe(true);

    expect((await getActiveRunnerSurvey(c.one.restaurant.id))?.loyaltyPoints).toBe(0);
    // Nunca pide ni manda código (sin WhatsApp configurado responde "not_required"; con él, "off").
    expect(["off", "not_required"]).toContain(
      (await requestEarnCode({ surveyId: c.one.survey.id, phone: PHONE, rateKey: "x" })).status,
    );
    const res = await submitResponse(
      { id: randomUUID(), surveyId: c.one.survey.id, answers: answersFor(c.one.byMetric), phone: PHONE },
      { channel: "QR" },
    );
    expect(res.loyalty ?? null).toBeNull();
    const [r] = await db
      .insert(s.loyaltyRewards)
      .values({ organizationId: c.org.id, name: "Postre", pointsCost: 50 })
      .returning();
    await expect(redeemReward(c.admin, { phone: PHONE, restaurantId: c.one.restaurant.id, rewardId: r.id })).rejects.toThrow(
      /desactivado/,
    );
    expect(await getBalance(c.org.id, PHONE)).toBe(80);

    // Al volver a activarlo, todo sigue como estaba.
    await saveLoyaltyProgramAction({ ok: false }, form({ enabled: "on", expiryMonths: "6" }));
    expect((await getActiveRunnerSurvey(c.one.restaurant.id))?.loyaltyPoints).toBe(10);
    expect((await getActiveRunnerSurvey(c.one.restaurant.id))?.loyaltyExpiryMonths).toBe(6);
  });

  it("solo acepta las opciones de vigencia", async () => {
    await setup();
    expect((await saveLoyaltyProgramAction({ ok: false }, form({ enabled: "on", expiryMonths: "5" }))).error).toBeTruthy();
  });
});
