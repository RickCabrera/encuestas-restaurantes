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

/**
 * Si Meta rechaza un envío por algo de la cuenta (sin método de pago, plantilla que no existe o
 * no aprobada, token vencido…), por un rato no se pide código: los puntos se ganan y se canjean
 * como si WhatsApp estuviera apagado, en lugar de dejar a todos sin puntos. Después de
 * BLOCK_MS se vuelve a intentar solo; "Revisar ahora" en Conexiones lo reintenta al momento.
 */
const BLOCK_MS = 10 * 60_000;
type WaState = { blockedUntil: number; lastError: { at: Date; code: number | null; message: string } | null };
// En globalThis: Next.js carga este módulo por separado para las rutas de la API y las páginas, y
// el aviso tiene que ser el mismo para todos dentro del proceso.
const g = globalThis as typeof globalThis & { __cuentanosWhatsapp?: WaState };
const state: WaState = (g.__cuentanosWhatsapp ??= { blockedUntil: 0, lastError: null });

export function whatsappBlocked() {
  return Date.now() < state.blockedUntil;
}

export function whatsappLastError() {
  return state.lastError;
}

/** Vuelve a intentar al momento (Conexiones → Revisar ahora). */
export function clearWhatsappBlock() {
  state.blockedUntil = 0;
}

function markAccountProblem(code: number | null, message: string) {
  state.blockedUntil = Date.now() + BLOCK_MS;
  state.lastError = { at: new Date(), code, message };
  logger.warn("whatsapp.account_problem", { code, message, retryInMin: BLOCK_MS / 60_000 });
}

/**
 * Confirmación "al revés" (sin plantillas ni método de pago): el comensal manda desde su WhatsApp
 * un mensaje ya escrito con un código al número de Cuéntanos; el webhook lo recibe y confirma el
 * número. Los mensajes que llegan y las respuestas dentro de las 24 h no cuestan.
 * WHATSAPP_INBOUND_NUMBER: el número de Cuéntanos como lo usa wa.me (p. ej. 522285275231).
 */
export function inboundNumber() {
  const n = (process.env.WHATSAPP_INBOUND_NUMBER ?? "").replace(/\D/g, "");
  return n.length >= 10 ? n : null;
}

export function inboundEnabled() {
  return whatsappMode() === "live" && !!inboundNumber() && !!process.env.WHATSAPP_APP_SECRET;
}

export function inboundText(code: string) {
  return `Hola Cuéntanos, mi código es ${code}`;
}

export function inboundLink(code: string) {
  return `https://wa.me/${inboundNumber()}?text=${encodeURIComponent(inboundText(code))}`;
}

/** Respuesta de texto libre (gratis dentro de las 24 h después de que el cliente escribió). */
export async function sendText(waId: string, body: string) {
  if (whatsappMode() !== "live") {
    logger.info("whatsapp.text_dry", { body });
    return;
  }
  try {
    const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${process.env.WHATSAPP_PHONE_NUMBER_ID}/messages`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        recipient_type: "individual",
        to: waId,
        type: "text",
        text: { body },
      }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) logger.warn("whatsapp.text_failed", { status: res.status, body: (await res.text()).slice(0, 300) });
  } catch (e) {
    logger.warn("whatsapp.text_failed", { message: (e as Error).message });
  }
}

/**
 * Suscribe la cuenta de WhatsApp a la app y apunta los avisos a nuestro webhook (con el token del
 * usuario del sistema; no hace falta entrar a la app de Meta). Idempotente.
 */
export async function subscribeWebhook(callbackUrl: string) {
  const waba = process.env.WHATSAPP_WABA_ID;
  const verify = process.env.WHATSAPP_VERIFY_TOKEN;
  const appId = process.env.WHATSAPP_APP_ID;
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!process.env.WHATSAPP_TOKEN || !waba || !verify) {
    return { ok: false as const, detail: "Faltan WHATSAPP_TOKEN, WHATSAPP_WABA_ID o WHATSAPP_VERIFY_TOKEN." };
  }
  try {
    // 1. Webhook de la app para el campo "messages" (token de la app: identificador|clave secreta).
    if (appId && appSecret) {
      const form = new URLSearchParams({
        object: "whatsapp_business_account",
        callback_url: callbackUrl,
        verify_token: verify,
        fields: "messages",
        access_token: `${appId}|${appSecret}`,
      });
      const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${appId}/subscriptions`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: { message?: string; error_user_msg?: string } };
        return { ok: false as const, detail: `webhook de la app: ${b.error?.error_user_msg || b.error?.message || res.status}` };
      }
    }
    // 2. Que la cuenta de WhatsApp de Cuéntanos mande sus avisos a la app.
    const r = await graph(`${waba}/subscribed_apps`, {
      method: "POST",
      body: JSON.stringify({ override_callback_uri: callbackUrl, verify_token: verify }),
    });
    if (!r.ok) {
      return { ok: false as const, detail: r.body.error?.error_user_msg || r.body.error?.message || "Meta no lo aceptó" };
    }
    return { ok: true as const };
  } catch (e) {
    return { ok: false as const, detail: (e as Error).message };
  }
}

/** ¿Se pide código de WhatsApp para ganar y canjear puntos? */
export function loyaltyVerificationEnabled() {
  return whatsappMode() !== "off" && !whatsappBlocked();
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
      if (errCode === 131026 || errCode === 131030) return { ok: false, reason: "invalid_number" };
      markAccountProblem(errCode ?? null, body.error?.message ?? `HTTP ${res.status}`);
      // 132001: la plantilla no existe en ese idioma. Se crea sola (si Meta lo permite ya).
      if (errCode === 132001) void ensureOtpTemplate().catch(() => {});
      return { ok: false, reason: "failed" };
    }
    state.lastError = null;
    return { ok: true, messageId: body.messages?.[0]?.id ?? null };
  } catch (e) {
    logger.error("whatsapp.send_error", { message: (e as Error).message });
    markAccountProblem(null, (e as Error).message);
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

// ───────── Plantilla del código (se crea sola) ─────────

export type TemplateStatus =
  | { state: "not_configured"; detail: string }
  | { state: "missing" }
  | { state: "error"; detail: string }
  | { state: "found"; status: string; rejected?: string | null };

function templateName() {
  return process.env.WHATSAPP_OTP_TEMPLATE || "codigo_verificacion";
}
function templateLang() {
  return process.env.WHATSAPP_OTP_LANG || "es_MX";
}

async function graph(path: string, init?: RequestInit) {
  const res = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${process.env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & {
    error?: { code?: number; message?: string; error_user_msg?: string };
  };
  return { ok: res.ok, body };
}

/** Estado de la plantilla en Meta (necesita WHATSAPP_WABA_ID: el identificador de la cuenta de WhatsApp). */
export async function otpTemplateStatus(): Promise<TemplateStatus> {
  const waba = process.env.WHATSAPP_WABA_ID;
  if (!process.env.WHATSAPP_TOKEN || !waba) {
    return { state: "not_configured", detail: "Faltan WHATSAPP_TOKEN o WHATSAPP_WABA_ID." };
  }
  try {
    const r = await graph(
      `${waba}/message_templates?name=${encodeURIComponent(templateName())}&fields=name,language,status,rejected_reason&limit=50`,
    );
    if (!r.ok) return { state: "error", detail: r.body.error?.error_user_msg || r.body.error?.message || "Meta no respondió" };
    const list = (r.body.data as { name: string; language: string; status: string; rejected_reason?: string }[]) ?? [];
    const t = list.find((x) => x.name === templateName() && x.language === templateLang());
    return t ? { state: "found", status: t.status, rejected: t.rejected_reason ?? null } : { state: "missing" };
  } catch (e) {
    return { state: "error", detail: (e as Error).message };
  }
}

let creating: Promise<TemplateStatus> | null = null;

/**
 * Crea la plantilla de autenticación si no existe: categoría AUTENTICACIÓN, recomendación de
 * seguridad, vence en 10 minutos y botón "Copiar código" (lo que espera sendVerificationCode).
 * Meta la revisa; las de autenticación se aprueban en minutos.
 */
export function ensureOtpTemplate(): Promise<TemplateStatus> {
  creating ??= (async () => {
    const current = await otpTemplateStatus();
    if (current.state !== "missing") return current;
    const r = await graph(`${process.env.WHATSAPP_WABA_ID}/message_templates`, {
      method: "POST",
      body: JSON.stringify({
        name: templateName(),
        language: templateLang(),
        category: "AUTHENTICATION",
        components: [
          { type: "BODY", add_security_recommendation: true },
          { type: "FOOTER", code_expiration_minutes: 10 },
          { type: "BUTTONS", buttons: [{ type: "OTP", otp_type: "COPY_CODE", text: "Copiar código" }] },
        ],
      }),
    });
    if (!r.ok) {
      const detail = r.body.error?.error_user_msg || r.body.error?.message || "Meta no la aceptó";
      logger.warn("whatsapp.template_create_failed", { detail });
      return { state: "error", detail } as TemplateStatus;
    }
    logger.info("whatsapp.template_created", { status: r.body.status ?? null });
    return { state: "found", status: String(r.body.status ?? "PENDING") } as TemplateStatus;
  })().finally(() => {
    creating = null;
  });
  return creating;
}
