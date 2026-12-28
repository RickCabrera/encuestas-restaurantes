import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/db";
import * as s from "@/db/schema";
import { getBalance, getMember } from "@/lib/loyalty";
import { matchVisit, type PosTableData, resolvePosClaims, tableKey } from "@/lib/loyalty-pos";
import { countReceiptsToReview, listReceipts, reviewReceipt } from "@/lib/loyalty-tickets";
import { getActiveRunnerSurvey } from "@/lib/queries/public";
import { submitResponse, SubmitError } from "@/lib/submit-response";
import { answersFor, createOrg, createRestaurantWithSurvey, createUser, resetDb, sessionFor } from "./helpers";

beforeEach(resetDb);
afterAll(resetDb);

const PHONE = "5512345678";
const PHONE2 = "5587654321";
const PHONE3 = "5511112222";
/** Un JPEG mínimo (las primeras bytes son las de JPEG; el servidor revisa eso y el tamaño). */
const JPEG = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(400, 7)]).toString("base64")}`;

async function setup(mode: s.LoyaltyEarnMode, over: Partial<typeof s.restaurants.$inferInsert> = {}) {
  const org = await createOrg("Cadena");
  const r = await createRestaurantWithSurvey("uno", "ACTIVE", org.id);
  await db
    .update(s.restaurants)
    .set({ loyaltyEarnMode: mode, loyaltySpendPesos: 100, loyaltySpendPoints: 10, loyaltyEarnsPerDay: 5, ...over })
    .where(eq(s.restaurants.id, r.restaurant.id));
  const [device] = await db.insert(s.devices).values({ restaurantId: r.restaurant.id, name: "Tablet 1" }).returning();
  const admin = await sessionFor((await createUser(org.id, "admin@c.test", "ADMIN")).id);
  return { org, r, device, admin };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const kiosk = (c: Setup, extra: Record<string, unknown> = {}, at = new Date()) =>
  submitResponse(
    {
      id: randomUUID(),
      surveyId: c.r.survey.id,
      answers: answersFor(c.r.byMetric),
      submittedAt: at.toISOString(),
      ...extra,
    },
    { channel: "KIOSK", deviceId: c.device.id, restaurantId: c.r.restaurant.id },
  );

describe("modo mesero: consumo + foto del ticket", () => {
  it("da puntos según el consumo, guarda el ticket y lo que leyó el OCR", async () => {
    const c = await setup("WAITER");
    const res = await kiosk(c, {
      phone: PHONE,
      tableRef: "5",
      spend: {
        amountCents: 35_000,
        photo: JPEG,
        capturedAt: new Date().toISOString(),
        ocr: { status: "MATCH", amounts: [35_000], totalGuess: 35_000 },
      },
    });
    expect(res.loyalty).toEqual({ status: "earned", points: 35, balance: 35 });
    const [rc] = await db.select().from(s.loyaltyReceipts);
    expect(rc).toMatchObject({
      source: "WAITER",
      amountCents: 35_000,
      points: 35,
      ocrStatus: "MATCH",
      tableRef: "5",
      photoMime: "image/jpeg",
    });
    const member = await getMember(c.admin, PHONE);
    expect(member?.history[0].spendCents).toBe(35_000);
  });

  it("quien gasta más gana más: $30 contra $10,000", async () => {
    const c = await setup("WAITER");
    await kiosk(c, { phone: PHONE, spend: { amountCents: 3_000, photo: JPEG } });
    await kiosk(c, { phone: PHONE2, spend: { amountCents: 1_000_000, photo: JPEG } });
    expect(await getBalance(c.org.id, PHONE)).toBe(3);
    expect(await getBalance(c.org.id, PHONE2)).toBe(1000);
  });

  it("los puntos los calcula el servidor con la tasa de la sucursal", async () => {
    const c = await setup("WAITER", { loyaltySpendPesos: 50, loyaltySpendPoints: 1 });
    const res = await kiosk(c, { phone: PHONE, spend: { amountCents: 25_000, photo: JPEG } });
    expect(res.loyalty).toMatchObject({ status: "earned", points: 5 });
  });

  it("sin ticket no hay puntos (aunque deje celular)", async () => {
    const c = await setup("WAITER", { loyaltyPoints: 50 });
    const res = await kiosk(c, { phone: PHONE });
    expect(res.loyalty).toBeNull();
    expect(await getBalance(c.org.id, PHONE)).toBe(0);
  });

  it("rechaza una foto que no es imagen", async () => {
    const c = await setup("WAITER");
    const fake = `data:image/jpeg;base64,${Buffer.from("<html>no soy foto</html>".repeat(10)).toString("base64")}`;
    await expect(kiosk(c, { phone: PHONE, spend: { amountCents: 10_000, photo: fake } })).rejects.toBeInstanceOf(SubmitError);
  });

  it("guarda el ticket aunque el comensal no deje celular (para auditoría)", async () => {
    const c = await setup("WAITER");
    await kiosk(c, {
      spend: { amountCents: 10_000, photo: JPEG, ocr: { status: "MISMATCH", amounts: [9_000], totalGuess: 9_000 } },
    });
    const [rc] = await db.select().from(s.loyaltyReceipts);
    expect(rc).toMatchObject({ points: 0, ocrStatus: "MISMATCH", ocrTotalCents: 9_000 });
  });

  it("el QR no da puntos en modo mesero (y la encuesta del QR no pide celular)", async () => {
    const c = await setup("WAITER");
    const qr = await getActiveRunnerSurvey(c.r.restaurant.id, "QR");
    expect(qr?.loyaltyMode).toBe("FIXED");
    expect(qr?.loyaltyPoints).toBe(0);
    const tablet = await getActiveRunnerSurvey(c.r.restaurant.id, "KIOSK");
    expect(tablet?.loyaltyMode).toBe("WAITER");
    expect(tablet?.loyaltySpend).toEqual({ pesos: 100, points: 10 });
    const res = await submitResponse(
      {
        id: randomUUID(),
        surveyId: c.r.survey.id,
        answers: answersFor(c.r.byMetric),
        phone: PHONE,
        spend: { amountCents: 50_000, photo: JPEG },
      },
      { channel: "QR" },
    );
    expect(res.loyalty).toBeNull();
    expect(await db.select().from(s.loyaltyReceipts)).toHaveLength(0);
  });

  it("solo los que el OCR no confirmó quedan por revisar; quitar puntos los descuenta", async () => {
    const c = await setup("WAITER");
    await kiosk(c, { phone: PHONE, spend: { amountCents: 20_000, photo: JPEG, ocr: { status: "MATCH", amounts: [20_000] } } });
    await kiosk(c, {
      phone: PHONE2,
      spend: { amountCents: 90_000, photo: JPEG, ocr: { status: "MISMATCH", amounts: [9_000], totalGuess: 9_000 } },
    });
    await kiosk(c, { phone: PHONE3, spend: { amountCents: 10_000, photo: JPEG } }); // sin OCR → SKIPPED
    expect(await countReceiptsToReview(c.admin)).toBe(2);
    const review = await listReceipts(c.admin, "review");
    const bad = review.find((x) => x.amountCents === 90_000)!;
    expect(bad.phone).toBe(PHONE2);
    await reviewReceipt(c.admin, bad.id, "revoke");
    expect(await getBalance(c.org.id, PHONE2)).toBe(0);
    const skipped = review.find((x) => x.amountCents === 10_000)!;
    await reviewReceipt(c.admin, skipped.id, "ok");
    expect(await getBalance(c.org.id, PHONE3)).toBe(10);
    expect(await countReceiptsToReview(c.admin)).toBe(0);
  });
});

// ───────── Modo SoftRestaurant ─────────

// Relativa a hoy: la tablet no acepta encuestas de hace más de unos días.
const T0 = new Date(Math.floor(Date.now() / 3_600_000) * 3_600_000 - 48 * 3_600_000);
const min = (m: number) => new Date(T0.getTime() + m * 60_000).toISOString();
const check = (folio: string, mesa: string, total: string, o: Partial<PosTableData["cuentas"][number]> = {}) => ({
  folio,
  mesa,
  abiertoAt: min(-60),
  cerradoAt: min(20),
  comensales: 1,
  total,
  cancelado: false,
  pagos: [{ forma: "EFECTIVO", monto: total }],
  ...o,
});

describe("modo SoftRestaurant: reglas de la cuenta", () => {
  it("compara la mesa sin importar ceros, 'Mesa' ni la división", () => {
    expect(tableKey("05")).toBe("5");
    expect(tableKey("Mesa 15")).toBe("15");
    expect(tableKey("15-A")).toBe("15");
    expect(tableKey("15-b")).toBe("15");
  });

  it("junta las cuentas divididas de la mesa y reparte entre las personas", () => {
    const data: PosTableData = {
      cuentas: [
        check("100", "15", "400.00"),
        check("101", "15-A", "350.00"),
        check("102", "15-B", "250.00"),
        check("90", "15", "999.00", { abiertoAt: min(-400), cerradoAt: min(-300) }),
      ],
      abiertas: [],
    };
    const { group } = matchVisit(data, "15", T0, new Date(min(30)));
    expect(group?.folios).toEqual(["100", "101", "102"]);
    expect(group?.totalCents).toBe(100_000);
    expect(group?.parts).toBe(3);
    expect(group?.shareCents).toBe(33_333);
  });

  it("una cuenta de 4 comensales se reparte en 4", () => {
    const { group } = matchVisit(
      { cuentas: [check("1", "7", "1200.00", { comensales: 4 })], abiertas: [] },
      "7",
      T0,
      new Date(min(30)),
    );
    expect(group?.parts).toBe(4);
    expect(group?.shareCents).toBe(30_000);
  });

  it("espera si una parte de la mesa sigue abierta", () => {
    const data: PosTableData = {
      cuentas: [check("100", "15", "400.00")],
      abiertas: [{ mesa: "15-A", folio: null, abiertoAt: min(-60), total: "300.00" }],
    };
    expect(matchVisit(data, "15", T0, new Date(min(30)))).toMatchObject({ group: null, waitFor: true });
  });

  it("ignora canceladas y otras mesas", () => {
    const data: PosTableData = {
      cuentas: [check("1", "15", "400.00", { cancelado: true }), check("2", "16", "400.00")],
      abiertas: [],
    };
    expect(matchVisit(data, "15", T0, new Date(min(30))).group).toBeNull();
  });
});

describe("modo SoftRestaurant: acreditar al cobrarse", () => {
  async function pos() {
    const c = await setup("POS", { posApiUrl: "https://yc.test/api", posApiKey: "ycq_prueba_0123456789abcdef" });
    return c;
  }
  const fetcherWith = (data: PosTableData) => async () => data;

  it("la encuesta queda pendiente y se acredita cuando se cobra la cuenta", async () => {
    const c = await pos();
    const res = await kiosk(c, { phone: PHONE, tableRef: "15" }, T0);
    expect(res.loyalty).toEqual({ status: "pending" });
    expect(await getBalance(c.org.id, PHONE)).toBe(0);

    // Todavía abierta: sigue pendiente.
    await resolvePosClaims(c.r.restaurant.id, {
      now: new Date(min(10)),
      fetcher: fetcherWith({ cuentas: [], abiertas: [{ mesa: "15", folio: null, abiertoAt: min(-60), total: "800.00" }] }),
    });
    expect((await db.select().from(s.loyaltyPosClaims))[0].status).toBe("PENDING");

    // Cobrada: $800 entre 2 comensales → $400 → 40 puntos.
    await db.update(s.loyaltyPosClaims).set({ nextCheckAt: new Date(min(0)) });
    await resolvePosClaims(c.r.restaurant.id, {
      now: new Date(min(30)),
      fetcher: fetcherWith({ cuentas: [check("555", "15", "800.00", { comensales: 2 })], abiertas: [] }),
    });
    expect(await getBalance(c.org.id, PHONE)).toBe(40);
    const [claim] = await db.select().from(s.loyaltyPosClaims);
    expect(claim).toMatchObject({ status: "AWARDED", points: 40, amountCents: 40_000, groupRef: "555" });
    const [rc] = await db.select().from(s.loyaltyReceipts);
    expect(rc).toMatchObject({ source: "POS", posRef: "555", amountCents: 40_000, points: 40 });
    expect(await countReceiptsToReview(c.admin)).toBe(0);
  });

  it("no reparte más partes que personas, ni dos veces al mismo celular", async () => {
    const c = await pos();
    await kiosk(c, { phone: PHONE, tableRef: "15" }, T0);
    await kiosk(c, { phone: PHONE2, tableRef: "15" }, new Date(min(1)));
    await kiosk(c, { phone: PHONE3, tableRef: "15" }, new Date(min(2)));
    await db.update(s.loyaltyPosClaims).set({ nextCheckAt: new Date(min(0)) });
    await resolvePosClaims(c.r.restaurant.id, {
      now: new Date(min(30)),
      fetcher: fetcherWith({ cuentas: [check("9", "15", "600.00", { comensales: 2 })], abiertas: [] }),
    });
    const claims = await db.select().from(s.loyaltyPosClaims);
    expect(claims.filter((x) => x.status === "AWARDED")).toHaveLength(2);
    expect(claims.find((x) => x.phone === PHONE3)?.status).toBe("LIMIT");
    expect(await getBalance(c.org.id, PHONE)).toBe(30);
    expect(await getBalance(c.org.id, PHONE2)).toBe(30);
  });

  it("sin mesa no queda pendiente", async () => {
    const c = await pos();
    const res = await kiosk(c, { phone: PHONE });
    expect(res.loyalty).toBeNull();
  });

  it("vence a las 24 h si nunca aparece la cuenta", async () => {
    const c = await pos();
    await kiosk(c, { phone: PHONE, tableRef: "15" }, T0);
    await db.update(s.loyaltyPosClaims).set({ nextCheckAt: new Date(min(0)) });
    await resolvePosClaims(c.r.restaurant.id, {
      now: new Date(T0.getTime() + 25 * 3600_000),
      fetcher: fetcherWith({ cuentas: [], abiertas: [] }),
    });
    expect((await db.select().from(s.loyaltyPosClaims))[0].status).toBe("EXPIRED");
  });

  it("si Yo Controlo falla, guarda el error y reintenta después", async () => {
    const c = await pos();
    await kiosk(c, { phone: PHONE, tableRef: "15" }, T0);
    await db.update(s.loyaltyPosClaims).set({ nextCheckAt: new Date(min(0)) });
    await resolvePosClaims(c.r.restaurant.id, {
      now: new Date(min(30)),
      fetcher: async () => {
        throw new Error("Yo Controlo no reconoce la llave de esta sucursal");
      },
    });
    const [claim] = await db.select().from(s.loyaltyPosClaims);
    expect(claim.status).toBe("PENDING");
    expect(claim.nextCheckAt.getTime()).toBeGreaterThan(new Date(min(30)).getTime());
    const [r] = await db.select({ e: s.restaurants.posLastError }).from(s.restaurants);
    expect(r.e).toContain("llave");
  });
});

describe("modo SoftRestaurant: cuentas reales de una mesa (forma que devuelve Yo Controlo)", () => {
  // Misma forma y horarios que una mesa 12 real de una noche (folios cambiados).
  const DIA: PosTableData = {
    cuentas: [
      {
        folio: "9214",
        mesa: "12",
        abiertoAt: "2026-12-20T16:43:41.000Z",
        cerradoAt: "2026-12-20T17:50:01.000Z",
        comensales: 3,
        total: "836.00",
        cancelado: false,
        pagos: [{ forma: "MASTERCARD", monto: "836.00" }],
      },
      {
        folio: "9221",
        mesa: "12",
        abiertoAt: "2026-12-20T17:58:33.000Z",
        cerradoAt: "2026-12-20T18:45:24.000Z",
        comensales: 4,
        total: "760.00",
        cancelado: false,
        pagos: [{ forma: "MASTERCARD", monto: "760.00" }],
      },
      {
        folio: "9242",
        mesa: "12",
        abiertoAt: "2026-12-20T20:02:53.000Z",
        cerradoAt: "2026-12-20T20:33:32.000Z",
        comensales: 2,
        total: "320.00",
        cancelado: false,
        pagos: [{ forma: "VISA", monto: "320.00" }],
      },
      {
        folio: "9264",
        mesa: "12",
        abiertoAt: "2026-12-20T21:05:00.000Z",
        cerradoAt: "2026-12-20T22:03:30.000Z",
        comensales: 3,
        total: "533.00",
        cancelado: false,
        pagos: [{ forma: "MASTERCARD", monto: "533.00" }],
      },
      {
        folio: "9293",
        mesa: "12",
        abiertoAt: "2026-12-20T22:24:22.000Z",
        cerradoAt: "2026-12-20T23:35:40.000Z",
        comensales: 4,
        total: "756.00",
        cancelado: false,
        pagos: [{ forma: "MASTERCARD", monto: "756.00" }],
      },
    ],
    abiertas: [],
  };
  const later = new Date("2026-12-21T02:00:00Z");

  it("una encuesta durante la cena toma la cuenta de esa visita", () => {
    const { group } = matchVisit(DIA, "12", new Date("2026-12-20T20:20:00Z"), later);
    expect(group).toMatchObject({ folios: ["9242"], totalCents: 32_000, parts: 2, shareCents: 16_000 });
  });

  it("una encuesta justo después de pagar toma la cuenta recién cobrada, no la siguiente", () => {
    const { group } = matchVisit(DIA, "12", new Date("2026-12-20T22:10:00Z"), later);
    expect(group?.folios).toEqual(["9264"]);
    expect(group?.parts).toBe(3);
  });

  it("las cuentas de otras mesas que contienen el número (2, 120) no cuentan", () => {
    const otras: PosTableData = {
      cuentas: [...DIA.cuentas, { ...DIA.cuentas[2], folio: "1", mesa: "120" }, { ...DIA.cuentas[2], folio: "2", mesa: "2" }],
      abiertas: [],
    };
    expect(matchVisit(otras, "12", new Date("2026-12-20T20:20:00Z"), later).group?.folios).toEqual(["9242"]);
  });
});

describe("modo mesero: cuenta pagada en partes", () => {
  const BILL = randomUUID();
  const part = (amountCents: number, extra: Record<string, unknown> = {}, bill = BILL, totalCents = 120_000) => ({
    spend: {
      amountCents,
      bill: { id: bill, totalCents },
      ocr: { status: "MATCH" as const, amounts: [totalCents], totalGuess: totalCents },
      ...extra,
    },
  });

  it("cada quien gana por lo que pagó y la foto solo viaja con la primera parte", async () => {
    const c = await setup("WAITER", { loyaltySplitBills: true });
    await kiosk(c, { phone: PHONE, tableRef: "7", ...part(50_000, { photo: JPEG }) });
    await kiosk(c, { phone: PHONE2, tableRef: "7", ...part(40_000) });
    await kiosk(c, { phone: PHONE3, tableRef: "7", ...part(30_000) });
    expect(await getBalance(c.org.id, PHONE)).toBe(50);
    expect(await getBalance(c.org.id, PHONE2)).toBe(40);
    expect(await getBalance(c.org.id, PHONE3)).toBe(30);
    const rows = await db.select().from(s.loyaltyReceipts).where(eq(s.loyaltyReceipts.billId, BILL));
    expect(rows).toHaveLength(3);
    expect(rows.reduce((t, r) => t + r.amountCents, 0)).toBe(120_000);
    expect(rows.every((r) => r.billTotalCents === 120_000)).toBe(true);
    expect(rows.filter((r) => r.photoData)).toHaveLength(1);
    // En el panel cada parte muestra la foto de la cuenta y cuánto se ha pagado.
    const list = await listReceipts(c.admin, "all");
    expect(list.every((r) => r.hasPhoto && r.billPaidCents === 120_000 && r.billParts === 3)).toBe(true);
  });

  it("lo que paga uno nunca pasa de lo que falta: las partes cuadran con el total", async () => {
    const c = await setup("WAITER", { loyaltySplitBills: true });
    await kiosk(c, { phone: PHONE, ...part(100_000, { photo: JPEG }) });
    // Dice que pagó 50,000 pero solo faltaban 20,000: se le cuentan 20,000.
    await kiosk(c, { phone: PHONE2, ...part(50_000) });
    // La cuenta ya está pagada: esta parte no da puntos.
    const res = await kiosk(c, { phone: PHONE3, ...part(10_000) });
    expect(await getBalance(c.org.id, PHONE2)).toBe(20);
    expect(res.loyalty).toBeNull();
    const rows = await db.select().from(s.loyaltyReceipts).where(eq(s.loyaltyReceipts.billId, BILL));
    expect(rows.reduce((t, r) => t + r.amountCents, 0)).toBe(120_000);
  });

  it("el total es el de la primera parte aunque una parte posterior diga otro", async () => {
    const c = await setup("WAITER", { loyaltySplitBills: true });
    await kiosk(c, { phone: PHONE, ...part(60_000, { photo: JPEG }) });
    await kiosk(c, { phone: PHONE2, ...part(500_000, {}, BILL, 900_000) });
    expect(await getBalance(c.org.id, PHONE2)).toBe(60);
  });

  it("quien no deja celular también descuenta su parte (para que la cuenta cuadre)", async () => {
    const c = await setup("WAITER", { loyaltySplitBills: true });
    await kiosk(c, { ...part(70_000, { photo: JPEG }) });
    await kiosk(c, { phone: PHONE, ...part(90_000) });
    expect(await getBalance(c.org.id, PHONE)).toBe(50);
  });

  it("sin cuenta en partes sigue exigiendo la foto", async () => {
    const c = await setup("WAITER");
    await expect(kiosk(c, { phone: PHONE, spend: { amountCents: 10_000 } })).rejects.toThrow(SubmitError);
  });

  it("las partes de cuentas distintas no se mezclan", async () => {
    const c = await setup("WAITER", { loyaltySplitBills: true });
    const other = randomUUID();
    await kiosk(c, { phone: PHONE, ...part(120_000, { photo: JPEG }) });
    await kiosk(c, { phone: PHONE2, ...part(30_000, { photo: JPEG }, other, 30_000) });
    expect(await getBalance(c.org.id, PHONE2)).toBe(30);
  });

  it("la tablet sabe si la sucursal deja dividir la cuenta (solo en modo mesero)", async () => {
    const c = await setup("WAITER", { loyaltySplitBills: true });
    expect((await getActiveRunnerSurvey(c.r.restaurant.id))?.loyaltySplitBills).toBe(true);
    await db.update(s.restaurants).set({ loyaltyEarnMode: "FIXED" }).where(eq(s.restaurants.id, c.r.restaurant.id));
    expect((await getActiveRunnerSurvey(c.r.restaurant.id))?.loyaltySplitBills).toBe(false);
  });
});
