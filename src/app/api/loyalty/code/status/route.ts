import { NextResponse } from "next/server";
import { isUuid } from "@/lib/ids";
import { inboundStatus } from "@/lib/loyalty-otp";
import { trustDevice, trustedCookie, trustedTokenFromRequest } from "@/lib/loyalty-trusted-device";

/**
 * Confirmación al revés: la pantalla pregunta cada pocos segundos si ya llegó el mensaje del
 * comensal. Desde su propio celular (remember=1, sin token de tablet) se recuerda el celular igual
 * que al escribir un código.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const otpId = url.searchParams.get("otpId") ?? "";
  if (!isUuid(otpId)) return NextResponse.json({ status: "expired" });
  const { status, owner } = await inboundStatus(otpId);
  const res = NextResponse.json({ status }, { headers: { "Cache-Control": "no-store" } });
  if (status === "verified" && owner && url.searchParams.get("remember") === "1" && !req.headers.get("authorization")) {
    const token = await trustDevice(trustedTokenFromRequest(req), owner.organizationId, owner.phone);
    res.cookies.set(trustedCookie(token));
  }
  return res;
}
