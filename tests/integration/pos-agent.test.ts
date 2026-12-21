import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as pairRoute } from "@/app/api/pos/sr/pair/route";
import { POST as syncRoute } from "@/app/api/pos/sr/sync/route";
import { db } from "@/db";
import * as s from "@/db/schema";
import { getBalance } from "@/lib/loyalty";
import { resolvePosClaims } from "@/lib/loyalty-pos";
import { createAgentPairCode, localTableChecks } from "@/lib/pos-agent";
import { submitResponse } from "@/lib/submit-response";
import { answersFor, createOrg, createRestaurantWithSurvey, resetDb } from "./helpers";

// after() solo existe dentro de una petición real; aquí la acreditación se corre a mano.
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: () => {},
}));

beforeEach(resetDb);
afterAll(resetDb);

const T0 = new Date("2026-12-20T20:00:00Z");
const at = (m: number) => new Date(T0.getTime() + m * 60_000).toISOString();

async function setup() {
  const org = await createOrg("Cadena SR");
  const r = await createRestaurantWithSurvey("sr", "ACTIVE", org.id);
  await db
    .update(s.restaurants)
    .set({ loyaltyEarnMode: "POS", loyaltySpendPesos: 100, loyaltySpendPoints: 10, loyaltyEarnsPerDay: 5 })
    .where(eq(s.restaurants.id, r.restaurant.id));
  const [device] = await db.insert(s.devices).values({ restaurantId: r.restaurant.id, name: "T" }).returning();
  return { org, r, device };
}

const post = (fn: (req: Request) => Promise<Response>, body: unknown, token?: string) =>
  fn(
    new Request("http://x/api", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }),
  );

async function pair(restaurantId: string, organizationId: string) {
  const { code } = await createAgentPairCode(restaurantId, organizationId);
  const res = await post(pairRoute, { code });
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

const check = (key: string, mesa: string, total: number, o: Record<string, unknown> = {}) => ({
  key,
  folio: key,
  mesa,
  abiertoAt: at(-60),
  cerradoAt: at(20),
  comensales: 2,
  total,
  propina: 0,
  cancelado: false,
  pagos: [{ forma: "EFECTIVO", monto: total }],
  ...o,
});

describe("conector directo de SoftRestaurant", () => {
  it("el código se cambia una sola vez por la llave", async () => {
    const c = await setup();
    const { code } = await createAgentPairCode(c.r.restaurant.id, c.org.id);
    const ok = await post(pairRoute, { code });
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { token: string; restaurantName: string };
    expect(body.token.startsWith("csr_")).toBe(true);
    expect(body.restaurantName).toBe(c.r.restaurant.name);
    expect((await post(pairRoute, { code })).status).toBe(404);
    expect((await post(pairRoute, { code: "12" })).status).toBe(400);
  });

  it("sin llave o con llave falsa: 401", async () => {
    expect((await post(syncRoute, { capturedAt: at(0), checks: [] })).status).toBe(401);
    expect((await post(syncRoute, { capturedAt: at(0), checks: [] }, "csr_falsa")).status).toBe(401);
  });

  it("guarda las cuentas por folio de ticket (reenviar no duplica; el corte no cambia la llave)", async () => {
    const c = await setup();
    const token = await pair(c.r.restaurant.id, c.org.id);
    const body = {
      agent: { version: "1.0.0", srVersion: "10.021800", database: "softrestaurant10", host: "CAJA" },
      capturedAt: at(25),
      checks: [check("21", "15", 800), check("22", "15-A", 350.5)],
      open: [{ mesa: "4", folio: null, abiertoAt: at(10), total: 60 }],
    };
    for (let i = 0; i < 3; i++) expect((await post(syncRoute, body, token)).status).toBe(200);
    const rows = await db.select().from(s.posChecks);
    expect(rows).toHaveLength(2);
    expect(rows.find((x) => x.checkKey === "22")).toMatchObject({ totalCents: 35_050, mesa: "15-A", guests: 2 });
    const [r] = await db.select().from(s.restaurants).where(eq(s.restaurants.id, c.r.restaurant.id));
    expect(r.posAgentSeenAt).not.toBeNull();
    expect(r.posAgentInfo).toMatchObject({ database: "softrestaurant10", checks: 2, open: 1 });
    const data = await localTableChecks(c.r.restaurant.id, { mesa: "15", desde: new Date(at(-600)), hasta: new Date(at(600)) });
    expect(data.cuentas.map((x) => x.mesa).sort()).toEqual(["15", "15-A"]);
  });

  it("datos inválidos: 400 con el campo", async () => {
    const c = await setup();
    const token = await pair(c.r.restaurant.id, c.org.id);
    const res = await post(syncRoute, { capturedAt: at(0), checks: [{ key: "1" }] }, token);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toContain("checks.0");
  });

  it("de punta a punta: encuesta con mesa → el conector manda la cuenta cobrada → puntos", async () => {
    const c = await setup();
    const token = await pair(c.r.restaurant.id, c.org.id);
    const res = await submitResponse(
      {
        id: randomUUID(),
        surveyId: c.r.survey.id,
        answers: answersFor(c.r.byMetric),
        tableRef: "15",
        phone: "5512345678",
        submittedAt: new Date().toISOString(),
      },
      { channel: "KIOSK", deviceId: c.device.id, restaurantId: c.r.restaurant.id },
    );
    expect(res.loyalty).toEqual({ status: "pending" });
    const now = Date.now();
    const iso = (m: number) => new Date(now + m * 60_000).toISOString();
    await post(
      syncRoute,
      {
        capturedAt: iso(1),
        checks: [check("31", "15", 1000, { abiertoAt: iso(-60), cerradoAt: iso(1), comensales: 4 })],
        open: [],
      },
      token,
    );
    await db.update(s.loyaltyPosClaims).set({ nextCheckAt: new Date(now - 1000) });
    await resolvePosClaims(c.r.restaurant.id, { now: new Date(now + 2 * 60_000) });
    // $1,000 entre 4 comensales → $250 → 25 puntos.
    expect(await getBalance(c.org.id, "5512345678")).toBe(25);
  });
});
