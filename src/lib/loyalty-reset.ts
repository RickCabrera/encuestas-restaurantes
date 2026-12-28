import { eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  loyaltyOtps,
  loyaltyPointFractions,
  loyaltyPosClaims,
  loyaltyReceipts,
  loyaltyTransactions,
  posChecks,
  restaurants,
} from "@/db/schema";

export type LoyaltyResetCounts = {
  transactions: number;
  receipts: number;
  posChecks: number;
  claims: number;
  fractions: number;
  codes: number;
};

/**
 * Borrón y cuenta nueva de los puntos de un cliente (todas sus sucursales): movimientos y saldos,
 * tickets, cuentas recibidas de SoftRestaurant, reclamos pendientes, medios puntos guardados y
 * códigos de canje. No toca la configuración, los premios, el conector, las encuestas ni las
 * tablets. Solo para cuentas de prueba: no se puede deshacer.
 */
export async function resetOrganizationLoyalty(organizationId: string): Promise<LoyaltyResetCounts> {
  return db.transaction(async (tx) => {
    const ids = (
      await tx.select({ id: restaurants.id }).from(restaurants).where(eq(restaurants.organizationId, organizationId))
    ).map((r) => r.id);
    const byBranch = <T>(run: (ids: string[]) => Promise<T[]>) => (ids.length ? run(ids) : Promise.resolve([] as T[]));
    const claims = await byBranch((x) =>
      tx.delete(loyaltyPosClaims).where(inArray(loyaltyPosClaims.restaurantId, x)).returning({ id: loyaltyPosClaims.id }),
    );
    const codes = await tx
      .delete(loyaltyOtps)
      .where(eq(loyaltyOtps.organizationId, organizationId))
      .returning({ id: loyaltyOtps.id });
    const transactions = await byBranch((x) =>
      tx
        .delete(loyaltyTransactions)
        .where(inArray(loyaltyTransactions.restaurantId, x))
        .returning({ id: loyaltyTransactions.id }),
    );
    const receipts = await byBranch((x) =>
      tx.delete(loyaltyReceipts).where(inArray(loyaltyReceipts.restaurantId, x)).returning({ id: loyaltyReceipts.id }),
    );
    const checks = await byBranch((x) =>
      tx.delete(posChecks).where(inArray(posChecks.restaurantId, x)).returning({ key: posChecks.checkKey }),
    );
    const fractions = await tx
      .delete(loyaltyPointFractions)
      .where(eq(loyaltyPointFractions.organizationId, organizationId))
      .returning({ phone: loyaltyPointFractions.phone });
    return {
      transactions: transactions.length,
      receipts: receipts.length,
      posChecks: checks.length,
      claims: claims.length,
      fractions: fractions.length,
      codes: codes.length,
    };
  });
}
