import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import * as s from "@/db/schema";
import type { SessionUser } from "@/lib/auth";
import { createOrg, createRestaurantWithSurvey, createUser, resetDb, sessionFor } from "./helpers";

const ctx = vi.hoisted(() => ({ user: null as unknown }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/auth", async (orig) => ({
  ...(await orig<typeof import("@/lib/auth")>()),
  requireAdmin: async () => ctx.user as SessionUser,
}));

const { saveSurveyPointsAction } = await import("@/app/actions/loyalty");

beforeEach(resetDb);
afterAll(resetDb);

async function setup() {
  const org = await createOrg("Cadena");
  const one = await createRestaurantWithSurvey("uno", "ACTIVE", org.id);
  const other = await createRestaurantWithSurvey("otra", "ACTIVE", (await createOrg("Otra")).id);
  const admin = await createUser(org.id, "admin@c.test", "ADMIN");
  ctx.user = await sessionFor(admin.id);
  return { one, other };
}

const form = (entries: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
};
const branch = async (id: string) => (await db.select().from(s.restaurants).where(eq(s.restaurants.id, id)))[0];

describe("panel: veces por día que se ganan puntos", () => {
  it("de fábrica es 1 y el administrador lo cambia junto con los puntos", async () => {
    const { one } = await setup();
    expect((await branch(one.restaurant.id)).loyaltyEarnsPerDay).toBe(1);
    const r = await saveSurveyPointsAction(
      { ok: false },
      form({ [`points:${one.restaurant.id}`]: "15", [`perday:${one.restaurant.id}`]: "3" }),
    );
    expect(r.ok).toBe(true);
    expect(await branch(one.restaurant.id)).toMatchObject({ loyaltyPoints: 15, loyaltyEarnsPerDay: 3 });
  });

  it("rechaza 0, negativos, decimales y más del tope", async () => {
    const { one } = await setup();
    for (const bad of ["0", "-1", "1.5", "101"]) {
      const r = await saveSurveyPointsAction(
        { ok: false },
        form({ [`points:${one.restaurant.id}`]: "10", [`perday:${one.restaurant.id}`]: bad }),
      );
      expect(r.error).toMatch(/veces por día/);
    }
    expect((await branch(one.restaurant.id)).loyaltyEarnsPerDay).toBe(1);
  });

  it("no toca sucursales de otra cadena", async () => {
    const { other } = await setup();
    await saveSurveyPointsAction({ ok: false }, form({ [`perday:${other.restaurant.id}`]: "5" }));
    expect((await branch(other.restaurant.id)).loyaltyEarnsPerDay).toBe(1);
  });
});
