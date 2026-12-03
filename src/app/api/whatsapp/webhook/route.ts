import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { recordDeliveryStatus } from "@/lib/loyalty-otp";
import { validWebhookSignature } from "@/lib/whatsapp";

/**
 * Webhook de la app de Meta de Cuéntanos (solo de este proyecto).
 * GET: Meta lo verifica una vez con WHATSAPP_VERIFY_TOKEN.
 * POST: estados de entrega de los códigos (sent, delivered, read, failed). No respondemos mensajes.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const token = process.env.WHATSAPP_VERIFY_TOKEN;
  if (token && url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === token) {
    return new Response(url.searchParams.get("hub.challenge") ?? "", { status: 200 });
  }
  return new Response("Forbidden", { status: 403 });
}

type StatusChange = { id: string; status: string; errors?: { code?: number; title?: string }[] };
type Payload = { entry?: { changes?: { value?: { statuses?: StatusChange[] } }[] }[] };

export async function POST(req: Request) {
  const raw = await req.text();
  if (!validWebhookSignature(raw, req.headers.get("x-hub-signature-256"))) {
    return new Response("Bad signature", { status: 401 });
  }
  let body: Payload;
  try {
    body = JSON.parse(raw) as Payload;
  } catch {
    return NextResponse.json({ ok: true });
  }
  for (const entry of body.entry ?? []) {
    for (const change of entry.changes ?? []) {
      for (const s of change.value?.statuses ?? []) {
        await recordDeliveryStatus(s.id, s.status);
        if (s.status === "failed") logger.warn("whatsapp.delivery_failed", { id: s.id, errors: s.errors });
      }
    }
  }
  return NextResponse.json({ ok: true });
}
