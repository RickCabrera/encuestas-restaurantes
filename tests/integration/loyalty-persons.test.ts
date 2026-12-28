import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as pairRoute } from "@/app/api/pos/sr/pair/route";
import { POST as syncRoute } from "@/app/api/pos/sr/sync/route";
import { db } from "@/db";
import * as s from "@/db/schema";
import { getBalance, kioskRedeemInfo, redeemRewardFromDevice } from "@/lib/loyalty";
import { hourInTz, rewardCostNow } from "@/lib/loyalty-night";
import { type PosGroup, personsForVisit, resolvePosClaims } from "@/lib/loyalty-pos";
import { buildLoyaltyRules } from "@/lib/loyalty-rules";
import { createAgentPairCode } from "@/lib/pos-agent";
import { getLoyaltyRules } from "@/lib/queries/public";
import { connectorRelease, publicBaseUrl } from "@/lib/sr-installer";
import { submitResponse } from "@/lib/submit-response";
import { answersFor, createOrg, createRestaurantWithSurvey, resetDb } from "./helpers";

// Puntos por persona desde SoftRestaurant (el Fogón: cada buffet cobrado es una persona, el del
// cumpleañero en $0 no cuenta; de noche los puntos valen la mitad al canjear).

vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));

beforeEach(resetDb);
afterAll(resetDb);

const PHONE = "5512345678";
const PHONE2 = "5587654321";

const buffet = (importe: number, cantidad = 1) => ({ clave: "BUF", nombre: "BUFFET ADULTO", cantidad, importe });
const drink = { clave: "REF", nombre: "REFRESCO", cantidad: 2, importe: 70 };

async function setup(over: Partial<typeof s.restaurants.$inferInsert> = {}) {
  const org = await createOrg("Fogón");
  const r = await createRestaurantWithSurvey("fogon", "ACTIVE", org.id);
  await db
    .update(s.restaurants)
    .set({
      loyaltyEarnMode: "POS",
      loyaltyPosBasis: "PERSONS",
      loyaltyPersonPoints: 1,
      loyaltyPersonProduct: "buffet",
      loyaltyEarnsPerDay: 5,
      ...over,
    })
    .where(eq(s.restaurants.id, r.restaurant.id));
  const [device] = await db.insert(s.devices).values({ restaurantId: r.restaurant.id, name: "T" }).returning();
  const { code } = await createAgentPairCode(r.restaurant.id, org.id);
  const res = await syncPost(pairRoute, { code });
  const { token } = (await res.json()) as { token: string };
  return { org, r, device, token };
}

const syncPost = (fn: (req: Request) => Promise<Response>, body: unknown, token?: string) =>
  fn(
    new Request("http://x/api", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }),
  );

type Ctx = Awaited<ReturnType<typeof setup>>;

/** El comensal deja su celular en la mesa y, después, el conector manda la cuenta cobrada. */
async function visit(
  c: Ctx,
  o: { phones: string[]; partidas?: unknown[] | null; comensales?: number; closedAt?: Date; total?: number; mesa?: string },
) {
  const closed = o.closedAt ?? new Date();
  const mesa = o.mesa ?? "7";
  for (const phone of o.phones) {
    await submitResponse(
      {
        id: randomUUID(),
        surveyId: c.r.survey.id,
        answers: answersFor(c.r.byMetric),
        tableRef: mesa,
        phone,
        submittedAt: new Date(closed.getTime() - 10 * 60_000).toISOString(),
      },
      { channel: "KIOSK", deviceId: c.device.id, restaurantId: c.r.restaurant.id },
    );
  }
  const total = o.total ?? 1000;
  const checkRow: Record<string, unknown> = {
    key: `F${mesa}-${closed.getTime()}`,
    folio: `F${mesa}`,
    mesa,
    abiertoAt: new Date(closed.getTime() - 60 * 60_000).toISOString(),
    cerradoAt: closed.toISOString(),
    comensales: o.comensales ?? 1,
    total,
    propina: 0,
    cancelado: false,
    pagos: [{ forma: "EFECTIVO", monto: total }],
  };
  if (o.partidas !== null) checkRow.partidas = o.partidas ?? [];
  const res = await syncPost(syncRoute, { capturedAt: new Date().toISOString(), checks: [checkRow], open: [] }, c.token);
  expect(res.status).toBe(200);
  await db.update(s.loyaltyPosClaims).set({ nextCheckAt: new Date(0) });
  await resolvePosClaims(c.r.restaurant.id, { now: new Date(Math.max(Date.now(), closed.getTime()) + 60_000) });
}

/** Un instante de hoy a esa hora local (America/Mexico_City, UTC-6). */
const localToday = (h: number, m = 0) => {
  const d = new Date();
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Mexico_City" }).format(d);
  return new Date(`${ymd}T${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:00-06:00`);
};

describe("personas de una visita", () => {
  const group = (checks: Partial<PosGroup["checks"][number]>[]): PosGroup => ({
    ref: "x",
    folios: ["1"],
    totalCents: 0,
    parts: 1,
    shareCents: 0,
    checks: checks.map((c) => ({
      folio: "1",
      mesa: "7",
      abiertoAt: "2026-12-28T18:00:00Z",
      cerradoAt: "2026-12-28T19:00:00Z",
      comensales: 1,
      total: "100",
      cancelado: false,
      pagos: [],
      ...c,
    })),
  });
  const rule = { personPoints: 1, product: "BUFFET", nightFromHour: null, nightPercent: 100 };
  const line = (nombre: string, cantidad: number, importeCents: number) => ({ clave: null, nombre, cantidad, importeCents });

  it("cada buffet cobrado es una persona; el del cumpleañero en $0 no cuenta", () => {
    const r = personsForVisit(
      group([{ partidas: [line("Buffet adulto", 4, 159_600), line("BUFFET ADULTO", 1, 0), line("Refresco", 3, 10_500)] }]),
      rule,
    );
    expect(r).toMatchObject({ persons: 4, free: 1, source: "products", tenths: 40 });
  });

  it("suma las cuentas divididas de la mesa y no distingue acentos ni mayúsculas", () => {
    const r = personsForVisit(
      group([{ partidas: [line("búffet niño", 2, 50_000)] }, { partidas: [line("BUFFET", 1, 39_900)] }]),
      { ...rule, product: "Buffet" },
    );
    expect(r.persons).toBe(3);
  });

  it("sin productos (Yo Controlo o conector viejo) usa los comensales que capturó el mesero", () => {
    expect(personsForVisit(group([{ comensales: 5 }]), rule)).toMatchObject({ persons: 5, source: "guests" });
    expect(
      personsForVisit(group([{ comensales: 3, partidas: [line("BUFFET", 9, 1)] }]), { ...rule, product: null }),
    ).toMatchObject({
      persons: 3,
      source: "guests",
    });
  });

  it("de noche cada persona puede dar menos (si así se configura)", () => {
    // 19:00 UTC = 13:00 en México: no es de noche.
    const day = personsForVisit(group([{ comensales: 3 }]), { ...rule, nightFromHour: 18, nightPercent: 50 });
    expect(day).toMatchObject({ night: false, tenths: 30 });
    const night = personsForVisit(group([{ comensales: 3, cerradoAt: "2026-12-29T01:30:00Z" }]), {
      ...rule,
      nightFromHour: 18,
      nightPercent: 50,
    });
    expect(night).toMatchObject({ night: true, tenths: 15 });
    expect(hourInTz(new Date("2026-12-29T01:30:00Z"))).toBe(19);
  });
});

describe("puntos por persona desde el conector", () => {
  it("todos los puntos de la mesa son para el primer celular; los demás no ganan", async () => {
    const c = await setup();
    await visit(c, { phones: [PHONE, PHONE2], partidas: [buffet(1596, 4), buffet(0), drink], comensales: 6 });
    expect(await getBalance(c.org.id, PHONE)).toBe(4);
    expect(await getBalance(c.org.id, PHONE2)).toBe(0);
    const claims = await db.select().from(s.loyaltyPosClaims);
    expect(claims.find((x) => x.phone === PHONE2)?.status).toBe("LIMIT");
    const [receipt] = await db.select().from(s.loyaltyReceipts);
    expect(receipt.posDetail).toMatchObject({ basis: "PERSONS", persons: 4, free: 1, source: "products" });
  });

  it("opción: cada celular gana lo de una persona, hasta tantas personas como haya", async () => {
    const c = await setup({ loyaltyPersonShare: "EACH", loyaltyPersonPoints: 2 });
    await visit(c, { phones: [PHONE, PHONE2, "5511112222"], partidas: [buffet(798, 2)] });
    expect(await getBalance(c.org.id, PHONE)).toBe(2);
    expect(await getBalance(c.org.id, PHONE2)).toBe(2);
    expect(await getBalance(c.org.id, "5511112222")).toBe(0);
  });

  it("una mesa donde solo comió el cumpleañero no da puntos", async () => {
    const c = await setup();
    await visit(c, { phones: [PHONE], partidas: [buffet(0), drink], total: 70 });
    expect(await getBalance(c.org.id, PHONE)).toBe(0);
    const [claim] = await db.select().from(s.loyaltyPosClaims);
    expect(claim.status).toBe("NO_MATCH");
  });

  it("con un conector viejo (sin productos) cuenta las personas que capturó el mesero", async () => {
    const c = await setup();
    await visit(c, { phones: [PHONE], partidas: null, comensales: 3 });
    expect(await getBalance(c.org.id, PHONE)).toBe(3);
  });

  it("el medio punto de noche se guarda y se suma cuando junta uno entero", async () => {
    // Desde las 0 h: toda la jornada cuenta como noche (la hora exacta se prueba arriba).
    const c = await setup({ loyaltyNightFromHour: 0, loyaltyNightEarnPercent: 50, loyaltyEarnsPerDay: 5 });
    await visit(c, { phones: [PHONE], partidas: [buffet(450, 1)], mesa: "1" });
    expect(await getBalance(c.org.id, PHONE)).toBe(0);
    await visit(c, { phones: [PHONE], partidas: [buffet(1350, 3)], mesa: "2" });
    // 0.5 + 1.5 = 2 puntos.
    expect(await getBalance(c.org.id, PHONE)).toBe(2);
    const [f] = await db.select().from(s.loyaltyPointFractions);
    expect(f.tenths).toBe(0);
  });
});

describe("horario de noche al canjear", () => {
  it("el premio cuesta el doble cuando cada punto vale la mitad", () => {
    const night = { fromHour: 18, redeemPercent: 50 };
    expect(rewardCostNow(10, night, localToday(17, 59))).toBe(10);
    expect(rewardCostNow(10, night, localToday(18, 0))).toBe(20);
    expect(rewardCostNow(10, { fromHour: null, redeemPercent: 50 }, localToday(20))).toBe(10);
    expect(rewardCostNow(7, { fromHour: 18, redeemPercent: 30 }, localToday(19))).toBe(24);
  });

  it("la tablet cobra lo que cuesta en ese momento", async () => {
    const c = await setup({ loyaltyNightFromHour: 0, loyaltyNightRedeemPercent: 50 });
    await db.insert(s.loyaltyTransactions).values({
      restaurantId: c.r.restaurant.id,
      phone: PHONE,
      kind: "ADJUST",
      points: 25,
      note: "prueba",
    });
    const [reward] = await db
      .insert(s.loyaltyRewards)
      .values({ organizationId: c.org.id, name: "Buffet gratis", pointsCost: 10 })
      .returning();
    const device = { id: c.device.id, name: "T", restaurantId: c.r.restaurant.id, organizationId: c.org.id };
    const info = await kioskRedeemInfo(device, PHONE);
    expect(info.nightPricing).toBe(true);
    expect(info.rewards[0].pointsCost).toBe(20);
    const done = await redeemRewardFromDevice(device, { phone: PHONE, rewardId: reward.id });
    expect(done.balance).toBe(5);
  });
});

describe("reglas del juego", () => {
  it("salen de la configuración del Fogón", async () => {
    const c = await setup({
      loyaltyNightFromHour: 18,
      loyaltyNightRedeemPercent: 50,
      loyaltyEarnsPerDay: 1,
      loyaltyRules: "No aplica con otras promociones\n- Válido solo en Orizaba",
    });
    await db.insert(s.loyaltyRewards).values({ organizationId: c.org.id, name: "Buffet gratis", pointsCost: 10 });
    const rules = await getLoyaltyRules(c.r.restaurant.id);
    const text = rules!.rules.join(" | ");
    expect(text).toContain("Ganas 1 punto por cada persona de tu mesa (cada buffet que se cobra cuenta como una persona)");
    expect(text).toContain("para quien deja su celular primero");
    expect(text).not.toContain("cumpleañero");
    expect(text).not.toContain("$0");
    expect(text).toContain("Desde las 6 de la tarde, al canjear, cada punto vale la mitad");
    expect(text).toContain("vencen a los 3 meses");
    expect(text).toContain("Premio: Buffet gratis, por 10 puntos.");
    expect(text).toContain("No aplica con otras promociones.");
    expect(text).toContain("Válido solo en Orizaba.");
    expect(rules!.privacy.join(" ")).toContain("No te enviamos publicidad");
  });

  it("modo de puntos fijos", () => {
    const r = buildLoyaltyRules({
      restaurantName: "X",
      mode: "FIXED",
      fixedPoints: 5,
      spend: { pesos: 100, points: 10 },
      basis: "SPEND",
      personPoints: 1,
      personProduct: null,
      nightFromHour: null,
      nightEarnPercent: 100,
      nightRedeemPercent: 100,
      earnsPerDay: 2,
      expiryMonths: 0,
      splitBills: false,
      rewards: [],
      extra: null,
    });
    expect(r.rules[0]).toBe("Ganas 5 puntos cada vez que contestas la encuesta y dejas tu celular.");
    expect(r.rules.join(" ")).not.toContain("vencen");
  });
});

describe("conector que se actualiza solo", () => {
  it("cada envío contesta con la versión vigente y la huella del script", async () => {
    const c = await setup();
    const res = await syncPost(syncRoute, { capturedAt: new Date().toISOString(), checks: [] }, c.token);
    const body = (await res.json()) as { agentVersion: string; agentSha256: string };
    expect(body.agentVersion).toBe("1.1.0");
    expect(body.agentSha256).toMatch(/^[0-9a-f]{64}$/);
    // La huella es la del archivo que sirve ESTE servidor (con su dirección adentro).
    expect(connectorRelease(publicBaseUrl(new Request("http://x/api"))).sha256).toBe(body.agentSha256);
  });
});

describe("mesa recién cobrada", () => {
  it("al llegar la cuenta cobrada, la encuesta que esperaba su siguiente revisión se revisa ya", async () => {
    const c = await setup();
    const submittedAt = new Date(Date.now() - 70 * 60_000);
    await submitResponse(
      {
        id: randomUUID(),
        surveyId: c.r.survey.id,
        answers: answersFor(c.r.byMetric),
        tableRef: "22",
        phone: PHONE,
        submittedAt: submittedAt.toISOString(),
      },
      { channel: "KIOSK", deviceId: c.device.id, restaurantId: c.r.restaurant.id },
    );
    // Llevaba más de una hora abierta: la siguiente revisión quedó a 15 minutos.
    await db.update(s.loyaltyPosClaims).set({ attempts: 8, nextCheckAt: new Date(Date.now() + 15 * 60_000) });
    const closed = new Date();
    const res = await syncPost(
      syncRoute,
      {
        capturedAt: closed.toISOString(),
        checks: [
          {
            key: "F41",
            folio: "41",
            mesa: "22",
            abiertoAt: new Date(submittedAt.getTime() - 5 * 60_000).toISOString(),
            cerradoAt: closed.toISOString(),
            comensales: 4,
            total: 75000,
            propina: 0,
            cancelado: false,
            pagos: [{ forma: "EFECTIVO", monto: 75000 }],
            partidas: [buffet(25000, 3), buffet(0)],
          },
        ],
        open: [],
      },
      c.token,
    );
    expect(res.status).toBe(200);
    const [claim] = await db.select().from(s.loyaltyPosClaims);
    expect(claim.nextCheckAt.getTime()).toBeLessThanOrEqual(Date.now());
    await resolvePosClaims(c.r.restaurant.id);
    expect(await getBalance(c.org.id, PHONE)).toBe(3);
  });
});
