import { createHmac, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as statusRoute } from "@/app/api/loyalty/code/status/route";
import { POST as webhookPost } from "@/app/api/whatsapp/webhook/route";
import { db } from "@/db";
import * as s from "@/db/schema";
import { requestEarnCode } from "@/lib/loyalty-otp";
import { submitResponse } from "@/lib/submit-response";
import { clearWhatsappBlock } from "@/lib/whatsapp";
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
