import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import * as s from "@/db/schema";
import { getBalance } from "@/lib/loyalty";
import { resetOrganizationLoyalty } from "@/lib/loyalty-reset";
import { createOrg, createRestaurantWithSurvey, resetDb } from "./helpers";

// Borrón y cuenta nueva de puntos de un cliente de prueba: solo sus datos, nunca los de otro.

beforeEach(resetDb);
afterAll(resetDb);

const PHONE = "5512345678";

async function withPoints(name: string, slug: string) {
  const org = await createOrg(name);
  const { restaurant: r } = await createRestaurantWithSurvey(slug, "ACTIVE", org.id);
  await db
    .insert(s.loyaltyTransactions)
    .values({ restaurantId: r.id, phone: PHONE, kind: "EARN", points: 7, earnDay: "2026-12-28" });
  await db.insert(s.loyaltyPointFractions).values({ organizationId: org.id, phone: PHONE, tenths: 5 });
  await db.insert(s.loyaltyRewards).values({ organizationId: org.id, name: "Buffet gratis", pointsCost: 10 });
  return { org, r };
}

describe("resetOrganizationLoyalty", () => {
  it("deja en cero los puntos del cliente y no toca los de otro ni sus premios", async () => {
    const a = await withPoints("Gorila", "gorilocos");
    const b = await withPoints("Fogón", "fogon");
    expect(await getBalance(a.org.id, PHONE)).toBe(7);

    const counts = await resetOrganizationLoyalty(a.org.id);
    expect(counts.transactions).toBe(1);
    expect(counts.fractions).toBe(1);

    expect(await getBalance(a.org.id, PHONE)).toBe(0);
    expect(
      await db.select().from(s.loyaltyPointFractions).where(eq(s.loyaltyPointFractions.organizationId, a.org.id)),
    ).toHaveLength(0);
    expect(await db.select().from(s.loyaltyRewards).where(eq(s.loyaltyRewards.organizationId, a.org.id))).toHaveLength(1);

    expect(await getBalance(b.org.id, PHONE)).toBe(7);
    expect(
      await db.select().from(s.loyaltyPointFractions).where(eq(s.loyaltyPointFractions.organizationId, b.org.id)),
    ).toHaveLength(1);
  });
});
