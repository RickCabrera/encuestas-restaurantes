export type RunnerQuestion = {
  id: string;
  type: "YES_NO" | "RATING_5" | "NPS_10" | "SINGLE_CHOICE" | "TEXT";
  text: string;
  required: boolean;
  options?: { choices?: string[] } | null;
};

export type RunnerSurvey = {
  id: string;
  welcomeText: string;
  closingText: string;
  questions: RunnerQuestion[];
  /** Puntos que gana el comensal si deja su celular al final. 0 o ausente: no se piden. */
  loyaltyPoints?: number;
  /** Veces al día que un mismo celular puede ganar puntos en esta sucursal (ausente: 1). */
  loyaltyEarnsPerDay?: number;
  /** Meses que duran los puntos (0 = no vencen). */
  loyaltyExpiryMonths?: number;
  /**
   * Cómo se ganan los puntos. FIXED (o ausente): `loyaltyPoints` fijos. WAITER: el mesero captura el
   * consumo en la tablet y la tablet pone aquí los puntos de ese comensal. POS: según la cuenta de la
   * mesa en SoftRestaurant (se acreditan al cobrarse).
   */
  loyaltyMode?: "FIXED" | "WAITER" | "POS";
  /** Por consumo: cada `pesos` pesos dan `points` puntos. */
  loyaltySpend?: { pesos: number; points: number };
  /** Modo mesero: la tablet deja pagar la cuenta en partes (cada comensal registra lo que pagó). */
  loyaltySplitBills?: boolean;
  /** Modo SoftRestaurant por persona: puntos por persona y el producto que cuenta una persona. */
  loyaltyPersons?: { points: number; product: string | null } | null;
  /** "Reglas del juego" del programa de puntos (se muestran junto al celular). */
  loyaltyRules?: string[] | null;
};

export type RunnerRestaurant = {
  name: string;
  logoUrl?: string | null;
  primaryColor: string;
};

export type AnswerValue = boolean | number | string;

export type SubmitPayload = {
  id: string;
  surveyId: string;
  answers: Record<string, AnswerValue>;
  startedAt: string;
  submittedAt: string;
  tableRef?: string | null;
  /** Celular para el programa de puntos (10 dígitos). */
  phone?: string | null;
  /** Código de WhatsApp ya verificado (cuando el servidor pide verificación). */
  loyaltyOtpId?: string | null;
  /** Modo WAITER: consumo y foto del ticket que capturó el mesero. */
  spend?: {
    amountCents: number;
    /** En una cuenta dividida solo la primera parte trae la foto. */
    photo?: string | null;
    capturedAt?: string | null;
    /** Cuenta pagada en partes: `amountCents` es lo que pagó este comensal. */
    bill?: { id: string; totalCents: number } | null;
    ocr?: { status: "MATCH" | "MISMATCH" | "UNREADABLE" | "SKIPPED"; amounts?: number[]; totalGuess?: number | null } | null;
  } | null;
  website?: string; // honeypot
};

/** Lo que contestó el servidor sobre los puntos (la tablet no lo sabe: envía en segundo plano). */
export type LoyaltyOutcome =
  | { status: "earned"; points: number; balance: number }
  | { status: "already_today"; balance: number }
  | { status: "invalid_phone" }
  | { status: "unverified" }
  | { status: "pending" };

/** Respuesta al pedir el código de WhatsApp para ganar puntos. */
export type CodeRequestOutcome =
  | { status: "sent"; otpId: string; maskedPhone: string; resendInSec: number }
  /** Confirmación al revés: el comensal manda el código desde su WhatsApp (waLink). */
  | { status: "inbound"; otpId: string; code: string; waLink: string; expiresInSec: number }
  /** Ya confirmó este número en este celular: no se manda WhatsApp. */
  | { status: "trusted"; otpId: string }
  | { status: "not_required" }
  | { status: "already_today"; balance: number }
  | { status: "invalid_phone" }
  | { status: "invalid_number" }
  | { status: "rate_limited"; retryAfterSec: number }
  | { status: "send_failed" }
  | { status: "off" }
  /** Sin internet (la tablet puede estar desconectada). */
  | { status: "offline" };

export type CodeVerifyOutcome =
  | { status: "verified" }
  | { status: "wrong_code"; attemptsLeft: number }
  | { status: "expired" }
  | { status: "too_many_attempts" }
  | { status: "rate_limited"; retryAfterSec: number }
  | { status: "offline" };

/** Cómo pide y revisa el código cada pantalla (QR o tablet). Sin esto no se pide código. */
export type LoyaltyCodeApi = {
  request: (phone: string) => Promise<CodeRequestOutcome>;
  verify: (otpId: string, code: string) => Promise<CodeVerifyOutcome>;
  /** Confirmación al revés: ¿ya llegó el mensaje del comensal? */
  inboundStatus: (otpId: string) => Promise<{ status: "pending" | "verified" | "expired" | "offline" }>;
};

/**
 * Llamadas a /api/loyalty/code desde el navegador (con el token de la tablet si hay).
 * `rememberDevice`: solo en el celular del comensal (QR). Al confirmar el código, el servidor recuerda
 * ese celular y ya no le manda WhatsApp. Nunca en la tablet.
 */
export function loyaltyCodeApi(surveyId: string, token?: string | null, opts: { rememberDevice?: boolean } = {}): LoyaltyCodeApi {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const post = async <T>(url: string, body: unknown): Promise<T | { status: "offline" }> => {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        cache: "no-store",
        credentials: "same-origin",
      });
      const data = (await res.json().catch(() => null)) as T | null;
      return data && typeof data === "object" && "status" in data ? data : { status: "offline" };
    } catch {
      return { status: "offline" };
    }
  };
  return {
    request: (phone) => post<CodeRequestOutcome>("/api/loyalty/code", { surveyId, phone }),
    verify: (otpId, code) =>
      post<CodeVerifyOutcome>("/api/loyalty/code/verify", {
        otpId,
        code,
        remember: !token && !!opts.rememberDevice,
      }),
    inboundStatus: async (otpId) => {
      try {
        const remember = !token && opts.rememberDevice ? "&remember=1" : "";
        const res = await fetch(`/api/loyalty/code/status?otpId=${encodeURIComponent(otpId)}${remember}`, {
          headers,
          cache: "no-store",
          credentials: "same-origin",
        });
        const data = (await res.json().catch(() => null)) as { status?: string } | null;
        return data?.status === "verified" || data?.status === "pending" || data?.status === "expired"
          ? { status: data.status }
          : { status: "offline" };
      } catch {
        return { status: "offline" };
      }
    },
  };
}

export type SubmitOutcome = { loyalty?: LoyaltyOutcome | null } | void;

/** Elige texto blanco u oscuro según la luminancia del color de marca. */
export function readableOn(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.45 ? "#1c2621" : "#ffffff";
}

export function uuid() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  // Respaldo para navegadores viejos sin randomUUID.
  return "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) =>
    (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16),
  );
}

/** Aviso del programa de puntos que ve el comensal (tablet y QR). */
export function pointsNotice(expiryMonths?: number) {
  const m = expiryMonths ?? 3;
  const vence = m > 0 ? ` Los puntos vencen a ${m === 1 ? "1 mes" : `los ${m} meses`} de ganarse.` : "";
  return `El programa de puntos está sujeto a cambios sin previo aviso.${vence} Aviso de privacidad: cuentanos.com.mx/privacidad`;
}

/** ¿La encuesta pide el celular para puntos? */
export function surveyGivesPoints(s: RunnerSurvey | null | undefined) {
  if (!s) return false;
  if (s.loyaltyMode === "POS") return true;
  return (s.loyaltyPoints ?? 0) > 0;
}

/** ¿El programa de puntos está activo en esta sucursal (para mostrar "Canjear puntos")? */
export function programActive(s: RunnerSurvey | null | undefined) {
  if (!s) return false;
  return (s.loyaltyMode ?? "FIXED") !== "FIXED" || (s.loyaltyPoints ?? 0) > 0;
}
