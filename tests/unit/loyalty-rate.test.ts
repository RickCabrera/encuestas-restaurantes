import { describe, expect, it } from "vitest";
import { MAX_SPEND_POINTS, parseAmountToCents, pointsForSpend } from "@/lib/loyalty-rate";

describe("puntos por consumo", () => {
  const rate = { pesos: 100, points: 10 };
  it("es proporcional y redondea hacia abajo", () => {
    expect(pointsForSpend(35_000, rate)).toBe(35);
    expect(pointsForSpend(9_999, rate)).toBe(9);
    expect(pointsForSpend(3_000, rate)).toBe(3);
    expect(pointsForSpend(1_000_000, rate)).toBe(1000);
  });
  it("un consumo grande da más puntos que uno chico", () => {
    expect(pointsForSpend(1_000_000, rate)).toBeGreaterThan(pointsForSpend(3_000, rate));
  });
  it("respeta otras tasas y el tope", () => {
    expect(pointsForSpend(25_000, { pesos: 50, points: 1 })).toBe(5);
    expect(pointsForSpend(50_000_000, { pesos: 1, points: 1000 })).toBe(MAX_SPEND_POINTS);
  });
  it("sin consumo o tasa inválida no da puntos", () => {
    expect(pointsForSpend(0, rate)).toBe(0);
    expect(pointsForSpend(-500, rate)).toBe(0);
    expect(pointsForSpend(10_000, { pesos: 0, points: 10 })).toBe(0);
  });
  it("lee montos como los escribe el mesero", () => {
    expect(parseAmountToCents("350")).toBe(35_000);
    expect(parseAmountToCents("$1,234.50")).toBe(123_450);
    expect(parseAmountToCents("99.9")).toBe(9_990);
    expect(parseAmountToCents("0")).toBeNull();
    expect(parseAmountToCents("abc")).toBeNull();
    expect(parseAmountToCents("1.234")).toBeNull();
    expect(parseAmountToCents("9999999")).toBeNull();
  });
});
