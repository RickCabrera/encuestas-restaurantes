import "server-only";
import { and, desc, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { devices, loyaltyPosClaims, loyaltyReceipts, loyaltyTransactions, restaurants } from "@/db/schema";
import type { SessionUser } from "./auth";
import { adjustPoints, LoyaltyError } from "./loyalty";
import { logger } from "./logger";

/** Los tickets del modo mesero que el OCR no confirmó y nadie ha revisado. */
const toReview = and(
  eq(loyaltyReceipts.source, "WAITER"),
  or(ne(loyaltyReceipts.ocrStatus, "MATCH"), isNull(loyaltyReceipts.ocrStatus)),
  isNull(loyaltyReceipts.reviewedAt),
);

export async function countReceiptsToReview(user: SessionUser) {
  if (user.restaurantIds.length === 0) return 0;
  const [r] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(loyaltyReceipts)
    .where(and(inArray(loyaltyReceipts.restaurantId, user.restaurantIds), toReview));
  return Number(r?.n ?? 0);
}

/** Tickets de las sucursales del usuario. `view`: "review" (por revisar) o "all" (últimos 200). */
export async function listReceipts(user: SessionUser, view: "review" | "all") {
  if (user.restaurantIds.length === 0) return [];
  return db
    .select({
      id: loyaltyReceipts.id,
      source: loyaltyReceipts.source,
      createdAt: loyaltyReceipts.createdAt,
      capturedAt: loyaltyReceipts.capturedAt,
      tableRef: loyaltyReceipts.tableRef,
      amountCents: loyaltyReceipts.amountCents,
      points: loyaltyReceipts.points,
      // En una cuenta dividida la foto viaja solo con la primera parte: las demás muestran esa.
      hasPhoto: sql<boolean>`(${loyaltyReceipts.photoData} is not null or exists (
        select 1 from loyalty_receipts b where b.restaurant_id = ${loyaltyReceipts.restaurantId}
          and b.bill_id = ${loyaltyReceipts.billId} and b.photo_data is not null))`,
      billId: loyaltyReceipts.billId,
      billTotalCents: loyaltyReceipts.billTotalCents,
      billPaidCents: sql<number | null>`(select sum(b.amount_cents)::int from loyalty_receipts b
        where b.restaurant_id = ${loyaltyReceipts.restaurantId} and b.bill_id = ${loyaltyReceipts.billId})`,
      billParts: sql<number | null>`(select count(*)::int from loyalty_receipts b
        where b.restaurant_id = ${loyaltyReceipts.restaurantId} and b.bill_id = ${loyaltyReceipts.billId})`,
      ocrStatus: loyaltyReceipts.ocrStatus,
      ocrTotalCents: loyaltyReceipts.ocrTotalCents,
      reviewedAt: loyaltyReceipts.reviewedAt,
      reviewedByName: loyaltyReceipts.reviewedByName,
      posRef: loyaltyReceipts.posRef,
      responseId: loyaltyReceipts.responseId,
      restaurantName: restaurants.name,
      deviceName: devices.name,
      phone: loyaltyTransactions.phone,
    })
    .from(loyaltyReceipts)
    .innerJoin(restaurants, eq(restaurants.id, loyaltyReceipts.restaurantId))
    .leftJoin(devices, eq(devices.id, loyaltyReceipts.deviceId))
    .leftJoin(
      loyaltyTransactions,
      and(eq(loyaltyTransactions.responseId, loyaltyReceipts.responseId), eq(loyaltyTransactions.kind, "EARN")),
    )
    .where(and(inArray(loyaltyReceipts.restaurantId, user.restaurantIds), view === "review" ? toReview : undefined))
    .orderBy(desc(loyaltyReceipts.createdAt))
    .limit(200);
}

/** Modo SoftRestaurant: encuestas esperando a que se cobre la cuenta, y las que no se pudieron acreditar. */
export async function listPosClaims(user: SessionUser) {
  if (user.restaurantIds.length === 0) return [];
  return db
    .select({
      id: loyaltyPosClaims.id,
      phone: loyaltyPosClaims.phone,
      tableRef: loyaltyPosClaims.tableRef,
      submittedAt: loyaltyPosClaims.submittedAt,
      status: loyaltyPosClaims.status,
      points: loyaltyPosClaims.points,
      amountCents: loyaltyPosClaims.amountCents,
      detail: loyaltyPosClaims.detail,
      restaurantName: restaurants.name,
    })
    .from(loyaltyPosClaims)
    .innerJoin(restaurants, eq(restaurants.id, loyaltyPosClaims.restaurantId))
    .where(inArray(loyaltyPosClaims.restaurantId, user.restaurantIds))
    .orderBy(desc(loyaltyPosClaims.submittedAt))
    .limit(100);
}

/**
 * Revisión a mano de un ticket. "ok": el ticket está bien. "revoke" (solo administradores): quita
 * los puntos que dio (ajuste negativo con motivo) y lo marca revisado.
 */
export async function reviewReceipt(user: SessionUser, id: string, action: "ok" | "revoke") {
  const r = await db.query.loyaltyReceipts.findFirst({ where: eq(loyaltyReceipts.id, id) });
  if (!r || !user.restaurantIds.includes(r.restaurantId)) throw new LoyaltyError("Ticket no encontrado");
  if (r.reviewedAt) throw new LoyaltyError("Ese ticket ya se revisó");
  if (action === "revoke") {
    if (user.role !== "ADMIN") throw new LoyaltyError("Solo un administrador puede quitar puntos");
    const tx = r.responseId
      ? await db.query.loyaltyTransactions.findFirst({
          where: and(eq(loyaltyTransactions.responseId, r.responseId), eq(loyaltyTransactions.kind, "EARN")),
        })
      : undefined;
    if (tx && tx.points > 0) {
      await adjustPoints(user, {
        phone: tx.phone,
        restaurantId: r.restaurantId,
        points: -tx.points,
        note: `Ticket no válido (consumo capturado ${(r.amountCents / 100).toFixed(2)})`,
      });
    }
  }
  await db
    .update(loyaltyReceipts)
    .set({ reviewedAt: new Date(), reviewedByName: `${user.name}${action === "revoke" ? " · quitó los puntos" : ""}` })
    .where(eq(loyaltyReceipts.id, id));
  logger.info("loyalty.receipt_reviewed", { receiptId: id, action });
}
