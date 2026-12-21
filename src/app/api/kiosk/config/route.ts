import { after, NextResponse } from "next/server";
import { authenticateDevice } from "@/lib/device-auth";
import { logoUrl } from "@/lib/ids";
import { restaurantAllowed } from "@/lib/license-local";
import { maybeResolvePosClaims } from "@/lib/loyalty-pos";
import { getActiveRunnerSurvey } from "@/lib/queries/public";
import { getRestaurant } from "@/lib/queries/restaurants";

export const dynamic = "force-dynamic";

/** Configuración que descarga la tablet: restaurante, tiempos, PIN y encuesta activa. */
export async function GET(req: Request) {
  const device = await authenticateDevice(req);
  if (!device) return NextResponse.json({ error: "Tablet no vinculada" }, { status: 401 });
  if (!(await restaurantAllowed(device.restaurantId))) {
    return NextResponse.json({ error: "Este negocio no tiene licencia activa de Cuéntanos." }, { status: 402 });
  }
  const r = await getRestaurant(device.restaurantId);
  if (!r) return NextResponse.json({ error: "Restaurante no encontrado" }, { status: 404 });
  const survey = r.active ? await getActiveRunnerSurvey(r.id) : null;
  // Modo SoftRestaurant: las tablets piden su configuración cada minuto; de paso se acreditan los
  // puntos de las cuentas que ya se cobraron (en segundo plano, no retrasa la respuesta).
  if (r.loyaltyEarnMode === "POS") after(() => maybeResolvePosClaims(r.id));
  return NextResponse.json(
    {
      device: { id: device.id, name: device.name },
      restaurant: {
        id: r.id,
        name: r.name,
        active: r.active,
        primaryColor: r.primaryColor,
        logoUrl: r.logoMime ? logoUrl(r) : null,
        resetSeconds: r.kioskResetSeconds,
        idleSeconds: r.kioskIdleSeconds,
        pinHash: r.kioskPinHash,
      },
      survey,
      fetchedAt: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
