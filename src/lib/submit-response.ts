import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { answers, loyaltyPosClaims, loyaltyReceipts, responses, surveys, userRestaurants, users } from "@/db/schema";
import { formatDateTime } from "./dates";
import { escapeHtml, sendEmail } from "./email";
import { logger } from "./logger";
import { earnForResponse, type EarnResult } from "./loyalty";
import { MAX_SPEND_CENTS, pointsForSpend } from "./loyalty-rate";
import { decodeReceiptPhoto, MAX_RECEIPT_DATA_URL } from "./loyalty-receipts";
import { consumeEarnCode } from "./loyalty-otp";
import { normalizePhone } from "./phone";
import { loyaltyVerificationEnabled } from "./whatsapp";
import { AnswerValidationError, isLowScore, validateAnswers, type NormalizedAnswer, type RuleQuestion } from "./survey-rules";

export const submitSchema = z.object({
  id: z.uuid(),
  surveyId: z.uuid(),
  answers: z.record(z.string(), z.union([z.boolean(), z.number(), z.string().max(2000), z.null()])),
  startedAt: z.iso.datetime().optional(),
  submittedAt: z.iso.datetime().optional(),
  tableRef: z.string().trim().max(20).optional().nullable(),
  /** Celular para el programa de puntos (opcional). */
  phone: z.string().trim().max(20).optional().nullable(),
  /** Código de WhatsApp ya verificado (cuando la verificación está activa). */
  loyaltyOtpId: z.uuid().optional().nullable(),
  /**
   * Puntos por consumo capturados por el mesero (modo WAITER, solo tablet): lo que consumió el
   * comensal y la foto del ticket. El servidor calcula los puntos; lo que diga la tablet no cuenta.
   */
  spend: z
    .object({
      amountCents: z.number().int().positive().max(MAX_SPEND_CENTS),
      /** Obligatoria, salvo en las partes de una cuenta dividida: ahí viaja solo con la primera. */
      photo: z.string().max(MAX_RECEIPT_DATA_URL).optional().nullable(),
      /**
       * Cuenta pagada en partes: `amountCents` es lo que pagó este comensal y `totalCents` el total del
       * ticket. El id lo genera la tablet y es el mismo para todas las partes.
       */
      bill: z
        .object({ id: z.uuid(), totalCents: z.number().int().positive().max(MAX_SPEND_CENTS) })
        .optional()
        .nullable(),
      capturedAt: z.iso.datetime().optional().nullable(),
      /** Lo que leyó el OCR de la tablet en la foto (ver src/lib/receipt-ocr.ts). */
      ocr: z
        .object({
          status: z.enum(["MATCH", "MISMATCH", "UNREADABLE", "SKIPPED"]),
          amounts: z.array(z.number().int().nonnegative()).max(20).optional(),
          totalGuess: z.number().int().nonnegative().nullable().optional(),
        })
        .optional()
        .nullable(),
    })
    .optional()
    .nullable(),
  website: z.string().optional(), // honeypot
});

export type SubmitInput = z.infer<typeof submitSchema>;

export class SubmitError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

const MAX_OFFLINE_AGE_MS = 7 * 24 * 3600 * 1000;

type Context = { channel: "QR" } | { channel: "KIOSK"; deviceId: string; restaurantId: string };

/**
 * Guarda una respuesta. Es idempotente por `id` (la cola offline del kiosko
 * puede reenviar la misma respuesta sin duplicarla).
 */
export async function submitResponse(input: SubmitInput, ctx: Context) {
  if (input.website) {
    logger.warn("response.honeypot", { surveyId: input.surveyId });
    return { ok: true as const, duplicate: false };
  }

  const existing = await db.query.responses.findFirst({ where: eq(responses.id, input.id), columns: { id: true } });
  if (existing) return { ok: true as const, duplicate: true };

  const survey = await db.query.surveys.findFirst({
    where: eq(surveys.id, input.surveyId),
    with: {
      questions: true,
      restaurant: {
        columns: {
          id: true,
          name: true,
          active: true,
          organizationId: true,
          loyaltyPoints: true,
          loyaltyEarnsPerDay: true,
          loyaltyEarnMode: true,
          loyaltySpendPesos: true,
          loyaltySpendPoints: true,
        },
        with: { organization: { columns: { active: true, loyaltyEnabled: true } } },
      },
    },
  });
  if (!survey || survey.status === "DRAFT") throw new SubmitError("La encuesta no está disponible", 404);
  if (!survey.restaurant.active || !survey.restaurant.organization.active)
    throw new SubmitError("El restaurante no está recibiendo encuestas", 403);

  const now = Date.now();
  let submittedAt = new Date(now);
  if (ctx.channel === "KIOSK") {
    if (ctx.restaurantId !== survey.restaurantId) throw new SubmitError("La tablet no pertenece a este restaurante", 403);
    // Respuestas en cola offline: se aceptan aunque la encuesta se haya archivado después.
    const client = input.submittedAt ? Date.parse(input.submittedAt) : NaN;
    if (Number.isFinite(client) && client <= now + 5 * 60 * 1000 && client >= now - MAX_OFFLINE_AGE_MS) {
      submittedAt = new Date(Math.min(client, now));
    }
    // Se acepta si el comensal EMPEZÓ antes de que se archivara (la tablet pudo tener la versión
    // anterior en pantalla o en cola sin internet). Sin hora de inicio, se usa la de envío.
    const startedClient = input.startedAt ? Date.parse(input.startedAt) : NaN;
    const startedAtSafe =
      Number.isFinite(startedClient) && startedClient <= submittedAt.getTime() ? new Date(startedClient) : submittedAt;
    if (survey.status === "ARCHIVED" && (!survey.archivedAt || startedAtSafe > survey.archivedAt)) {
      throw new SubmitError("La encuesta ya no está activa", 409);
    }
  } else if (survey.status !== "ACTIVE") {
    throw new SubmitError("La encuesta ya no está activa", 409);
  }

  const rules: RuleQuestion[] = survey.questions.map((q) => ({
    id: q.id,
    type: q.type,
    required: q.required,
    metric: q.metric,
    options: q.options,
  }));

  let normalized: NormalizedAnswer[];
  try {
    normalized = validateAnswers(rules, input.answers);
  } catch (e) {
    if (e instanceof AnswerValidationError) throw new SubmitError(e.message, 422);
    throw e;
  }

  const started = input.startedAt ? Date.parse(input.startedAt) : NaN;
  const durationSec = Number.isFinite(started)
    ? Math.max(0, Math.min(3600, Math.round((submittedAt.getTime() - started) / 1000)))
    : null;
  const lowScore = isLowScore(rules, normalized);

  const r = survey.restaurant;
  const programOn = r.organization.loyaltyEnabled;
  const mode = r.loyaltyEarnMode;
  const tableRef = input.tableRef?.trim() || null;

  // Por consumo capturado por el mesero (solo desde una tablet, nunca desde el QR del comensal).
  const rate = { pesos: r.loyaltySpendPesos, points: r.loyaltySpendPoints };
  let receipt: {
    amountCents: number;
    photo: { data: Buffer; mime: string } | null;
    capturedAt: Date | null;
    points: number;
    ocr: NonNullable<NonNullable<SubmitInput["spend"]>["ocr"]> | null;
    bill: { id: string; totalCents: number } | null;
  } | null = null;
  if (mode === "WAITER" && ctx.channel === "KIOSK" && input.spend) {
    const sp = input.spend;
    const photo = sp.photo ? decodeReceiptPhoto(sp.photo) : null;
    if (sp.photo && !photo) throw new SubmitError("La foto del ticket no es válida", 422);
    if (!photo && !sp.bill) throw new SubmitError("Falta la foto del ticket", 422);
    const cap = sp.capturedAt ? new Date(sp.capturedAt) : null;
    const amountCents = sp.bill ? Math.min(sp.amountCents, sp.bill.totalCents) : sp.amountCents;
    receipt = {
      amountCents,
      photo,
      capturedAt: cap && Number.isFinite(cap.getTime()) ? cap : null,
      points: pointsForSpend(amountCents, rate),
      ocr: sp.ocr ?? null,
      bill: sp.bill ?? null,
    };
  }

  // Puntos que se dan ahora mismo (fijos o por ticket). En modo POS se dejan pendientes hasta que
  // SoftRestaurant cobre la cuenta de la mesa. En una cuenta dividida se recalculan dentro de la
  // transacción con lo que de verdad le falta por pagar a la cuenta.
  let earnNow = mode === "FIXED" ? r.loyaltyPoints : mode === "WAITER" ? (receipt?.points ?? 0) : 0;
  let wantsPoints = !!input.phone && programOn && (earnNow > 0 || (mode === "POS" && !!tableRef));
  let loyalty: EarnResult | null = null;
  const inserted = await db.transaction(async (tx) => {
    const rows = await tx
      .insert(responses)
      .values({
        id: input.id,
        surveyId: survey.id,
        restaurantId: survey.restaurantId,
        channel: ctx.channel,
        deviceId: ctx.channel === "KIOSK" ? ctx.deviceId : null,
        // QR: viene en el enlace de la mesa. Tablet: lo escribe el mesero antes de entregarla.
        tableRef,
        startedAt: Number.isFinite(started) ? new Date(started) : null,
        submittedAt,
        durationSec,
        lowScore,
      })
      .onConflictDoNothing()
      .returning({ id: responses.id });
    if (rows.length === 0) return false; // carrera: ya existía
    if (normalized.length) await tx.insert(answers).values(normalized.map((a) => ({ ...a, responseId: input.id })));
    if (receipt?.bill) {
      // Cuenta en partes: lo que paga este comensal no puede pasar de lo que le falta a la cuenta, para
      // que las partes siempre cuadren con el total del ticket (aunque la tablet reenvíe o se equivoque).
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`bill:${receipt.bill.id}`}, 0))`);
      const [agg] = await tx
        .select({
          paid: sql<number>`coalesce(sum(${loyaltyReceipts.amountCents}), 0)::int`,
          total: sql<number | null>`min(${loyaltyReceipts.billTotalCents})::int`,
        })
        .from(loyaltyReceipts)
        .where(and(eq(loyaltyReceipts.restaurantId, survey.restaurantId), eq(loyaltyReceipts.billId, receipt.bill.id)));
      const total = agg.total ?? receipt.bill.totalCents;
      receipt.bill = { id: receipt.bill.id, totalCents: total };
      receipt.amountCents = Math.max(0, Math.min(receipt.amountCents, total - agg.paid));
      receipt.points = pointsForSpend(receipt.amountCents, rate);
      earnNow = receipt.points;
      wantsPoints = !!input.phone && programOn && earnNow > 0;
    }
    const phone10 = wantsPoints ? normalizePhone(input.phone) : null;
    const verified =
      !wantsPoints ||
      !phone10 ||
      !loyaltyVerificationEnabled() ||
      (!!input.loyaltyOtpId &&
        (await consumeEarnCode(tx, {
          otpId: input.loyaltyOtpId,
          organizationId: r.organizationId,
          restaurantId: survey.restaurantId,
          phone: phone10,
        })));
    if (wantsPoints && !verified) {
      loyalty = { status: "unverified" };
    } else if (wantsPoints && mode === "POS") {
      if (!phone10) loyalty = { status: "invalid_phone" };
      else {
        await tx.insert(loyaltyPosClaims).values({
          restaurantId: survey.restaurantId,
          responseId: input.id,
          phone: phone10,
          tableRef: tableRef!,
          submittedAt,
          // La primera revisión, un par de minutos después (la cuenta casi nunca está cobrada aún).
          nextCheckAt: new Date(submittedAt.getTime() + 2 * 60_000),
        });
        loyalty = { status: "pending" };
      }
    } else if (wantsPoints) {
      loyalty = await earnForResponse(tx, {
        organizationId: r.organizationId,
        restaurantId: survey.restaurantId,
        responseId: input.id,
        phone: input.phone!,
        points: earnNow,
        earnsPerDay: r.loyaltyEarnsPerDay,
        at: submittedAt,
        spendCents: receipt?.amountCents ?? null,
      });
    }
    // Una parte que llega con la cuenta ya pagada no deja ticket (la encuesta sí se guarda).
    if (receipt && receipt.amountCents > 0) {
      const earned = (loyalty as EarnResult | null)?.status === "earned";
      await tx.insert(loyaltyReceipts).values({
        restaurantId: survey.restaurantId,
        responseId: input.id,
        deviceId: ctx.channel === "KIOSK" ? ctx.deviceId : null,
        source: "WAITER",
        tableRef,
        amountCents: receipt.amountCents,
        points: earned ? receipt.points : 0,
        photoData: receipt.photo?.data ?? null,
        photoMime: receipt.photo?.mime ?? null,
        capturedAt: receipt.capturedAt,
        ocrStatus: receipt.ocr?.status ?? "SKIPPED",
        ocrTotalCents: receipt.ocr?.totalGuess ?? null,
        ocrAmounts: receipt.ocr?.amounts ?? null,
        billId: receipt.bill?.id ?? null,
        billTotalCents: receipt.bill?.totalCents ?? null,
      });
    }
    return true;
  });

  if (!inserted) return { ok: true as const, duplicate: true };

  logger.info("response.saved", {
    responseId: input.id,
    surveyId: survey.id,
    restaurantId: survey.restaurantId,
    channel: ctx.channel,
    lowScore,
    durationSec,
    loyalty: (loyalty as EarnResult | null)?.status ?? null,
  });

  return {
    ok: true as const,
    duplicate: false,
    lowScore,
    restaurantId: survey.restaurantId,
    loyalty: loyalty as EarnResult | null,
    alert: lowScore
      ? () =>
          sendLowScoreAlert({
            organizationId: survey.restaurant.organizationId,
            restaurantId: survey.restaurantId,
            restaurantName: survey.restaurant.name,
            responseId: input.id,
            submittedAt,
            lines: normalized.map((a) => {
              const q = survey.questions.find((x) => x.id === a.questionId)!;
              const v = a.valueBool !== null ? (a.valueBool ? "Sí" : "No") : (a.valueNumber ?? a.valueText ?? "");
              return { question: q.text, value: String(v), position: q.position };
            }),
          })
      : undefined,
  };
}

async function sendLowScoreAlert(p: {
  organizationId: string;
  restaurantId: string;
  restaurantName: string;
  responseId: string;
  submittedAt: Date;
  lines: { question: string; value: string; position: number }[];
}) {
  // Admins de la cadena del restaurante que quieren alertas + gerentes asignados a ese restaurante
  // que las quieren. Nunca sale un correo a un usuario de otra cadena.
  const sameOrg = eq(users.organizationId, p.organizationId);
  const admins = await db
    .select({ email: users.email })
    .from(users)
    .where(and(sameOrg, eq(users.role, "ADMIN"), eq(users.active, true), eq(users.notifyLowScores, true)));
  const managers = await db
    .select({ email: users.email })
    .from(users)
    .innerJoin(userRestaurants, eq(userRestaurants.userId, users.id))
    .where(
      and(
        sameOrg,
        eq(userRestaurants.restaurantId, p.restaurantId),
        eq(users.role, "MANAGER"),
        eq(users.active, true),
        eq(users.notifyLowScores, true),
      ),
    );
  const to = [...new Set([...admins, ...managers].map((u) => u.email))];
  if (to.length === 0) return;
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
  const link = `${base}/admin/responses/${p.responseId}`;
  const lines = [...p.lines].sort((a, b) => a.position - b.position);
  await sendEmail({
    to,
    subject: `Calificación baja en ${p.restaurantName}`,
    text: [
      `Llegó una calificación baja en ${p.restaurantName} (${formatDateTime(p.submittedAt)}).`,
      "",
      ...lines.map((l) => `• ${l.question}: ${l.value}`),
      "",
      `Ver respuesta: ${link}`,
    ].join("\n"),
    html: `<p>Llegó una calificación baja en <strong>${escapeHtml(p.restaurantName)}</strong> (${escapeHtml(
      formatDateTime(p.submittedAt),
    )}).</p><ul>${lines
      .map((l) => `<li>${escapeHtml(l.question)}: <strong>${escapeHtml(l.value)}</strong></li>`)
      .join("")}</ul><p><a href="${link}">Ver respuesta en el panel</a></p>`,
  });
}
