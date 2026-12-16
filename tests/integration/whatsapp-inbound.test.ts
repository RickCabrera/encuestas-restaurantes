import { createHmac, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as statusRoute } from "@/app/api/loyalty/code/status/route";
import { POST as webhookPost } from "@/app/api/whatsapp/webhook/route";
import { db } from "@/db";
import * as s from "@/db/schema";
import { requestEarnCode } from "@/lib/loyalty-otp";
import { submitResponse } from "@/lib/submit-response";
import { clearWhatsappBlock } from "@/lib/whatsapp";
import { POST as kioskRedeemPost, GET as kioskRedeemGet } from "@/app/api/kiosk/redeem/route";
import { randomToken, sha256 } from "@/lib/crypto";
import { getBalance } from "@/lib/loyalty";
import { answersFor, createOrg, createRestaurantWithSurvey, resetDb } from "./helpers";

const PHONE = "5512345678";
const SECRET = "secreto-de-la-app";
let sent: { to: string; text: string }[] = [];

beforeEach(async () => {
  await resetDb();
  clearWhatsappBlock();
  vi.stubEnv("WHATSAPP_TOKEN", "token");
  vi.stubEnv("WHATSAPP_PHONE_NUMBER_ID", "1516716391521288");
  vi.stubEnv("WHATSAPP_INBOUND_NUMBER", "522285275231");
  vi.stubEnv("WHATSAPP_APP_SECRET", SECRET);
  sent = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const b = JSON.parse(String(init?.body ?? "{}")) as { to?: string; type?: string; text?: { body: string } };
      if (b.type === "text") sent.push({ to: b.to!, text: b.text!.body });
      // Una plantilla nunca debe mandarse en este modo.
      if (b.type === "template") throw new Error("no debe mandar plantillas");
      return new Response(JSON.stringify({ messages: [{ id: "wamid.x" }] }), { status: 200 });
    }),
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
afterAll(resetDb);

async function setup() {
  const org = await createOrg("Cadena");
  const r = await createRestaurantWithSurvey("uno", "ACTIVE", org.id);
  await db.update(s.restaurants).set({ loyaltyPoints: 10 });
  return r;
}

/** Mensaje que llega al WhatsApp de Cuéntanos, firmado como lo firma Meta. */
async function incoming(fromWaId: string, text: string) {
  const body = JSON.stringify({
    entry: [{ changes: [{ value: { messages: [{ from: fromWaId, id: randomUUID(), type: "text", text: { body: text } }] } }] }],
  });
  const sig = "sha256=" + createHmac("sha256", SECRET).update(body).digest("hex");
  return webhookPost(
    new Request("http://x/api/whatsapp/webhook", { method: "POST", body, headers: { "x-hub-signature-256": sig } }),
  );
}

const status = async (otpId: string, remember = false) =>
  statusRoute(new Request(`http://x/api/loyalty/code/status?otpId=${otpId}${remember ? "&remember=1" : ""}`));

describe("confirmación al revés: el comensal manda el mensaje", () => {
  it("con el mensaje desde su WhatsApp se confirma, gana puntos y se le contesta gratis", async () => {
    const r = await setup();
    const req = await requestEarnCode({ surveyId: r.survey.id, phone: PHONE, rateKey: "x" });
    if (req.status !== "inbound") throw new Error(req.status);
    expect(req.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(req.waLink).toBe(`https://wa.me/522285275231?text=${encodeURIComponent(`Hola Cuéntanos, mi código es ${req.code}`)}`);
    expect(await (await status(req.otpId)).json()).toEqual({ status: "pending" });

    // WhatsApp manda los números de México como 521 + 10 dígitos.
    expect((await incoming(`521${PHONE}`, `Hola Cuéntanos, mi código es ${req.code}`)).status).toBe(200);
    expect(sent).toEqual([{ to: `521${PHONE}`, text: expect.stringContaining("Confirmamos tu número") }]);

    const st = await status(req.otpId, true);
    expect(await st.json()).toEqual({ status: "verified" });
    expect(st.headers.get("set-cookie")).toMatch(/cuentanos_celular=/);

    const res = await submitResponse(
      { id: randomUUID(), surveyId: r.survey.id, answers: answersFor(r.byMetric), phone: PHONE, loyaltyOtpId: req.otpId },
      { channel: "QR" },
    );
    expect(res.loyalty).toMatchObject({ status: "earned", balance: 10 });
  });

  it("desde otro WhatsApp no se confirma y se le explica", async () => {
    const r = await setup();
    const req = await requestEarnCode({ surveyId: r.survey.id, phone: PHONE, rateKey: "x" });
    if (req.status !== "inbound") throw new Error(req.status);
    await incoming("5215599990000", `mi código es ${req.code.toLowerCase()}`);
    expect(sent[0].text).toMatch(/no es el número que escribiste.*5678/);
    expect(await (await status(req.otpId)).json()).toEqual({ status: "pending" });
  });

  it("un mensaje cualquiera recibe una explicación, sin confirmar nada", async () => {
    await setup();
    await incoming(`521${PHONE}`, "Hola, ¿a qué hora abren?");
    expect(sent[0].text).toMatch(/solo para confirmar los puntos/);
  });

  it("sin firma válida de Meta no se acepta (nadie puede fingir un número)", async () => {
    const r = await setup();
    const req = await requestEarnCode({ surveyId: r.survey.id, phone: PHONE, rateKey: "x" });
    if (req.status !== "inbound") throw new Error(req.status);
    const body = JSON.stringify({
      entry: [{ changes: [{ value: { messages: [{ from: `521${PHONE}`, id: "1", type: "text", text: { body: req.code } }] } }] }],
    });
    const res = await webhookPost(
      new Request("http://x", { method: "POST", body, headers: { "x-hub-signature-256": "sha256=00" } }),
    );
    expect(res.status).toBe(401);
    expect(await (await status(req.otpId)).json()).toEqual({ status: "pending" });
  });

  it("sin WHATSAPP_APP_SECRET no se usa este modo (no se podrían validar los mensajes)", async () => {
    vi.stubEnv("WHATSAPP_APP_SECRET", "");
    const r = await setup();
    const req = await requestEarnCode({ surveyId: r.survey.id, phone: PHONE, rateKey: "x" });
    expect(req.status).not.toBe("inbound");
  });
});

describe("con las respuestas apagadas (WHATSAPP_INBOUND_REPLY=0)", () => {
  it("confirma igual, pero no le contesta por WhatsApp", async () => {
    vi.stubEnv("WHATSAPP_INBOUND_REPLY", "0");
    const r = await setup();
    const req = await requestEarnCode({ surveyId: r.survey.id, phone: PHONE, rateKey: "x" });
    if (req.status !== "inbound") throw new Error(req.status);
    await incoming(`521${PHONE}`, req.code);
    expect(sent).toEqual([]);
    expect(await (await status(req.otpId)).json()).toEqual({ status: "verified" });
  });
});

describe("el número se confirma una sola vez", () => {
  it("después de confirmar con WhatsApp, en la tablet ya no se le pide otra vez para ganar", async () => {
    const r = await setup();
    const first = await requestEarnCode({ surveyId: r.survey.id, phone: PHONE, rateKey: "tablet" });
    if (first.status !== "inbound") throw new Error(first.status);
    await incoming(`521${PHONE}`, first.code);
    // Otro día, en la tablet (sin cookie de celular): directo, sin QR.
    const again = await requestEarnCode({ surveyId: r.survey.id, phone: PHONE, rateKey: "tablet" });
    expect(again.status).toBe("trusted");
    // Si la cadena elige confirmar cada vez, se le vuelve a pedir.
    await db
      .update(s.organizations)
      .set({ loyaltyVerifyEachEarn: true })
      .where(eq(s.organizations.id, r.restaurant.organizationId));
    expect((await requestEarnCode({ surveyId: r.survey.id, phone: PHONE, rateKey: "tablet" })).status).toBe("inbound");
    await db
      .update(s.organizations)
      .set({ loyaltyVerifyEachEarn: false })
      .where(eq(s.organizations.id, r.restaurant.organizationId));
    // Un número que nunca confirmó sigue pidiendo WhatsApp.
    expect((await requestEarnCode({ surveyId: r.survey.id, phone: "5599990000", rateKey: "tablet" })).status).toBe("inbound");
  });
});

describe("canjear desde la tablet", () => {
  async function tablet() {
    const r = await setup();
    const token = randomToken();
    await db
      .insert(s.devices)
      .values({ restaurantId: r.restaurant.id, name: "Caja", tokenHash: sha256(token), pairedAt: new Date() });
    await db.insert(s.loyaltyTransactions).values({ restaurantId: r.restaurant.id, phone: PHONE, kind: "ADJUST", points: 120 });
    const [reward] = await db
      .insert(s.loyaltyRewards)
      .values({ organizationId: r.restaurant.organizationId, name: "Postre", pointsCost: 100 })
      .returning();
    const call = (body: unknown) =>
      kioskRedeemPost(
        new Request("http://x/api/kiosk/redeem", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
      );
    const poll = (otpId: string) =>
      kioskRedeemGet(new Request(`http://x/api/kiosk/redeem?otpId=${otpId}`, { headers: { authorization: `Bearer ${token}` } }));
    return { r, reward, call, poll };
  }

  it("con el celular ve saldo y premios, el comensal confirma con WhatsApp y se canjea", async () => {
    const t = await tablet();
    const info = await (await t.call({ step: "info", phone: PHONE })).json();
    expect(info).toMatchObject({ balance: 120, rewards: [{ id: t.reward.id, name: "Postre", pointsCost: 100 }] });

    const req = await (await t.call({ step: "request", phone: PHONE, rewardId: t.reward.id })).json();
    expect(req.status).toBe("inbound");
    // Sin confirmar no se puede canjear.
    expect((await t.call({ step: "redeem", phone: PHONE, rewardId: t.reward.id, otpId: req.otpId })).status).toBe(422);
    expect(await (await t.poll(req.otpId)).json()).toEqual({ status: "pending" });

    await incoming(`521${PHONE}`, `Hola Cuéntanos, mi código es ${req.code}`);
    expect(await (await t.poll(req.otpId)).json()).toEqual({ status: "verified" });
    const done = await (await t.call({ step: "redeem", phone: PHONE, rewardId: t.reward.id, otpId: req.otpId })).json();
    expect(done).toEqual({ ok: true, balance: 20, rewardName: "Postre" });
    expect(await getBalance(t.r.restaurant.organizationId, PHONE)).toBe(20);
    const [tx] = await db.select().from(s.loyaltyTransactions).where(eq(s.loyaltyTransactions.kind, "REDEEM"));
    expect(tx.createdByName).toBe("Tablet · Caja");
    // La confirmación es de un solo uso.
    expect((await t.call({ step: "redeem", phone: PHONE, rewardId: t.reward.id, otpId: req.otpId })).status).toBe(422);
  });

  it("canjear pide confirmar cada vez, aunque el número ya esté verificado", async () => {
    const t = await tablet();
    const earn = await requestEarnCode({ surveyId: t.r.survey.id, phone: PHONE, rateKey: "x" });
    if (earn.status !== "inbound") throw new Error(earn.status);
    await incoming(`521${PHONE}`, earn.code);
    const req = await (await t.call({ step: "request", phone: PHONE, rewardId: t.reward.id })).json();
    expect(req.status).toBe("inbound");
  });

  it("no deja pedir un premio que no le alcanza ni usar una tablet sin vincular", async () => {
    const t = await tablet();
    await db.update(s.loyaltyRewards).set({ pointsCost: 500 });
    const res = await t.call({ step: "request", phone: PHONE, rewardId: t.reward.id });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatch(/No le alcanza/);
    const anon = await kioskRedeemPost(
      new Request("http://x/api/kiosk/redeem", { method: "POST", body: JSON.stringify({ step: "info", phone: PHONE }) }),
    );
    expect(anon.status).toBe(401);
  });
});
