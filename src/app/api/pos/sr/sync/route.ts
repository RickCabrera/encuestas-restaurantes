import { after, NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { maybeResolvePosClaims, wakeClaimsForClosedTables } from "@/lib/loyalty-pos";
import { ingestAgentSync, restaurantForAgentToken, syncSchema } from "@/lib/pos-agent";
import { rateLimit } from "@/lib/rate-limit";
import { connectorRelease, publicBaseUrl } from "@/lib/sr-installer";

/**
 * El conector de SoftRestaurant manda las cuentas cobradas de las últimas horas y las mesas
 * abiertas (Authorization: Bearer <llave>). Cada envío es completo: reenviarlo no duplica nada.
 */
export async function POST(req: Request) {
  const auth = req.headers.get("authorization");
  const token = auth?.startsWith("Bearer ") ? auth.slice(7).trim() : null;
  const r = await restaurantForAgentToken(token);
  if (!r) return NextResponse.json({ error: "Conector no vinculado. Vuelve a instalarlo con un código nuevo." }, { status: 401 });
  const rl = await rateLimit(`srsync:${r.id}`, 30, 10 * 60);
  if (!rl.ok)
    return NextResponse.json(
      { error: "Demasiados envíos" },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 });
  }
  const parsed = syncSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    logger.warn("pos_agent.invalid_sync", { restaurantId: r.id, path: issue?.path.join("."), message: issue?.message });
    return NextResponse.json(
      { error: `Datos inválidos en ${issue?.path.join(".") ?? "?"}: ${issue?.message ?? ""}` },
      { status: 400 },
    );
  }
  const saved = await ingestAgentSync(r.id, parsed.data);
  // Mesas cobradas en la última media hora: sus encuestas pendientes se revisan en este envío.
  const recent = Date.now() - 30 * 60_000;
  await wakeClaimsForClosedTables(
    r.id,
    parsed.data.checks.filter((c) => c.cerradoAt && !c.cancelado && Date.parse(c.cerradoAt) >= recent).map((c) => c.mesa),
  );
  // Con cuentas nuevas, los pendientes de esa sucursal se pueden acreditar ya.
  after(() => maybeResolvePosClaims(r.id));
  // El conector 1.1+ se actualiza solo si aquí hay una versión más nueva (y comprueba la huella).
  const release = connectorRelease(publicBaseUrl(req));
  return NextResponse.json(
    { ok: true, restaurant: r.name, ...saved, agentVersion: release.version, agentSha256: release.sha256 },
    { headers: { "Cache-Control": "no-store" } },
  );
}
