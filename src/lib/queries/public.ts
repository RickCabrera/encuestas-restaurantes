import "server-only";
import { and, eq } from "drizzle-orm";
import type { RunnerSurvey } from "@/components/survey/types";
import { db } from "@/db";
import { restaurants, surveys } from "@/db/schema";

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
export async function getActiveRunnerSurvey(restaurantId: string): Promise<RunnerSurvey | null> {
  const s = await db.query.surveys.findFirst({
    where: and(eq(surveys.restaurantId, restaurantId), eq(surveys.status, "ACTIVE")),
    with: {
      questions: { orderBy: (q, { asc }) => asc(q.position) },
      restaurant: {
        columns: { loyaltyPoints: true, loyaltyEarnsPerDay: true },
        with: { organization: { columns: { loyaltyEnabled: true, loyaltyExpiryMonths: true } } },
      },
    },
  });
  if (!s || s.questions.length === 0) return null;
  return {
    id: s.id,
    welcomeText: s.welcomeText,
    closingText: s.closingText,
    // Programa apagado en la cadena: la encuesta no pide celular.
    loyaltyPoints: s.restaurant.organization.loyaltyEnabled ? s.restaurant.loyaltyPoints : 0,
    loyaltyEarnsPerDay: s.restaurant.loyaltyEarnsPerDay,
    loyaltyExpiryMonths: s.restaurant.organization.loyaltyExpiryMonths,
    questions: s.questions.map((q) => ({ id: q.id, type: q.type, text: q.text, required: q.required, options: q.options })),
  };
}
