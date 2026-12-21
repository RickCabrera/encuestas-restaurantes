import { eq } from "drizzle-orm";
import { db } from "@/db";
import { loyaltyReceipts } from "@/db/schema";
import { getSessionUser } from "@/lib/auth";
import { canAccessRestaurant } from "@/lib/authz";
import { isUuid } from "@/lib/ids";

export const dynamic = "force-dynamic";

/** Foto del ticket que tomó el mesero. Solo para usuarios del panel con acceso a esa sucursal. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return new Response("No autorizado", { status: 401 });
  const { id } = await params;
  if (!isUuid(id)) return new Response("No encontrado", { status: 404 });
  const r = await db.query.loyaltyReceipts.findFirst({
    where: eq(loyaltyReceipts.id, id),
    columns: { restaurantId: true, photoData: true, photoMime: true },
  });
  if (!r || !canAccessRestaurant(user, r.restaurantId) || !r.photoData || !r.photoMime) {
    return new Response("No encontrado", { status: 404 });
  }
  return new Response(new Uint8Array(r.photoData), {
    headers: {
      "Content-Type": r.photoMime,
      "Cache-Control": "private, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
