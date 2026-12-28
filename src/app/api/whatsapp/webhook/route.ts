import { NextResponse } from "next/server";
import { logger } from "@/lib/logger";
import { confirmInbound, recordDeliveryStatus } from "@/lib/loyalty-otp";
import { getLoyaltyRules } from "@/lib/queries/public";
import { sendText, validWebhookSignature } from "@/lib/whatsapp";

/**
 * Webhook de la app de Meta de Cuéntanos (solo de este proyecto).
 * GET: Meta lo verifica una vez con WHATSAPP_VERIFY_TOKEN.
 * POST: estados de entrega de los códigos (sent, delivered, read, failed) y mensajes que manda el
 * comensal para confirmar su número (confirmación al revés; recibirlos no cuesta). Se le contesta
 * con texto libre (WHATSAPP_INBOUND_REPLY=0 lo apaga).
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
type InboundMessage = { from: string; id: string; type: string; text?: { body?: string } };
type Payload = {
  entry?: { changes?: { value?: { statuses?: StatusChange[]; messages?: InboundMessage[] } }[] }[];
};

const REPLY = {
  verified: "✅ ¡Listo! Confirmamos tu número. Regresa a la encuesta: tus puntos se suman en un momento.",
  expired: "Ese código ya venció. En la encuesta toca «Generar otro» y vuelve a enviarlo.",
  not_found:
    "Hola 👋 Este WhatsApp es solo para confirmar los puntos de Cuéntanos. Para sumar puntos, contesta la encuesta del restaurante y toca «Confirmar con WhatsApp».",
};

/**
 * Al confirmar el número va el aviso: las reglas del juego del restaurante (cómo se ganan y vencen
 * los puntos, con qué promociones no aplica) y qué se hace con sus datos.
 */
async function verifiedReply(restaurantId?: string) {
  const base = (process.env.APP_URL ?? "https://cuentanos.com.mx").replace(/\/+$/, "");
  const rules = restaurantId ? await getLoyaltyRules(restaurantId).catch(() => null) : null;
  if (!rules) return `${REPLY.verified}\n\nAviso de privacidad: ${base}/privacidad`;
  const top = rules.rules.slice(0, 6).map((x) => `• ${x}`);
  return [
    REPLY.verified,
    "",
    `*${rules.title}*`,
    ...top,
    "",
    `Reglas completas y aviso de privacidad: ${base}/r/${rules.slug}/reglas`,
    "Solo usamos tu número para tus puntos: no te mandamos publicidad ni lo compartimos.",
  ].join("\n");
}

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
      for (const m of change.value?.messages ?? []) {
        if (m.type !== "text" || !m.text?.body || !m.from) continue;
        const r = await confirmInbound(m.from, m.text.body);
        // Se le contesta al comensal (WHATSAPP_INBOUND_REPLY=0 lo apaga). Ojo: desde el 1 de
        // octubre de 2026 Meta cobra estas respuestas y sin método de pago no las entrega.
        if (process.env.WHATSAPP_INBOUND_REPLY === "0") continue;
        await sendText(
          m.from,
          r.status === "mismatch"
            ? `Este WhatsApp no es el número que escribiste en la encuesta (${r.maskedPhone}). Escribe en la encuesta el número de este WhatsApp y vuelve a enviar el mensaje.`
            : r.status === "verified"
              ? await verifiedReply(r.restaurantId)
              : REPLY[r.status],
        );
      }
    }
  }
  return NextResponse.json({ ok: true });
}
