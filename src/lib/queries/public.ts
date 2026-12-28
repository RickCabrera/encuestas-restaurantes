import "server-only";
import { and, eq } from "drizzle-orm";
import type { RunnerSurvey } from "@/components/survey/types";
import { db } from "@/db";
import { loyaltyRewards, restaurants, surveys } from "@/db/schema";
import { buildLoyaltyRules, type LoyaltyRules } from "@/lib/loyalty-rules";

export async function getRestaurantBySlug(slug: string) {
  const r = await db.query.restaurants.findFirst({
    where: eq(restaurants.slug, slug),
    columns: { logoData: false },
    with: { organization: { columns: { active: true } } },
  });
  if (!r) return undefined;
  const { organization, ...rest } = r;
  // Si el cliente (la cadena) está desactivado, sus restaurantes no reciben encuestas.
  return { ...rest, active: rest.active && organization.active };
}

/** Encuesta activa del restaurante, en el formato que usa la pantalla del comensal. */
export async function getActiveRunnerSurvey(
  restaurantId: string,
  channel: "KIOSK" | "QR" = "KIOSK",
): Promise<RunnerSurvey | null> {
  const s = await db.query.surveys.findFirst({
    where: and(eq(surveys.restaurantId, restaurantId), eq(surveys.status, "ACTIVE")),
    with: {
      questions: { orderBy: (q, { asc }) => asc(q.position) },
      restaurant: {
        columns: {
          loyaltyPoints: true,
          loyaltyEarnsPerDay: true,
          loyaltyEarnMode: true,
          loyaltySpendPesos: true,
          loyaltySpendPoints: true,
          loyaltySplitBills: true,
          loyaltyPosBasis: true,
          loyaltyPersonPoints: true,
          loyaltyPersonProduct: true,
        },
        with: { organization: { columns: { loyaltyEnabled: true, loyaltyExpiryMonths: true } } },
      },
    },
  });
  if (!s || s.questions.length === 0) return null;
  const on = s.restaurant.organization.loyaltyEnabled;
  // Por consumo con mesero: solo la tablet da puntos (el QR del comensal no tiene quién capture el
  // ticket), así que en el QR la encuesta no pide celular.
  const mode = !on
    ? "FIXED"
    : s.restaurant.loyaltyEarnMode === "WAITER" && channel === "QR"
      ? "FIXED"
      : s.restaurant.loyaltyEarnMode;
  return {
    id: s.id,
    welcomeText: s.welcomeText,
    closingText: s.closingText,
    // Programa apagado en la cadena: la encuesta no pide celular.
    loyaltyPoints: on && s.restaurant.loyaltyEarnMode === "FIXED" ? s.restaurant.loyaltyPoints : 0,
    loyaltyMode: mode,
    loyaltySpend: { pesos: s.restaurant.loyaltySpendPesos, points: s.restaurant.loyaltySpendPoints },
    loyaltySplitBills: mode === "WAITER" && s.restaurant.loyaltySplitBills,
    loyaltyPersons:
      mode === "POS" && s.restaurant.loyaltyPosBasis === "PERSONS"
        ? { points: s.restaurant.loyaltyPersonPoints, product: s.restaurant.loyaltyPersonProduct }
        : null,
    loyaltyRules: on ? ((await getLoyaltyRules(restaurantId))?.rules ?? null) : null,
    loyaltyEarnsPerDay: s.restaurant.loyaltyEarnsPerDay,
    loyaltyExpiryMonths: s.restaurant.organization.loyaltyExpiryMonths,
    questions: s.questions.map((q) => ({ id: q.id, type: q.type, text: q.text, required: q.required, options: q.options })),
  };
}

/** "Reglas del juego" del programa de puntos de una sucursal, armadas con su configuración y premios. */
export async function getLoyaltyRules(restaurantId: string): Promise<(LoyaltyRules & { slug: string }) | null> {
  const r = await db.query.restaurants.findFirst({
    where: eq(restaurants.id, restaurantId),
    with: { organization: { columns: { id: true, loyaltyEnabled: true, loyaltyExpiryMonths: true } } },
  });
  if (!r || !r.organization.loyaltyEnabled) return null;
  const rewards = await db.query.loyaltyRewards.findMany({
    where: and(eq(loyaltyRewards.organizationId, r.organization.id), eq(loyaltyRewards.active, true)),
    orderBy: (x, { asc }) => [asc(x.pointsCost), asc(x.name)],
    columns: { name: true, pointsCost: true },
  });
  return {
    slug: r.slug,
    ...buildLoyaltyRules({
      restaurantName: r.name,
      mode: r.loyaltyEarnMode,
      fixedPoints: r.loyaltyPoints,
      spend: { pesos: r.loyaltySpendPesos, points: r.loyaltySpendPoints },
      basis: r.loyaltyPosBasis,
      personPoints: r.loyaltyPersonPoints,
      personProduct: r.loyaltyPersonProduct,
      nightFromHour: r.loyaltyNightFromHour,
      nightEarnPercent: r.loyaltyNightEarnPercent,
      nightRedeemPercent: r.loyaltyNightRedeemPercent,
      earnsPerDay: r.loyaltyEarnsPerDay,
      expiryMonths: r.organization.loyaltyExpiryMonths,
      splitBills: r.loyaltySplitBills,
      rewards,
      extra: r.loyaltyRules,
    }),
  };
}
