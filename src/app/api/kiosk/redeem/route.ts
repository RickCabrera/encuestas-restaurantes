import { NextResponse } from "next/server";
import { z } from "zod";
import { authenticateDevice } from "@/lib/device-auth";
import { restaurantAllowed } from "@/lib/license-local";
import { kioskRedeemInfo, LoyaltyError, redeemRewardFromDevice } from "@/lib/loyalty";
import { inboundStatus, requestRedeemFromDevice } from "@/lib/loyalty-otp";

export const dynamic = "force-dynamic";

/**
 * Canjear puntos desde la tablet (botón "Canjear puntos" de la pantalla de mesa).
 * POST { step: "info", phone }                         → saldo y premios
 * POST { step: "request", phone, rewardId }            → confirmación por WhatsApp (QR) o código
 * POST { step: "redeem", phone, rewardId, otpId?, code? } → canjea
 * GET  ?otpId=…                                        → ¿ya confirmó con WhatsApp?
 */
const schema = z.discriminatedUnion("step", [
  z.object({ step: z.literal("info"), phone: z.string().trim().min(1).max(20) }),
  z.object({ step: z.literal("request"), phone: z.string().trim().min(1).max(20), rewardId: z.uuid() }),
  z.object({
    step: z.literal("redeem"),
    phone: z.string().trim().min(1).max(20),
    rewardId: z.uuid(),
    otpId: z.uuid().nullish(),
    code: z.string().trim().max(10).nullish(),
  }),
]);

async function device(req: Request) {
  const d = await authenticateDevice(req);
  if (!d) return { error: NextResponse.json({ error: "Tablet no vinculada" }, { status: 401 }) };
  if (!(await restaurantAllowed(d.restaurantId))) {
    return { error: NextResponse.json({ error: "Este negocio no tiene licencia activa de Cuéntanos." }, { status: 402 }) };
  }
  return { device: d };
}

export async function POST(req: Request) {
  const { device: d, error } = await device(req);
  if (!d) return error;
  const parsed = schema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Datos inválidos" }, { status: 400 });
  const body = parsed.data;
  try {
    if (body.step === "info") return NextResponse.json(await kioskRedeemInfo(d, body.phone));
    if (body.step === "request") return NextResponse.json(await requestRedeemFromDevice(d, body));
    const r = await redeemRewardFromDevice(d, body);
    return NextResponse.json({ ok: true, balance: r.balance, rewardName: r.reward.name });
  } catch (e) {
    if (e instanceof LoyaltyError) return NextResponse.json({ error: e.message }, { status: 422 });
    throw e;
  }
}

export async function GET(req: Request) {
  const { device: d, error } = await device(req);
  if (!d) return error;
  const otpId = new URL(req.url).searchParams.get("otpId") ?? "";
  if (!z.uuid().safeParse(otpId).success) return NextResponse.json({ status: "expired" });
  const { status } = await inboundStatus(otpId, "REDEEM", d.organizationId);
  return NextResponse.json({ status }, { headers: { "Cache-Control": "no-store" } });
}
