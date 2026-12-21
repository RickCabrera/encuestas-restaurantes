import { NextResponse } from "next/server";
import { z } from "zod";
import { logger } from "@/lib/logger";
import { pairAgent, PosAgentError } from "@/lib/pos-agent";
import { rateLimit } from "@/lib/rate-limit";
import { ipFromRequest } from "@/lib/request";

/** El conector de SoftRestaurant cambia el código de 6 dígitos (de Cuéntanos) por su llave. */
export async function POST(req: Request) {
  const ip = ipFromRequest(req);
  const rl = await rateLimit(`srpair:${ip}`, 10, 15 * 60);
  if (!rl.ok) {
    return NextResponse.json(
      { error: "Demasiados intentos. Espera unos minutos." },
      { status: 429, headers: { "Retry-After": String(rl.retryAfterSec) } },
    );
  }
  const body = await req.json().catch(() => null);
  const parsed = z.object({ code: z.string().trim() }).safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: "Escribe los 6 dígitos del código." }, { status: 400 });
  try {
    const r = await pairAgent(parsed.data.code.replace(/\D/g, ""));
    return NextResponse.json(r, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    if (e instanceof PosAgentError) return NextResponse.json({ error: e.message }, { status: e.status });
    logger.error("pos_agent.pair_error", { message: (e as Error).message });
    throw e;
  }
}
