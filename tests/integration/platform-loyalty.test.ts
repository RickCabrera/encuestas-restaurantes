import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import * as s from "@/db/schema";
import type { SessionUser } from "@/lib/auth";
import { createOrg, createRestaurantWithSurvey, createUser, resetDb, sessionFor } from "./helpers";

// El modo de puntos (fijos, mesero o SoftRestaurant) lo elige el equipo de Cuéntanos; el restaurante
// solo elige la tasa, las veces por día y si se puede dividir la cuenta.
const ctx = vi.hoisted(() => ({ user: null as unknown, platform: false }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth")>()),
  requireAdmin: async () => ctx.user as SessionUser,
  requirePlatformAdmin: async () => {
    if (!ctx.platform) throw new Error("NEXT_REDIRECT /admin");
    return ctx.user as SessionUser;
  },
}));

const { saveSurveyPointsAction } = await import("@/app/actions/loyalty");
const { setEarnModeAction, createSrAgentCodeAction, savePointsRulesAction } = await import("@/app/actions/platform-loyalty");

beforeEach(resetDb);
afterAll(resetDb);

const form = (entries: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};
const branch = async (id: string) => (await db.select().from(s.restaurants).where(eq(s.restaurants.id, id)))[0];

async function setup() {
  const org = await createOrg("Cadena");
  const one = await createRestaurantWithSurvey("uno", "ACTIVE", org.id);
  ctx.user = await sessionFor((await createUser(org.id, "admin@c.test", "ADMIN")).id);
  ctx.platform = false;
  return one.restaurant.id;
}

describe("modo de puntos: solo el equipo de Cuéntanos", () => {
  it("el administrador del restaurante no puede cambiar el modo desde su panel", async () => {
    const id = await setup();
    const r = await saveSurveyPointsAction(
      { ok: false },
      form({ [`mode:${id}`]: "WAITER", [`points:${id}`]: "5", [`perday:${id}`]: "1" }),
    );
    expect(r.ok).toBe(true);
    expect((await branch(id)).loyaltyEarnMode).toBe("FIXED");
  });

  it("ni con las acciones de la plataforma", async () => {
    const id = await setup();
    await expect(setEarnModeAction(id, { ok: false }, form({ mode: "WAITER" }))).rejects.toThrow(/REDIRECT/);
    await expect(createSrAgentCodeAction(id)).rejects.toThrow(/REDIRECT/);
    expect((await branch(id)).loyaltyEarnMode).toBe("FIXED");
  });

  it("el equipo de Cuéntanos lo cambia; SoftRestaurant solo si la sucursal está conectada", async () => {
    const id = await setup();
    ctx.platform = true;
    expect((await setEarnModeAction(id, { ok: false }, form({ mode: "WAITER" }))).ok).toBe(true);
    expect((await branch(id)).loyaltyEarnMode).toBe("WAITER");
    expect((await setEarnModeAction(id, { ok: false }, form({ mode: "POS" }))).error).toMatch(/conector/);
    expect((await setEarnModeAction(id, { ok: false }, form({ mode: "OTRO" }))).error).toBeTruthy();
    expect((await branch(id)).loyaltyEarnMode).toBe("WAITER");
  });

  it("el restaurante sí decide si en modo mesero se puede dividir la cuenta", async () => {
    const id = await setup();
    await db.update(s.restaurants).set({ loyaltyEarnMode: "WAITER" }).where(eq(s.restaurants.id, id));
    const save = (split: string) =>
      saveSurveyPointsAction(
        { ok: false },
        form({ [`split:${id}`]: split, [`ratePesos:${id}`]: "100", [`ratePoints:${id}`]: "10", [`perday:${id}`]: "1" }),
      );
    expect((await save("1")).ok).toBe(true);
    expect((await branch(id)).loyaltySplitBills).toBe(true);
    expect((await save("0")).ok).toBe(true);
    expect((await branch(id)).loyaltySplitBills).toBe(false);
    expect((await save("talvez")).error).toBeTruthy();
  });
});

describe("reglas de puntos desde la plataforma", () => {
  const rules = {
    basis: "PERSONS",
    personPoints: "1",
    personProduct: "BUFFET",
    personShare: "HOST",
    nightFromHour: "18",
    nightEarnPercent: "50",
    nightRedeemPercent: "100",
    rules: "",
  };
  it("el equipo de Cuéntanos cambia las veces por día; sin el campo se queda como estaba", async () => {
    const id = await setup();
    ctx.platform = true;
    expect((await savePointsRulesAction(id, { ok: false }, form({ ...rules, earnsPerDay: "5" }))).ok).toBe(true);
    expect((await branch(id)).loyaltyEarnsPerDay).toBe(5);
    expect((await savePointsRulesAction(id, { ok: false }, form(rules))).ok).toBe(true);
    expect((await branch(id)).loyaltyEarnsPerDay).toBe(5);
    expect((await savePointsRulesAction(id, { ok: false }, form({ ...rules, earnsPerDay: "0" }))).error).toMatch(/Al menos 1/);
  });
});
