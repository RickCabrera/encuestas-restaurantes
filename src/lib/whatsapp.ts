import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { logger } from "./logger";

/**
 * Envío de códigos de verificación por WhatsApp (Cloud API de Meta) con una plantilla de
 * categoría AUTENTICACIÓN y botón "Copiar código". Configuración en docs/WHATSAPP.md.
 *
 * - WHATSAPP_TOKEN y WHATSAPP_PHONE_NUMBER_ID: con ambos se mandan mensajes reales.
 * - WHATSAPP_DRY_RUN=1: no manda nada; escribe el código en el log (desarrollo y pruebas).
 * - Sin nada configurado: el programa de puntos funciona sin verificación (como antes).
 */

const GRAPH_VERSION = process.env.WHATSAPP_GRAPH_VERSION || "v23.0";

export function whatsappMode(): "live" | "dry-run" | "off" {
  if (process.env.WHATSAPP_DRY_RUN === "1") return "dry-run";
  if (process.env.WHATSAPP_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID) return "live";
  return "off";
}

/** ¿Se pide código de WhatsApp para ganar y canjear puntos? */
export function loyaltyVerificationEnabled() {
  return whatsappMode() !== "off";
}

export type SendResult = { ok: true; messageId: string | null } | { ok: false; reason: "invalid_number" | "failed" };

/** Últimos códigos "enviados" en modo de prueba (solo para tests y desarrollo). */
export const dryRunOutbox: { to: string; code: string }[] = [];

/** Manda el código a un celular mexicano de 10 dígitos. */
export async function sendVerificationCode(phone10: string, code: string): Promise<SendResult> {
  const to = `52${phone10}`;
  const mode = whatsappMode();
  if (mode === "dry-run") {
    dryRunOutbox.push({ to, code });
    if (dryRunOutbox.length > 50) dryRunOutbox.shift();
    logger.info("whatsapp.dry_run", { to, code });
    return { ok: true, messageId: null };
  }
  if (mode === "off") return { ok: false, reason: "failed" };

  const template = process.env.WHATSAPP_OTP_TEMPLATE || "codigo_verificacion";
  const lang = process.env.WHATSAPP_OTP_LANG || "es_MX";
  try {
    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to,
        type: "template",
        template: {
          name: template,
          language: { code: lang },
          components: [
            { type: "body", parameters: [{ type: "text", text: code }] },
            // Botón "Copiar código" de las plantillas de autenticación.
            { type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] },
          ],
        },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    const body = (await res.json().catch(() => ({}))) as {
      messages?: { id: string }[];
      error?: { code?: number; message?: string };
    };
    if (!res.ok) {
      const errCode = body.error?.code;
      logger.error("whatsapp.send_failed", { status: res.status, code: errCode, message: body.error?.message });
      // 131026: el número no tiene WhatsApp / no puede recibir. 100 con "phone" suele ser número inválido.
      return { ok: false, reason: errCode === 131026 || errCode === 131030 ? "invalid_number" : "failed" };
    }
    return { ok: true, messageId: body.messages?.[0]?.id ?? null };
  } catch (e) {
    logger.error("whatsapp.send_error", { message: (e as Error).message });
    return { ok: false, reason: "failed" };
  }
}

/** Valida la firma X-Hub-Signature-256 de los avisos del webhook (con el App Secret de la app de Meta). */
export function validWebhookSignature(rawBody: string, header: string | null) {
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret || !header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(rawBody).digest();
  const given = Buffer.from(header.slice(7), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
