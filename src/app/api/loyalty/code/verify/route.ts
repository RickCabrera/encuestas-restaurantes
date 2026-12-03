import { NextResponse } from "next/server";
import { z } from "zod";
import { verifyEarnCode } from "@/lib/loyalty-otp";
import { rateLimit } from "@/lib/rate-limit";
import { ipFromRequest } from "@/lib/request";

const schema = z.object({ otpId: z.uuid(), code: z.string().trim().max(10) });

/** El comensal escribe el código que le llegó por WhatsApp. */
export async function POST(req: Request) {
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  const rl = await rateLimit(`otp-verify:ip:${ipFromRequest(req)}`, 30, 10 * 60);
  if (!rl.ok) return NextResponse.json({ status: "rate_limited", retryAfterSec: rl.retryAfterSec }, { status: 429 });
  return NextResponse.json(await verifyEarnCode(parsed.data.otpId, parsed.data.code));
}
