import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateDevice } from "@/lib/device-auth";
import { requestEarnCode } from "@/lib/loyalty-otp";
import { ipFromRequest } from "@/lib/request";

const schema = z.object({ surveyId: z.uuid(), phone: z.string().trim().min(1).max(20) });

/**
 * El comensal pide el código de WhatsApp para ganar puntos (final de la encuesta).
 * Desde la tablet llega con su token; desde el celular, sin token.
 */
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  let rateKey = `ip:${ipFromRequest(req)}`;
  if (req.headers.get("authorization")?.startsWith("Bearer ")) {
    const device = await authenticateDevice(req);
    if (!device) return NextResponse.json({ error: "Tablet no vinculada" }, { status: 401 });
    rateKey = `device:${device.id}`;
  }
  const result = await requestEarnCode({ ...parsed.data, rateKey });
  const status = result.status === "rate_limited" ? 429 : 200;
  return NextResponse.json(result, { status });
}
