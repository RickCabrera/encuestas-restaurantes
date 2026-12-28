"use client";

import { ArrowLeft } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { rateLabel } from "@/lib/loyalty-rate";
import { maskPhone, normalizePhone } from "@/lib/phone";
import { QuestionInput } from "./question-input";
import {
  pointsNotice,
  type AnswerValue,
  type LoyaltyCodeApi,
  type LoyaltyOutcome,
  readableOn,
  type RunnerRestaurant,
  type RunnerSurvey,
  type SubmitOutcome,
  type SubmitPayload,
  uuid,
} from "./types";

type Stage = "welcome" | "questions" | "points" | "submitting" | "done" | "error";

export type SurveyRunnerProps = {
  survey: RunnerSurvey;
  restaurant: RunnerRestaurant;
  /** Envía la respuesta. Debe lanzar error si no se pudo guardar. */
  onSubmit: (payload: SubmitPayload) => Promise<SubmitOutcome>;
  /** Mostrar la pantalla de bienvenida antes de la primera pregunta. */
  showWelcome?: boolean;
  /** Se llama al terminar (el kiosko la usa para reiniciar). */
  onDone?: () => void;
  /** Se llama con cada interacción (el kiosko reinicia su temporizador de inactividad). */
  onActivity?: () => void;
  /** Texto pequeño bajo el mensaje final. */
  doneNote?: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
  /**
   * Recordar el celular en este dispositivo (solo en el celular del comensal, nunca en la tablet
   * del restaurante, que la usan muchas personas).
   */
  rememberPhoneKey?: string;
  /**
   * Pedir y revisar el código de WhatsApp antes de dar puntos. Si el servidor no pide verificación
   * contesta "not_required" y se envía como antes. Sin esta prop (vista previa) no se pide código.
   */
  loyaltyCode?: LoyaltyCodeApi;
};

function readPhone(key?: string) {
  if (!key) return "";
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

export function SurveyRunner({
  survey,
  restaurant,
  onSubmit,
  showWelcome = true,
  onDone,
  onActivity,
  doneNote,
  footer,
  className,
  rememberPhoneKey,
  loyaltyCode,
}: SurveyRunnerProps) {
  const [stage, setStage] = useState<Stage>(showWelcome ? "welcome" : "questions");
  const [index, setIndex] = useState(0);
  const [answers, setAnswers] = useState<Record<string, AnswerValue>>({});
  const [error, setError] = useState<string | null>(null);
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  /** Celular con el que se envió (o null si fue sin puntos) y lo que dijo el servidor. */
  const [sentPhone, setSentPhone] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<LoyaltyOutcome | null>(null);
  /** El envío salió de la pantalla de puntos (para seguir mostrándola mientras se envía). */
  const [fromPoints, setFromPoints] = useState(false);
  const lastPhone = useRef<string | null>(null);
  const lastOtp = useRef<string | null>(null);
  /** Paso dentro de "points": escribir el celular o el código que llegó por WhatsApp. */
  const [pointsStep, setPointsStep] = useState<"phone" | "code" | "whatsapp">("phone");
  /** Confirmación al revés: el comensal manda el código desde su WhatsApp. */
  const [inbound, setInbound] = useState<{ id: string; code: string; waLink: string; phone: string } | null>(null);
  const [inboundExpired, setInboundExpired] = useState(false);
  const [inboundQr, setInboundQr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [otp, setOtp] = useState<{ id: string; masked: string; phone: string } | null>(null);
  const [code, setCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [resendIn, setResendIn] = useState(0);
  const points = survey.loyaltyPoints ?? 0;
  const earnsPerDay = survey.loyaltyEarnsPerDay ?? 1;
  const posMode = survey.loyaltyMode === "POS";
  const spendRate = survey.loyaltySpend;
  const persons = posMode ? (survey.loyaltyPersons ?? null) : null;
  const [showRules, setShowRules] = useState(false);
  const askPhone = points > 0 || posMode;
  const startedAt = useRef<string>(new Date().toISOString());
  const responseId = useRef<string>(uuid());
  const honeypot = useRef<HTMLInputElement>(null);
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  const qs = survey.questions;
  const q = qs[index];
  const isLast = index === qs.length - 1;
  const current = q ? answers[q.id] : undefined;
  const hasValue = current !== undefined && !(typeof current === "string" && current.trim() === "");

  const brandStyle = useMemo(
    () =>
      ({
        "--brand": restaurant.primaryColor,
        "--brand-ink": readableOn(restaurant.primaryColor),
      }) as React.CSSProperties,
    [restaurant.primaryColor],
  );

  useEffect(
    () => () => {
      if (advanceTimer.current) clearTimeout(advanceTimer.current);
    },
    [],
  );

  // Mueve el foco a la pregunta al cambiar, para lectores de pantalla y teclado.
  useEffect(() => {
    if (stage === "questions" || stage === "points") headingRef.current?.focus();
  }, [index, stage, pointsStep]);

  useEffect(() => {
    // Leer localStorage solo en el cliente; evita desajustes de hidratación.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (rememberPhoneKey) setPhone(readPhone(rememberPhoneKey));
  }, [rememberPhoneKey]);

  const start = () => {
    onActivity?.();
    startedAt.current = new Date().toISOString();
    setStage("questions");
  };

  const submit = useCallback(
    async (
      finalAnswers: Record<string, AnswerValue>,
      withPhone: string | null,
      otpId: string | null = null,
      knownOutcome: LoyaltyOutcome | null = null,
    ) => {
      setStage("submitting");
      setError(null);
      lastPhone.current = withPhone;
      lastOtp.current = otpId;
      const cleaned: Record<string, AnswerValue> = {};
      for (const [k, v] of Object.entries(finalAnswers)) {
        if (typeof v === "string") {
          if (v.trim()) cleaned[k] = v.trim();
        } else cleaned[k] = v;
      }
      try {
        const result = await onSubmit({
          id: responseId.current,
          surveyId: survey.id,
          answers: cleaned,
          startedAt: startedAt.current,
          submittedAt: new Date().toISOString(),
          ...(withPhone ? { phone: withPhone } : {}),
          ...(otpId ? { loyaltyOtpId: otpId } : {}),
          website: honeypot.current?.value || undefined,
        });
        const shownPhone = withPhone ?? (knownOutcome ? normalizePhone(phone) : null);
        setSentPhone(shownPhone);
        setOutcome(knownOutcome ?? (result && result.loyalty ? result.loyalty : null));
        if (shownPhone && rememberPhoneKey) {
          try {
            localStorage.setItem(rememberPhoneKey, shownPhone);
          } catch {
            /* navegación privada */
          }
        }
        setStage("done");
        onDone?.();
      } catch (e) {
        setError((e as Error).message || "No pudimos enviar tu respuesta.");
        setStage("error");
      }
    },
    [onSubmit, onDone, survey.id, rememberPhoneKey, phone],
  );

  // Cuenta regresiva para "Reenviar código".
  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);

  // Confirmación al revés: pregunta cada 2.5 s si ya llegó el mensaje del comensal.
  useEffect(() => {
    if (pointsStep !== "whatsapp" || !inbound || inboundExpired || !loyaltyCode || stage !== "points") return;
    let stop = false;
    const tick = async () => {
      const r = await loyaltyCode.inboundStatus(inbound.id);
      if (stop) return;
      if (r.status === "verified") {
        setFromPoints(true);
        void submit(answers, inbound.phone, inbound.id);
        return;
      }
      if (r.status === "expired") {
        setInboundExpired(true);
        return;
      }
      onActivity?.(); // que la tablet no regrese al inicio mientras el comensal manda el mensaje
      timer = setTimeout(tick, 2500);
    };
    let timer = setTimeout(tick, 2500);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // submit/answers cambian de identidad; solo importa el paso y la confirmación.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pointsStep, inbound, inboundExpired, stage]);

  // En la tablet, un QR para abrir WhatsApp en el celular del comensal.
  useEffect(() => {
    if (!inbound || rememberPhoneKey) return;
    let alive = true;
    void import("qrcode").then((QR) =>
      QR.toDataURL(inbound.waLink, { margin: 1, width: 320 }).then((url) => {
        if (alive) setInboundQr(url);
      }),
    );
    return () => {
      alive = false;
    };
  }, [inbound, rememberPhoneKey]);

  /** Pide el código. Devuelve true si se mandó y hay que escribirlo. */
  const sendCode = async (normalized: string) => {
    if (!loyaltyCode) {
      setFromPoints(true);
      void submit(answers, normalized);
      return;
    }
    setBusy(true);
    setPhoneError(null);
    setCodeError(null);
    const r = await loyaltyCode.request(normalized);
    setBusy(false);
    onActivity?.();
    switch (r.status) {
      case "sent":
        setOtp({ id: r.otpId, masked: r.maskedPhone, phone: normalized });
        setCode("");
        setResendIn(r.resendInSec);
        setPointsStep("code");
        return;
      case "inbound":
        setInbound({ id: r.otpId, code: r.code, waLink: r.waLink, phone: normalized });
        setInboundExpired(false);
        setPointsStep("whatsapp");
        return;
      case "trusted":
        // Este celular ya confirmó ese número antes: no se manda WhatsApp.
        setFromPoints(true);
        void submit(answers, normalized, r.otpId);
        return;
      case "not_required":
        setFromPoints(true);
        void submit(answers, normalized);
        return;
      case "already_today":
        // No se gasta un mensaje: se envía la encuesta y se avisa que hoy ya sumó.
        setFromPoints(true);
        void submit(answers, null, null, { status: "already_today", balance: r.balance });
        return;
      case "invalid_phone":
        setPhoneError("Escribe tu celular a 10 dígitos.");
        return;
      case "invalid_number":
        setPhoneError("Ese número no tiene WhatsApp. Revisa que esté bien escrito.");
        return;
      case "rate_limited":
        setPhoneError(`Pediste muchos códigos. Intenta en ${Math.ceil(r.retryAfterSec / 60)} min o envía sin puntos.`);
        return;
      case "offline":
        setPhoneError("Sin internet no podemos mandarte el código. Puedes enviar sin puntos.");
        return;
      default:
        setPhoneError("No pudimos mandar el código por WhatsApp. Puedes enviar sin puntos.");
    }
  };

  const confirmCode = async () => {
    if (!otp || !loyaltyCode) return;
    onActivity?.();
    const clean = code.replace(/\D/g, "");
    if (clean.length !== 6) {
      setCodeError("El código tiene 6 números.");
      return;
    }
    setBusy(true);
    setCodeError(null);
    const r = await loyaltyCode.verify(otp.id, clean);
    setBusy(false);
    switch (r.status) {
      case "verified":
        setFromPoints(true);
        void submit(answers, otp.phone, otp.id);
        return;
      case "wrong_code":
        setCodeError(`Código incorrecto. Te ${r.attemptsLeft === 1 ? "queda 1 intento" : `quedan ${r.attemptsLeft} intentos`}.`);
        return;
      case "expired":
        setCodeError("El código venció. Pide uno nuevo.");
        setResendIn(0);
        return;
      case "too_many_attempts":
        setCodeError("Demasiados intentos. Pide un código nuevo.");
        setResendIn(0);
        return;
      case "rate_limited":
        setCodeError("Demasiados intentos. Espera un momento.");
        return;
      default:
        setCodeError("Sin conexión. Intenta de nuevo.");
    }
  };

  const submitWithPhone = () => {
    onActivity?.();
    const normalized = normalizePhone(phone);
    if (!normalized) {
      setPhoneError("Escribe tu celular a 10 dígitos.");
      return;
    }
    setPhoneError(null);
    void sendCode(normalized);
  };

  const submitWithoutPhone = () => {
    onActivity?.();
    setFromPoints(true);
    void submit(answers, null);
  };

  const next = useCallback(
    (overrideAnswers?: Record<string, AnswerValue>) => {
      const a = overrideAnswers ?? answers;
      if (!isLast) setIndex((i) => i + 1);
      else if (askPhone) setStage("points");
      else void submit(a, null);
    },
    [answers, isLast, submit, askPhone],
  );

  const setValue = (v: AnswerValue) => {
    onActivity?.();
    const updated = { ...answers, [q.id]: v };
    setAnswers(updated);
    // Avance automático en preguntas de un toque (excepto la última, que confirma con "Enviar").
    if (q.type !== "TEXT" && !isLast) {
      if (advanceTimer.current) clearTimeout(advanceTimer.current);
      advanceTimer.current = setTimeout(() => setIndex((i) => Math.min(i + 1, qs.length - 1)), 320);
    }
  };

  const back = () => {
    onActivity?.();
    if (advanceTimer.current) clearTimeout(advanceTimer.current);
    if (stage === "points" && pointsStep !== "phone") {
      setPointsStep("phone");
      setCodeError(null);
    } else if (stage === "points") setStage("questions");
    else if (index > 0) setIndex((i) => i - 1);
    else if (showWelcome) setStage("welcome");
  };

  const progress = stage === "done" || stage === "points" ? 100 : Math.round((index / Math.max(qs.length, 1)) * 100);

  return (
    <div style={brandStyle} className={cn("@container flex min-h-full flex-col bg-paper text-ink", className)}>
      {/* Honeypot: invisible para personas, los bots lo llenan. */}
      <div aria-hidden inert className="absolute -left-[9999px] h-0 w-0 overflow-hidden">
        <label>
          No llenar
          <input ref={honeypot} type="text" name="website" tabIndex={-1} autoComplete="off" />
        </label>
      </div>

      <header className="flex items-center gap-3 px-5 pt-5 @2xl:px-8 @2xl:pt-6">
        {restaurant.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={restaurant.logoUrl} alt="" className="h-10 w-10 rounded-lg object-contain @2xl:h-12 @2xl:w-12" />
        ) : null}
        <p className="font-display text-lg font-semibold @2xl:text-xl">{restaurant.name}</p>
      </header>

      {stage === "questions" || stage === "points" || stage === "submitting" ? (
        <div
          className="mx-5 mt-5 h-1.5 overflow-hidden rounded-full bg-line @2xl:mx-8"
          role="progressbar"
          aria-valuenow={progress}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label="Avance"
        >
          <div
            className="h-full rounded-full bg-[var(--brand)] transition-[width] duration-300"
            style={{ width: `${progress}%` }}
          />
        </div>
      ) : null}

      <main className="flex flex-1 flex-col items-center justify-center px-5 py-8 text-center @2xl:px-8">
        {stage === "welcome" ? (
          <div className="max-w-2xl">
            <h1 className="font-display text-[clamp(34px,6cqi,64px)] font-semibold leading-[1.05]">¿Cómo estuvo todo hoy?</h1>
            {survey.welcomeText ? (
              <p className="mx-auto mt-5 max-w-lg text-lg text-ink-soft @2xl:text-xl">{survey.welcomeText}</p>
            ) : null}
            <button
              type="button"
              onClick={start}
              className="mt-10 inline-flex h-16 items-center rounded-full bg-[var(--brand)] px-12 font-display text-2xl font-semibold text-[var(--brand-ink)] transition-transform active:scale-95"
            >
              Comenzar
            </button>
            {askPhone ? (
              <p className="mx-auto mt-8 max-w-md text-[13px] leading-snug text-ink-faint">
                {pointsNotice(survey.loyaltyExpiryMonths)}
              </p>
            ) : null}
          </div>
        ) : null}

        {(stage === "questions" || (stage === "submitting" && !fromPoints)) && q ? (
          <div key={q.id} className="flex w-full max-w-3xl flex-col items-center gap-10">
            <div>
              <p className="mb-3 text-[15px] text-ink-soft">
                Pregunta {index + 1} de {qs.length}
                {!q.required ? " (opcional)" : ""}
              </p>
              <h2
                ref={headingRef}
                tabIndex={-1}
                className="font-display text-[clamp(28px,4.4cqi,48px)] font-semibold leading-[1.1] outline-none"
              >
                {q.text}
              </h2>
            </div>
            <QuestionInput question={q} value={current} onChange={setValue} />
          </div>
        ) : null}

        {(stage === "points" || (stage === "submitting" && fromPoints)) && pointsStep === "phone" ? (
          <form
            className="flex w-full max-w-xl flex-col items-center gap-8"
            onSubmit={(e) => {
              e.preventDefault();
              submitWithPhone();
            }}
          >
            <div>
              <p className="mb-3 text-[15px] text-ink-soft">Último paso (opcional)</p>
              <h2
                ref={headingRef}
                tabIndex={-1}
                className="font-display text-[clamp(28px,4.4cqi,48px)] font-semibold leading-[1.1] outline-none"
              >
                {persons
                  ? "¿Quieres ganar puntos por las personas de tu mesa?"
                  : posMode
                    ? "¿Quieres ganar puntos por tu consumo?"
                    : `¿Quieres ganar ${points.toLocaleString("es-MX")} ${points === 1 ? "punto" : "puntos"}?`}
              </h2>
              <p className="mx-auto mt-4 max-w-md text-lg text-ink-soft">
                Escribe tu celular para acumular puntos en {restaurant.name} y canjearlos por premios.
                {persons ? (
                  <span className="mt-2 block">
                    {persons.points === 1 ? "1 punto" : `${persons.points} puntos`} por cada persona
                    {persons.product ? ` (cada ${persons.product.toLowerCase()} que se cobra)` : ""}. Se suman cuando se cobre la
                    cuenta de tu mesa.
                  </span>
                ) : posMode && spendRate ? (
                  <span className="mt-2 block">{rateLabel(spendRate)}. Se suman cuando se cobre la cuenta de tu mesa.</span>
                ) : null}
              </p>
            </div>
            <div className="w-full max-w-sm">
              <label htmlFor="loyalty-phone" className="sr-only">
                Celular a 10 dígitos
              </label>
              <input
                id="loyalty-phone"
                name="phone"
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="55 1234 5678"
                maxLength={16}
                value={phone}
                disabled={stage === "submitting" || busy}
                onChange={(e) => {
                  onActivity?.();
                  setPhone(e.target.value);
                  if (phoneError) setPhoneError(null);
                }}
                aria-invalid={!!phoneError}
                aria-describedby={phoneError ? "loyalty-phone-error" : "loyalty-phone-hint"}
                className="h-16 w-full rounded-2xl border-2 border-line bg-surface px-5 text-center font-display text-3xl tracking-wider tabular-nums outline-none focus:border-[var(--brand)]"
              />
              {phoneError ? (
                <p id="loyalty-phone-error" role="alert" className="mt-2 text-[15px] text-chile">
                  {phoneError}
                </p>
              ) : (
                <p id="loyalty-phone-hint" className="mt-2 text-[14px] text-ink-faint">
                  {!loyaltyCode
                    ? "Solo lo usamos para tus puntos."
                    : rememberPhoneKey
                      ? "La primera vez confirmarás tu número con WhatsApp; después ya no en este celular."
                      : "Confirmarás tu número con WhatsApp."}{" "}
                  {earnsPerDay <= 1 ? "Máximo una vez al día por sucursal." : `Máximo ${earnsPerDay} veces al día por sucursal.`}
                  <span className="mt-1 block">{pointsNotice(survey.loyaltyExpiryMonths)}</span>
                  {survey.loyaltyRules?.length ? (
                    <button
                      type="button"
                      onClick={() => {
                        onActivity?.();
                        setShowRules(true);
                      }}
                      className="mt-2 inline-flex min-h-11 items-center rounded-full border border-line px-4 text-[15px] font-medium text-ink"
                    >
                      Reglas del juego y aviso de privacidad
                    </button>
                  ) : null}
                </p>
              )}
            </div>
            <div className="flex flex-col items-center gap-3">
              <button
                type="submit"
                disabled={stage === "submitting" || busy || !phone.trim()}
                className="inline-flex h-14 items-center rounded-full bg-[var(--brand)] px-10 font-display text-xl font-semibold text-[var(--brand-ink)] transition-opacity disabled:opacity-40"
              >
                {stage === "submitting"
                  ? "Enviando…"
                  : busy
                    ? "Mandando código…"
                    : loyaltyCode
                      ? "Continuar"
                      : "Sumar puntos y enviar"}
              </button>
              <button
                type="button"
                onClick={submitWithoutPhone}
                disabled={stage === "submitting" || busy}
                className="inline-flex h-12 items-center rounded-full px-6 text-lg text-ink-soft hover:bg-line-soft disabled:opacity-40"
              >
                Enviar sin puntos
              </button>
            </div>
          </form>
        ) : null}

        {showRules && survey.loyaltyRules?.length ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="rules-title"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
            onClick={() => setShowRules(false)}
          >
            <div
              className="max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-3xl bg-surface p-6 text-left shadow-xl"
              onClick={(e) => {
                e.stopPropagation();
                onActivity?.();
              }}
            >
              <h3 id="rules-title" className="font-display text-2xl font-semibold">
                Reglas del juego
              </h3>
              <ul className="mt-4 list-disc space-y-2 pl-5 text-[16px] leading-snug text-ink">
                {survey.loyaltyRules.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
              <h4 className="mt-6 font-display text-lg font-semibold">Aviso de privacidad</h4>
              <p className="mt-2 text-[15px] leading-snug text-ink-soft">
                Solo guardamos tu celular y tus puntos (fecha, sucursal y la cuenta o encuesta que los generó) para llevar tu
                saldo, confirmar por WhatsApp que el número es tuyo y entregarte tus premios. No te mandamos publicidad ni lo
                compartimos con nadie. Dejarlo es opcional. Para consultar, corregir o borrar tus datos, pídelo en el restaurante.
                Aviso completo: cuentanos.com.mx/privacidad
              </p>
              <button
                type="button"
                onClick={() => setShowRules(false)}
                className="mt-6 inline-flex h-12 w-full items-center justify-center rounded-full bg-[var(--brand)] font-display text-lg font-semibold text-[var(--brand-ink)]"
              >
                Entendido
              </button>
            </div>
          </div>
        ) : null}

        {(stage === "points" || (stage === "submitting" && fromPoints)) && pointsStep === "code" && otp ? (
          <form
            className="flex w-full max-w-xl flex-col items-center gap-8"
            onSubmit={(e) => {
              e.preventDefault();
              void confirmCode();
            }}
          >
            <div>
              <p className="mb-3 text-[15px] text-ink-soft">Confirma tu celular</p>
              <h2
                ref={headingRef}
                tabIndex={-1}
                className="font-display text-[clamp(28px,4.4cqi,48px)] font-semibold leading-[1.1] outline-none"
              >
                Escribe el código de WhatsApp
              </h2>
              <p className="mx-auto mt-4 max-w-md text-lg text-ink-soft">
                Te lo mandamos al {otp.masked}. Llega en unos segundos.
              </p>
            </div>
            <div className="w-full max-w-xs">
              <label htmlFor="loyalty-code" className="sr-only">
                Código de 6 números
              </label>
              <input
                id="loyalty-code"
                name="code"
                type="text"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                maxLength={6}
                value={code}
                disabled={stage === "submitting" || busy}
                onChange={(e) => {
                  onActivity?.();
                  setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
                  if (codeError) setCodeError(null);
                }}
                aria-invalid={!!codeError}
                aria-describedby={codeError ? "loyalty-code-error" : undefined}
                className="h-16 w-full rounded-2xl border-2 border-line bg-surface px-5 text-center font-display text-4xl tracking-[0.4em] tabular-nums outline-none focus:border-[var(--brand)]"
              />
              {codeError ? (
                <p id="loyalty-code-error" role="alert" className="mt-2 text-[15px] text-chile">
                  {codeError}
                </p>
              ) : null}
            </div>
            <div className="flex flex-col items-center gap-3">
              <button
                type="submit"
                disabled={stage === "submitting" || busy || code.length !== 6}
                className="inline-flex h-14 items-center rounded-full bg-[var(--brand)] px-10 font-display text-xl font-semibold text-[var(--brand-ink)] transition-opacity disabled:opacity-40"
              >
                {stage === "submitting" ? "Enviando…" : busy ? "Revisando…" : "Confirmar y sumar puntos"}
              </button>
              <div className="flex flex-wrap items-center justify-center gap-1">
                <button
                  type="button"
                  onClick={() => void sendCode(otp.phone)}
                  disabled={stage === "submitting" || busy || resendIn > 0}
                  className="inline-flex h-11 items-center rounded-full px-4 text-base text-ink-soft hover:bg-line-soft disabled:opacity-40"
                >
                  {resendIn > 0 ? `Reenviar código (${resendIn})` : "Reenviar código"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onActivity?.();
                    setPointsStep("phone");
                    setCodeError(null);
                  }}
                  disabled={stage === "submitting" || busy}
                  className="inline-flex h-11 items-center rounded-full px-4 text-base text-ink-soft hover:bg-line-soft disabled:opacity-40"
                >
                  Cambiar número
                </button>
                <button
                  type="button"
                  onClick={submitWithoutPhone}
                  disabled={stage === "submitting" || busy}
                  className="inline-flex h-11 items-center rounded-full px-4 text-base text-ink-soft hover:bg-line-soft disabled:opacity-40"
                >
                  Enviar sin puntos
                </button>
              </div>
            </div>
          </form>
        ) : null}

        {(stage === "points" || (stage === "submitting" && fromPoints)) && pointsStep === "whatsapp" && inbound ? (
          <div className="flex w-full max-w-xl flex-col items-center gap-7">
            <div>
              <p className="mb-3 text-[15px] text-ink-soft">Confirma tu celular</p>
              <h2
                ref={headingRef}
                tabIndex={-1}
                className="font-display text-[clamp(28px,4.4cqi,48px)] font-semibold leading-[1.1] outline-none"
              >
                Confirma con WhatsApp
              </h2>
              <p className="mx-auto mt-4 max-w-md text-lg text-ink-soft">
                {rememberPhoneKey
                  ? "Toca el botón: se abre WhatsApp con el mensaje listo. Solo envíalo y regresa aquí."
                  : "Escanea el código con la cámara de tu celular: se abre WhatsApp con el mensaje listo. Solo envíalo."}
              </p>
            </div>
            {inboundExpired ? (
              <div className="flex flex-col items-center gap-3">
                <p role="alert" className="text-[15px] text-chile">
                  Se acabó el tiempo para confirmar.
                </p>
                <button
                  type="button"
                  onClick={() => void sendCode(inbound.phone)}
                  disabled={busy}
                  className="inline-flex h-14 items-center rounded-full bg-[var(--brand)] px-10 font-display text-xl font-semibold text-[var(--brand-ink)] disabled:opacity-40"
                >
                  Generar otro
                </button>
              </div>
            ) : (
              <>
                {rememberPhoneKey ? (
                  <a
                    href={inbound.waLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={() => onActivity?.()}
                    className="inline-flex h-16 items-center gap-3 rounded-full bg-[#25D366] px-10 font-display text-xl font-semibold text-white"
                  >
                    Abrir WhatsApp
                  </a>
                ) : inboundQr ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={inboundQr}
                    alt="Código QR para abrir WhatsApp"
                    width={240}
                    height={240}
                    className="rounded-2xl bg-white p-2"
                  />
                ) : (
                  <div className="h-[240px] w-[240px] animate-pulse rounded-2xl bg-line-soft" aria-hidden />
                )}
                <p className="text-base text-ink-soft">
                  Tu código: <strong className="font-mono text-xl tracking-[0.2em] text-ink">{inbound.code}</strong>
                </p>
                <p className="text-[15px] text-ink-soft" role="status">
                  {stage === "submitting" ? "¡Confirmado! Sumando tus puntos…" : "Esperando tu mensaje…"}
                </p>
              </>
            )}
            <div className="flex flex-wrap items-center justify-center gap-1">
              <button
                type="button"
                onClick={() => {
                  onActivity?.();
                  setPointsStep("phone");
                }}
                disabled={stage === "submitting" || busy}
                className="inline-flex h-11 items-center rounded-full px-4 text-base text-ink-soft hover:bg-line-soft disabled:opacity-40"
              >
                Cambiar número
              </button>
              <button
                type="button"
                onClick={submitWithoutPhone}
                disabled={stage === "submitting" || busy}
                className="inline-flex h-11 items-center rounded-full px-4 text-base text-ink-soft hover:bg-line-soft disabled:opacity-40"
              >
                Enviar sin puntos
              </button>
            </div>
          </div>
        ) : null}

        {stage === "done" ? (
          <div className="max-w-2xl" role="status">
            <svg viewBox="0 0 64 64" className="mx-auto mb-6 h-20 w-20" aria-hidden>
              <circle cx="32" cy="32" r="30" fill="var(--brand)" />
              <path
                d="M20 33l8 8 16-17"
                fill="none"
                stroke="var(--brand-ink)"
                strokeWidth="5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <h1 className="font-display text-[clamp(36px,6cqi,64px)] font-semibold leading-[1.05]">{survey.closingText}</h1>
            {/gracias/i.test(survey.closingText) ? null : (
              <p className="mt-4 text-lg text-ink-soft">Gracias por tomarte el tiempo.</p>
            )}
            {sentPhone ? (
              <LoyaltyNote outcome={outcome} phone={sentPhone} points={points} pos={posMode} byPersons={!!persons} />
            ) : null}
            {doneNote ? <div className="mt-6 text-sm text-ink-faint">{doneNote}</div> : null}
          </div>
        ) : null}

        {stage === "error" ? (
          <div className="max-w-lg" role="alert">
            <h1 className="font-display text-3xl font-semibold">No se envió tu respuesta</h1>
            <p className="mt-3 text-lg text-ink-soft">
              {error && /[.!?]$/.test(error) ? error : `${error}.`} Tus respuestas siguen aquí.
            </p>
            <button
              type="button"
              onClick={() => void submit(answers, lastPhone.current, lastOtp.current)}
              className="mt-8 inline-flex h-14 items-center rounded-full bg-[var(--brand)] px-10 font-display text-xl font-semibold text-[var(--brand-ink)]"
            >
              Reintentar
            </button>
          </div>
        ) : null}
      </main>

      {stage === "points" || (stage === "submitting" && fromPoints) ? (
        <nav className="flex items-center px-5 pb-6 @2xl:px-8 @2xl:pb-8">
          <button
            type="button"
            onClick={back}
            disabled={stage === "submitting"}
            className="inline-flex h-14 min-w-14 items-center gap-2 rounded-full px-4 text-lg text-ink-soft hover:bg-line-soft disabled:invisible"
          >
            <ArrowLeft size={22} aria-hidden /> Atrás
          </button>
        </nav>
      ) : null}

      {stage === "questions" || (stage === "submitting" && !fromPoints) ? (
        <nav className="flex items-center justify-between gap-3 px-5 pb-6 @2xl:px-8 @2xl:pb-8">
          <button
            type="button"
            onClick={back}
            disabled={(index === 0 && !showWelcome) || stage === "submitting"}
            className="inline-flex h-14 min-w-14 items-center gap-2 rounded-full px-4 text-lg text-ink-soft hover:bg-line-soft disabled:invisible"
          >
            <ArrowLeft size={22} aria-hidden /> Atrás
          </button>
          {isLast || q?.type === "TEXT" || (hasValue && q?.type === "SINGLE_CHOICE") ? (
            <div className="flex items-center gap-3">
              {q?.required && !hasValue ? (
                <span className="hidden text-[15px] text-ink-soft @md:inline">Elige una opción para continuar</span>
              ) : null}
              <button
                type="button"
                onClick={() => next()}
                disabled={(q?.required && !hasValue) || stage === "submitting"}
                className="inline-flex h-14 items-center rounded-full bg-[var(--brand)] px-10 font-display text-xl font-semibold text-[var(--brand-ink)] transition-opacity disabled:opacity-40"
              >
                {stage === "submitting"
                  ? "Enviando…"
                  : isLast
                    ? askPhone
                      ? "Continuar"
                      : "Enviar"
                    : hasValue
                      ? "Siguiente"
                      : "Omitir"}
              </button>
            </div>
          ) : !q?.required ? (
            <button
              type="button"
              onClick={() => next()}
              className="inline-flex h-14 items-center rounded-full px-6 text-lg text-ink-soft hover:bg-line-soft"
            >
              Omitir
            </button>
          ) : hasValue ? (
            <button
              type="button"
              onClick={() => next()}
              className="inline-flex h-14 items-center rounded-full px-6 text-lg font-medium text-ink hover:bg-line-soft"
            >
              Siguiente
            </button>
          ) : (
            <span />
          )}
        </nav>
      ) : null}

      {footer}
    </div>
  );
}

function LoyaltyNote({
  outcome,
  phone,
  points,
  pos,
  byPersons = false,
}: {
  byPersons?: boolean;
  outcome: LoyaltyOutcome | null;
  phone: string;
  points: number;
  pos?: boolean;
}) {
  const n = (v: number) => v.toLocaleString("es-MX");
  const box = "mx-auto mt-6 max-w-md rounded-2xl border border-line bg-surface px-5 py-4 text-lg";
  if (outcome?.status === "earned") {
    return (
      <div className={box}>
        <p className="font-display text-2xl font-semibold">¡Ganaste {n(outcome.points)} puntos!</p>
        <p className="mt-1 text-ink-soft">
          Tu saldo: <strong className="text-ink">{n(outcome.balance)}</strong> puntos ({maskPhone(phone)}).
        </p>
      </div>
    );
  }
  if (outcome?.status === "already_today") {
    return (
      <div className={box}>
        <p className="text-ink-soft">
          Hoy ya sumaste puntos en esta sucursal las veces permitidas. Tu saldo:{" "}
          <strong className="text-ink">{n(outcome.balance)}</strong> puntos.
        </p>
      </div>
    );
  }
  if (outcome?.status === "invalid_phone") return null;
  if (outcome?.status === "unverified") {
    return (
      <div className={box}>
        <p className="text-ink-soft">No pudimos confirmar tu celular, así que esta vez no se sumaron puntos.</p>
      </div>
    );
  }
  if (outcome?.status === "pending" || (pos && !outcome)) {
    return (
      <div className={box}>
        <p className="text-ink-soft">
          Tus puntos se suman al celular {maskPhone(phone)} en cuanto se cobre la cuenta de tu mesa,{" "}
          {byPersons ? "según las personas de tu mesa" : "según lo que consumiste"}.
        </p>
      </div>
    );
  }
  // Tablet: se envía en segundo plano (puede no haber internet), así que no sabemos el saldo.
  return (
    <div className={box}>
      <p className="text-ink-soft">
        Sumaremos tus {n(points)} puntos al celular {maskPhone(phone)}.
      </p>
    </div>
  );
}
