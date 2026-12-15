import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/db";
import * as s from "@/db/schema";
import { getBalance, redeemReward } from "@/lib/loyalty";
import { requestEarnCode, requestRedeemCode } from "@/lib/loyalty-otp";
import { submitResponse } from "@/lib/submit-response";
import { clearWhatsappBlock, ensureOtpTemplate, loyaltyVerificationEnabled, whatsappBlocked } from "@/lib/whatsapp";
import { answersFor, createOrg, createRestaurantWithSurvey, createUser, resetDb, sessionFor } from "./helpers";

const PHONE = "5512345678";
type Call = { url: string; method: string; body: unknown };
let calls: Call[] = [];

/** Meta de mentira: `reply` decide qué contesta a cada llamada. */
function fakeMeta(reply: (c: Call) => { status: number; body: unknown }) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const c = { url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : null };
      calls.push(c);
      const r = reply(c);
      return new Response(JSON.stringify(r.body), { status: r.status });
    }),
  );
}

const NO_PAYMENT = { status: 400, body: { error: { code: 131042, message: "Business eligibility payment issue" } } };
const NO_TEMPLATE = {
  status: 404,
  body: { error: { code: 132001, message: "Template name does not exist in the translation" } },
};

beforeEach(async () => {
  await resetDb();
  clearWhatsappBlock();
  vi.stubEnv("WHATSAPP_TOKEN", "token-de-prueba");
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "1516716391521288");
  vi.stubEnv("WHATSAPP_WABA_ID", "1886096939235528");
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  clearWhatsappBlock();
});
afterAll(resetDb);

async function chain() {
  const org = await createOrg("Cadena");
  const one = await createRestaurantWithSurvey("uno", "ACTIVE", org.id);
  await db.update(s.restaurants).set({ loyaltyPoints: 10 });
  const manager = await createUser(org.id, "gerente@c.test", "MANAGER", { restaurantIds: [one.restaurant.id] });
  return { org, one, manager: await sessionFor(manager.id) };
}

describe("WhatsApp sin pago o sin plantilla: los puntos no se traban", () => {
  it("al ganar: no llega código, pero gana sus puntos y se reintenta en 10 min", async () => {
    fakeMeta(() => NO_PAYMENT);
    const c = await chain();
    const r = await requestEarnCode({ surveyId: c.one.survey.id, phone: PHONE, rateKey: "x" });
    expect(r.status).toBe("trusted");
    if (r.status !== "trusted") return;
    const res = await submitResponse(
      { id: randomUUID(), surveyId: c.one.survey.id, answers: answersFor(c.one.byMetric), phone: PHONE, loyaltyOtpId: r.otpId },
      { channel: "QR" },
    );
    expect(res.loyalty).toMatchObject({ status: "earned", balance: 10 });
    expect(whatsappBlocked()).toBe(true);
    // Mientras tanto ni siquiera se intenta: no se gasta nada.
    expect(loyaltyVerificationEnabled()).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it("al canjear: se puede canjear sin código mientras WhatsApp no esté disponible", async () => {
    fakeMeta(() => NO_PAYMENT);
    const c = await chain();
    await db
      .insert(s.loyaltyTransactions)
      .values({ restaurantId: c.one.restaurant.id, phone: PHONE, kind: "ADJUST", points: 50 });
    const [reward] = await db
      .insert(s.loyaltyRewards)
      .values({ organizationId: c.org.id, name: "Postre", pointsCost: 30 })
      .returning();
    const input = { phone: PHONE, restaurantId: c.one.restaurant.id, rewardId: reward.id };
    expect(await requestRedeemCode(c.manager, input)).toEqual({ status: "not_required" });
    await redeemReward(c.manager, input);
    expect(await getBalance(c.org.id, PHONE)).toBe(20);
  });

  it("si falta la plantilla, la crea sola con lo que espera el envío (Copiar código, 10 min)", async () => {
    fakeMeta((c) => {
      if (c.url.includes("/messages")) return NO_TEMPLATE;
      if (c.method === "GET") return { status: 200, body: { data: [] } };
      return { status: 200, body: { id: "tpl1", status: "PENDING", category: "AUTHENTICATION" } };
    });
    const c = await chain();
    expect((await requestEarnCode({ surveyId: c.one.survey.id, phone: PHONE, rateKey: "x" })).status).toBe("trusted");
    await vi.waitFor(() => expect(calls.some((x) => x.method === "POST" && x.url.endsWith("/message_templates"))).toBe(true));
    const create = calls.find((x) => x.method === "POST" && x.url.endsWith("/message_templates"))!;
    expect(create.url).toContain("/1886096939235528/message_templates");
    expect(create.body).toEqual({
      name: "codigo_verificacion",
      language: "es_MX",
      category: "AUTHENTICATION",
      components: [
        { type: "BODY", add_security_recommendation: true },
        { type: "FOOTER", code_expiration_minutes: 10 },
        { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copiar código" }] },
      ],
    });
  });

  it("si la plantilla ya existe no la vuelve a crear", async () => {
    fakeMeta(() => ({ status: 200, body: { data: [{ name: "codigo_verificacion", language: "es_MX", status: "APPROVED" }] } }));
    expect(await ensureOtpTemplate()).toEqual({ state: "found", status: "APPROVED", rejected: null });
    expect(calls.every((x) => x.method === "GET")).toBe(true);
  });

  it("cuando Meta ya acepta, vuelve a pedir código", async () => {
    fakeMeta(() => ({ status: 200, body: { messages: [{ id: "wamid.1" }] } }));
    const c = await chain();
    const r = await requestEarnCode({ surveyId: c.one.survey.id, phone: PHONE, rateKey: "x" });
    expect(r.status).toBe("sent");
    const [otp] = await db.select().from(s.loyaltyOtps).where(eq(s.loyaltyOtps.phone, PHONE));
    expect(otp.verifiedAt).toBeNull();
  });
});
