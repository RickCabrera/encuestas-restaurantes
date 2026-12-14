import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyEarnCodeWithOwner } from "@/lib/loyalty-otp";
import { trustDevice, trustedCookie, trustedTokenFromRequest } from "@/lib/loyalty-trusted-device";
import { rateLimit } from "@/lib/rate-limit";
import { ipFromRequest } from "@/lib/request";

const schema = z.object({
  otpId: z.uuid(),
  code: z.string().trim().max(10),
  /** Recordar este celular (solo lo manda la encuesta por QR, nunca la tablet). */
  remember: z.boolean().optional(),
});

/**
 * El comensal escribe el código que le llegó por WhatsApp. Si viene de su propio celular, se
 * recuerda el navegador por 90 días para no volver a mandarle código (sesión larga).
 */
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  const rl = await rateLimit(`otp-verify:ip:${ipFromRequest(req)}`, 30, 10 * 60);
  if (!rl.ok) return NextResponse.json({ status: "rate_limited", retryAfterSec: rl.retryAfterSec }, { status: 429 });
  const { result, owner } = await verifyEarnCodeWithOwner(parsed.data.otpId, parsed.data.code);
  const res = NextResponse.json(result);
  const fromTablet = !!req.headers.get("authorization");
  if (owner && parsed.data.remember && !fromTablet) {
    const token = await trustDevice(trustedTokenFromRequest(req), owner.organizationId, owner.phone);
    res.cookies.set(trustedCookie(token));
  }
  return res;
}
