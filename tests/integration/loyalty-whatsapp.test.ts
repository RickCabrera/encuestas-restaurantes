import { createHmac, randomUUID } from "node:crypto";
import { count, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { POST as requestRoute } from "@/app/api/loyalty/code/route";
import { POST as verifyRoute } from "@/app/api/loyalty/code/verify/route";
import { GET as webhookGet, POST as webhookPost } from "@/app/api/whatsapp/webhook/route";
import { db } from "@/db";
import * as s from "@/db/schema";
import { getBalance, LoyaltyError, redeemReward } from "@/lib/loyalty";
import { requestEarnCode, requestRedeemCode, verifyEarnCode } from "@/lib/loyalty-otp";
import { submitResponse } from "@/lib/submit-response";
import { dryRunOutbox } from "@/lib/whatsapp";
import { answersFor, createOrg, createRestaurantWithSurvey, createUser, resetDb, sessionFor } from "./helpers";

const PHONE = "5512345678";

beforeEach(async () => {
  await resetDb();
  process.env.WHATSAPP_DRY_RUN = "1";
  dryRunOutbox.length = 0;
});
afterEach(() => {
  delete process.env.WHATSAPP_DRY_RUN;
});
afterAll(resetDb);

async function chain() {
  const org = await createOrg("Cadena");
  const one = await createRestaurantWithSurvey("uno", "ACTIVE", org.id);
  const two = await createRestaurantWithSurvey("dos", "ACTIVE", org.id);
  await db.update(s.restaurants).set({ loyaltyPoints: 10 });
  const manager = await createUser(org.id, "gerente@c.test", "MANAGER", { restaurantIds: [one.restaurant.id] });
  return { org, one, two, manager: await sessionFor(manager.id) };
}

type R = Awaited<ReturnType<typeof createRestaurantWithSurvey>>;
const answer = (r: R, extra: Record<string, unknown> = {}) =>
  submitResponse(
    { id: randomUUID(), surveyId: r.survey.id, answers: answersFor(r.byMetric), phone: PHONE, ...extra },
    { channel: "QR" },
  );
const lastCode = () => dryRunOutbox.at(-1)!.code;

async function earnCode(r: R, phone = PHONE) {
  const res = await requestEarnCode({ surveyId: r.survey.id, phone, rateKey: `t:${randomUUID()}` });
  if (res.status !== "sent") throw new Error(`no se mandó: ${res.status}`);
  return res.otpId;
}

describe("ganar puntos con código de WhatsApp", () => {
  it("sin WhatsApp configurado no se pide código", async () => {
    delete process.env.WHATSAPP_DRY_RUN;
    const c = await chain();
    expect(await requestEarnCode({ surveyId: c.one.survey.id, phone: PHONE, rateKey: "x" })).toEqual({
      status: "not_required",
    });
    expect((await answer(c.one)).loyalty).toMatchObject({ status: "earned" });
  });

  it("manda el código al 52 + celular y solo da puntos con el código verificado", async () => {
    const c = await chain();
    const otpId = await earnCode(c.one);
    expect(dryRunOutbox.at(-1)).toMatchObject({ to: `52${PHONE}` });

    // Sin verificar: la encuesta se guarda, sin puntos.
    expect((await answer(c.one, { loyaltyOtpId: otpId })).loyalty).toEqual({ status: "unverified" });
    expect((await answer(c.one)).loyalty).toEqual({ status: "unverified" });

    expect(await verifyEarnCode(otpId, "000000" === lastCode() ? "111111" : "000000")).toEqual({
      status: "wrong_code",
      attemptsLeft: 4,
    });
    expect(await verifyEarnCode(otpId, lastCode())).toEqual({ status: "verified" });
    expect((await answer(c.one, { loyaltyOtpId: otpId })).loyalty).toEqual({ status: "earned", points: 10, balance: 10 });

    // El mismo código no sirve dos veces (otra sucursal, mismo día).
    expect((await answer(c.two, { loyaltyOtpId: otpId })).loyalty).toEqual({ status: "unverified" });
    const [{ n }] = await db.select({ n: count() }).from(s.responses);
    expect(n).toBe(4);
  });

  it("el código es de ese celular y esa sucursal", async () => {
    const c = await chain();
    const otpId = await earnCode(c.one);
    await verifyEarnCode(otpId, lastCode());
    expect((await answer(c.two, { loyaltyOtpId: otpId })).loyalty).toEqual({ status: "unverified" });
    expect((await answer(c.one, { loyaltyOtpId: otpId, phone: "3312345678" })).loyalty).toEqual({ status: "unverified" });
    expect((await answer(c.one, { loyaltyOtpId: otpId })).loyalty).toMatchObject({ status: "earned" });
  });

  it("5 intentos fallidos invalidan el código", async () => {
    const c = await chain();
    const otpId = await earnCode(c.one);
    const wrong = lastCode() === "123456" ? "654321" : "123456";
    for (let i = 0; i < 4; i++) await verifyEarnCode(otpId, wrong);
    expect(await verifyEarnCode(otpId, wrong)).toEqual({ status: "too_many_attempts" });
    expect(await verifyEarnCode(otpId, lastCode())).toEqual({ status: "too_many_attempts" });
  });

  it("un código vencido no sirve", async () => {
    const c = await chain();
    const otpId = await earnCode(c.one);
    await db.update(s.loyaltyOtps).set({ expiresAt: new Date(Date.now() - 1000) });
    expect(await verifyEarnCode(otpId, lastCode())).toEqual({ status: "expired" });
  });

  it("si ya ganó hoy en la sucursal no gasta un mensaje", async () => {
    const c = await chain();
    const otpId = await earnCode(c.one);
    await verifyEarnCode(otpId, lastCode());
    await answer(c.one, { loyaltyOtpId: otpId });
    const sent = dryRunOutbox.length;
    expect(await requestEarnCode({ surveyId: c.one.survey.id, phone: PHONE, rateKey: "x" })).toEqual({
      status: "already_today",
      balance: 10,
    });
    expect(dryRunOutbox.length).toBe(sent);
  });

  it("máximo 3 códigos por celular cada 10 minutos", async () => {
    const c = await chain();
    for (let i = 0; i < 3; i++) await earnCode(c.one);
    expect(await requestEarnCode({ surveyId: c.one.survey.id, phone: PHONE, rateKey: "otro" })).toMatchObject({
      status: "rate_limited",
    });
  });

  it("los endpoints del comensal funcionan de punta a punta", async () => {
    const c = await chain();
    const req = (url: string, body: unknown) =>
      new Request(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": "10.9.9.9" },
        body: JSON.stringify(body),
      });
    const r1 = await requestRoute(req("http://x/api/loyalty/code", { surveyId: c.one.survey.id, phone: "55 1234 5678" }));
    const sent = (await r1.json()) as { status: string; otpId: string; maskedPhone: string };
    expect(sent).toMatchObject({ status: "sent", maskedPhone: "•• •••• 5678" });
    const r2 = await verifyRoute(req("http://x/api/loyalty/code/verify", { otpId: sent.otpId, code: lastCode() }));
    expect(await r2.json()).toEqual({ status: "verified" });
  });
});

describe("canjear con código de WhatsApp", () => {
  async function withPoints() {
    const c = await chain();
    const otpId = await earnCode(c.one);
    await verifyEarnCode(otpId, lastCode());
    await answer(c.one, { loyaltyOtpId: otpId });
    const [reward] = await db
      .insert(s.loyaltyRewards)
      .values({ organizationId: c.org.id, name: "Postre", pointsCost: 10 })
      .returning();
    const [other] = await db
      .insert(s.loyaltyRewards)
      .values({ organizationId: c.org.id, name: "Bebida", pointsCost: 5 })
      .returning();
    return { ...c, reward, other };
  }

  it("sin código no se canjea; con el código del cliente sí, una sola vez", async () => {
    const c = await withPoints();
    const base = { phone: PHONE, restaurantId: c.one.restaurant.id, rewardId: c.reward.id };
    await expect(redeemReward(c.manager, base)).rejects.toThrow("código");

    const sent = await requestRedeemCode(c.manager, base);
    if (sent.status !== "sent") throw new Error(sent.status);
    const wrong = lastCode() === "000000" ? "111111" : "000000";
    await expect(redeemReward(c.manager, { ...base, otpId: sent.otpId, code: wrong })).rejects.toThrow("Le quedan 4 intentos");
    // El intento fallido quedó guardado aunque el canje falló.
    const [otp] = await db.select().from(s.loyaltyOtps).where(eq(s.loyaltyOtps.id, sent.otpId));
    expect(otp.attempts).toBe(1);

    const r = await redeemReward(c.manager, { ...base, otpId: sent.otpId, code: lastCode() });
    expect(r.balance).toBe(0);
    await expect(redeemReward(c.manager, { ...base, otpId: sent.otpId, code: lastCode() })).rejects.toBeInstanceOf(LoyaltyError);
  });

  it("el código es para ese premio y esa sucursal", async () => {
    const c = await withPoints();
    const sent = await requestRedeemCode(c.manager, {
      phone: PHONE,
      restaurantId: c.one.restaurant.id,
      rewardId: c.other.id,
    });
    if (sent.status !== "sent") throw new Error(sent.status);
    await expect(
      redeemReward(c.manager, {
        phone: PHONE,
        restaurantId: c.one.restaurant.id,
        rewardId: c.reward.id,
        otpId: sent.otpId,
        code: lastCode(),
      }),
    ).rejects.toThrow("otro canje");
    expect(await getBalance(c.org.id, PHONE)).toBe(10);
  });

  it("no manda código si no le alcanzan los puntos", async () => {
    const c = await chain();
    const [reward] = await db
      .insert(s.loyaltyRewards)
      .values({ organizationId: c.org.id, name: "Postre", pointsCost: 10 })
      .returning();
    await expect(
      requestRedeemCode(c.manager, { phone: PHONE, restaurantId: c.one.restaurant.id, rewardId: reward.id }),
    ).rejects.toThrow("No le alcanza");
    expect(dryRunOutbox).toHaveLength(0);
  });
});

describe("webhook de WhatsApp", () => {
  it("se verifica con el token y guarda el estado de entrega con firma válida", async () => {
    process.env.WHATSAPP_VERIFY_TOKEN = "tok";
    process.env.WHATSAPP_APP_SECRET = "secreto";
    const ok = await webhookGet(
      new Request("http://x/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=tok&hub.challenge=123"),
    );
    expect(await ok.text()).toBe("123");
    const bad = await webhookGet(new Request("http://x/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=no"));
    expect(bad.status).toBe(403);

    const c = await chain();
    const otpId = await earnCode(c.one);
    await db.update(s.loyaltyOtps).set({ waMessageId: "wamid.1" }).where(eq(s.loyaltyOtps.id, otpId));
    const body = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: "wamid.1", status: "delivered" }] } }] }] });
    const sig = "sha256=" + createHmac("sha256", "secreto").update(body).digest("hex");
    expect(
      (await webhookPost(new Request("http://x", { method: "POST", body, headers: { "x-hub-signature-256": "sha256=00" } })))
        .status,
    ).toBe(401);
    expect(
      (await webhookPost(new Request("http://x", { method: "POST", body, headers: { "x-hub-signature-256": sig } }))).status,
    ).toBe(200);
    const [otp] = await db.select().from(s.loyaltyOtps).where(eq(s.loyaltyOtps.id, otpId));
    expect(otp.deliveryStatus).toBe("delivered");
    delete process.env.WHATSAPP_VERIFY_TOKEN;
    delete process.env.WHATSAPP_APP_SECRET;
  });
});
