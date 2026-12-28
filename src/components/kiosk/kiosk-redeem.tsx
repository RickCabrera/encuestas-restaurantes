"use client";

import { useEffect, useState } from "react";
import { kioskStore } from "./storage";

/**
 * Canjear puntos desde la tablet (botón "Canjear puntos" de la pantalla de mesa).
 * El mesero escribe el celular del comensal, eligen el premio y el comensal confirma con su
 * WhatsApp escaneando un QR (o escribiendo el código, si así está configurado).
 */

type Reward = { id: string; name: string; description: string | null; pointsCost: number };
type Step =
  | { kind: "phone" }
  | { kind: "rewards"; phone: string; balance: number; rewards: Reward[]; nightPricing?: boolean }
  | { kind: "whatsapp"; phone: string; reward: Reward; otpId: string; code: string; waLink: string }
  | { kind: "code"; phone: string; reward: Reward; otpId: string; maskedPhone: string }
  | { kind: "done"; rewardName: string; balance: number };

const n = (v: number) => v.toLocaleString("es-MX");

async function api<T>(init: { method: "POST"; body: unknown } | { method: "GET"; query: string }): Promise<T> {
  const token = kioskStore.getToken();
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(init.method === "GET" ? `/api/kiosk/redeem?${init.query}` : "/api/kiosk/redeem", {
    method: init.method,
    headers,
    cache: "no-store",
    body: init.method === "POST" ? JSON.stringify(init.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) throw new Error(data.error ?? "No se pudo completar. Intenta de nuevo.");
  return data;
}

export function KioskRedeem({ onClose, onActivity }: { onClose: () => void; onActivity: () => void }) {
  const [step, setStep] = useState<Step>({ kind: "phone" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const run = async (fn: () => Promise<void>) => {
    onActivity();
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sin conexión. Revisa el internet de la tablet.");
    } finally {
      setBusy(false);
    }
  };

  const redeem = (phone: string, reward: Reward, otpId: string | null, code: string | null) =>
    run(async () => {
      const r = await api<{ balance: number; rewardName: string }>({
        method: "POST",
        body: { step: "redeem", phone, rewardId: reward.id, otpId, code },
      });
      setStep({ kind: "done", rewardName: r.rewardName, balance: r.balance });
    });

  const choose = (phone: string, reward: Reward) =>
    run(async () => {
      const r = await api<
        | { status: "inbound"; otpId: string; code: string; waLink: string }
        | { status: "sent"; otpId: string; maskedPhone: string }
        | { status: "not_required" }
        | { status: "invalid_phone" | "invalid_number" | "rate_limited" | "send_failed" | "off" }
      >({ method: "POST", body: { step: "request", phone, rewardId: reward.id } });
      if (r.status === "inbound") setStep({ kind: "whatsapp", phone, reward, otpId: r.otpId, code: r.code, waLink: r.waLink });
      else if (r.status === "sent") setStep({ kind: "code", phone, reward, otpId: r.otpId, maskedPhone: r.maskedPhone });
      else if (r.status === "not_required") await redeem(phone, reward, null, null);
      else if (r.status === "rate_limited") throw new Error("Demasiados intentos. Espera unos minutos.");
      else throw new Error("No se pudo pedir la confirmación. Revisa el número.");
    });

  // Confirmación por WhatsApp: pregunta cada 2.5 s si ya llegó el mensaje del comensal.
  useEffect(() => {
    if (step.kind !== "whatsapp") return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const r = await api<{ status: string }>({ method: "GET", query: `otpId=${encodeURIComponent(step.otpId)}` });
        if (stop) return;
        if (r.status === "verified") {
          void redeem(step.phone, step.reward, step.otpId, null);
          return;
        }
        if (r.status === "expired") {
          setError("Se acabó el tiempo para confirmar. Vuelve a elegir el premio.");
          return;
        }
      } catch {
        // Sin conexión un momento: se sigue intentando.
      }
      onActivity();
      timer = setTimeout(tick, 2500);
    };
    timer = setTimeout(tick, 2500);
    return () => {
      stop = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  return (
    <main
      className="flex h-full flex-col items-center overflow-y-auto bg-paper px-6 py-10"
      onPointerDown={onActivity}
      onKeyDown={onActivity}
    >
      <div className="flex w-full max-w-md flex-1 flex-col items-center justify-center">
        {step.kind === "phone" ? (
          <>
            <h1 className="text-center font-display text-4xl font-semibold">Canjear puntos</h1>
            <p className="mt-3 mb-6 text-center text-lg text-ink-soft">Escribe el celular del comensal.</p>
            <PhonePad
              busy={busy}
              error={error}
              onSubmit={(phone) =>
                run(async () => {
                  const r = await api<{ phone: string; balance: number; rewards: Reward[]; nightPricing?: boolean }>({
                    method: "POST",
                    body: { step: "info", phone },
                  });
                  setStep({
                    kind: "rewards",
                    phone: r.phone,
                    balance: r.balance,
                    rewards: r.rewards,
                    nightPricing: r.nightPricing,
                  });
                })
              }
            />
          </>
        ) : step.kind === "rewards" ? (
          <>
            <p className="text-lg text-ink-soft">Puntos disponibles</p>
            <p className="font-display text-6xl font-semibold tabular-nums">{n(step.balance)}</p>
            <p className="mt-6 mb-3 text-center text-lg text-ink-soft">
              {step.rewards.length === 0 ? "Aún no hay premios en el catálogo." : "Elige el premio:"}
            </p>
            {step.nightPricing ? (
              <p className="-mt-1 mb-3 text-center text-[15px] text-ink-soft">
                Horario de noche: cada punto vale menos, por eso los premios cuestan más puntos.
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="mb-3 text-center text-[15px] text-chile">
                {error}
              </p>
            ) : null}
            <div className="flex w-full flex-col gap-3">
              {step.rewards.map((r) => {
                const enough = step.balance >= r.pointsCost;
                return (
                  <button
                    key={r.id}
                    type="button"
                    disabled={!enough || busy}
                    onClick={() => void choose(step.phone, r)}
                    className="flex min-h-16 w-full items-center justify-between gap-4 rounded-2xl border border-line bg-surface px-5 py-3 text-left disabled:opacity-40"
                  >
                    <span>
                      <span className="block text-lg font-medium text-ink">{r.name}</span>
                      {r.description ? <span className="block text-[15px] text-ink-soft">{r.description}</span> : null}
                    </span>
                    <span className="shrink-0 font-display text-xl font-semibold tabular-nums">{n(r.pointsCost)} pts</span>
                  </button>
                );
              })}
            </div>
          </>
        ) : step.kind === "whatsapp" ? (
          <WhatsAppConfirm step={step} error={error} busy={busy} />
        ) : step.kind === "code" ? (
          <>
            <h1 className="text-center font-display text-3xl font-semibold">Código de WhatsApp</h1>
            <p className="mt-3 mb-6 text-center text-lg text-ink-soft">
              Le mandamos un código al {step.maskedPhone}. Escríbelo aquí.
            </p>
            <CodePad busy={busy} error={error} onSubmit={(code) => void redeem(step.phone, step.reward, step.otpId, code)} />
          </>
        ) : (
          <>
            <p className="text-6xl" aria-hidden>
              🎉
            </p>
            <h1 className="mt-4 text-center font-display text-4xl font-semibold">¡Canjeado!</h1>
            <p className="mt-3 text-center text-xl">{step.rewardName}</p>
            <p className="mt-2 text-center text-lg text-ink-soft">Le quedan {n(step.balance)} puntos.</p>
          </>
        )}
      </div>

      <button
        type="button"
        onClick={onClose}
        disabled={busy && step.kind !== "whatsapp"}
        className="mt-8 h-14 w-full max-w-md rounded-2xl border border-line bg-surface text-lg font-medium text-ink disabled:opacity-40"
      >
        {step.kind === "done" ? "Listo" : "Cancelar"}
      </button>
    </main>
  );
}

function WhatsAppConfirm({
  step,
  error,
  busy,
}: {
  step: Extract<Step, { kind: "whatsapp" }>;
  error: string | null;
  busy: boolean;
}) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void import("qrcode").then((QR) =>
      QR.toDataURL(step.waLink, { margin: 1, width: 320 }).then((url) => {
        if (alive) setQr(url);
      }),
    );
    return () => {
      alive = false;
    };
  }, [step.waLink]);
  return (
    <>
      <h1 className="text-center font-display text-3xl font-semibold">Confirma con WhatsApp</h1>
      <p className="mt-3 mb-6 text-center text-lg text-ink-soft">
        Para canjear <strong className="text-ink">{step.reward.name}</strong> ({n(step.reward.pointsCost)} pts), el comensal
        escanea el código con su celular y envía el mensaje.
      </p>
      {qr ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={qr} alt="Código QR para abrir WhatsApp" width={240} height={240} className="rounded-2xl bg-white p-2" />
      ) : (
        <div className="h-[240px] w-[240px] animate-pulse rounded-2xl bg-line-soft" aria-hidden />
      )}
      <p className="mt-4 text-base text-ink-soft">
        Código: <strong className="font-mono text-xl tracking-[0.2em] text-ink">{step.code}</strong>
      </p>
      <p role={error ? "alert" : "status"} className={`mt-3 text-center text-[15px] ${error ? "text-chile" : "text-ink-soft"}`}>
        {error ?? (busy ? "¡Confirmado! Canjeando…" : "Esperando el mensaje…")}
      </p>
    </>
  );
}

const KEYS = ["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "⌫"];

/** Teclado para escribir el celular (10 dígitos). */
function PhonePad({ busy, error, onSubmit }: { busy: boolean; error: string | null; onSubmit: (phone: string) => void }) {
  return <DigitPad length={10} label="Ver puntos" busy={busy} error={error} onSubmit={onSubmit} format={formatPhone} />;
}

function CodePad({ busy, error, onSubmit }: { busy: boolean; error: string | null; onSubmit: (code: string) => void }) {
  return <DigitPad length={6} label="Canjear" busy={busy} error={error} onSubmit={onSubmit} format={(v) => v} />;
}

function formatPhone(v: string) {
  return [v.slice(0, 2), v.slice(2, 6), v.slice(6, 10)].filter(Boolean).join(" ");
}

function DigitPad({
  length,
  label,
  busy,
  error,
  onSubmit,
  format,
}: {
  length: number;
  label: string;
  busy: boolean;
  error: string | null;
  onSubmit: (v: string) => void;
  format: (v: string) => string;
}) {
  const [value, setValue] = useState("");
  const press = (k: string) => {
    if (k === "⌫") setValue((v) => v.slice(0, -1));
    else if (k) setValue((v) => (v.length < length ? v + k : v));
  };
  return (
    <div className="w-full max-w-sm">
      <div className="mb-2 flex h-16 items-center justify-center rounded-2xl border-2 border-line bg-surface font-display text-3xl font-semibold tracking-wider tabular-nums">
        {value ? format(value) : <span className="text-ink-faint">{"·".repeat(length)}</span>}
      </div>
      <p role="alert" className="mb-3 min-h-6 text-center text-[15px] text-chile">
        {error ?? ""}
      </p>
      <div className="grid grid-cols-3 gap-3">
        {KEYS.map((k, i) =>
          k ? (
            <button
              key={i}
              type="button"
              onClick={() => press(k)}
              aria-label={k === "⌫" ? "Borrar" : k}
              className="h-16 rounded-2xl border border-line bg-surface font-display text-3xl font-semibold"
            >
              {k}
            </button>
          ) : (
            <span key={i} />
          ),
        )}
      </div>
      <button
        type="button"
        disabled={value.length !== length || busy}
        onClick={() => onSubmit(value)}
        className="mt-4 h-16 w-full rounded-2xl bg-[var(--color-basil)] font-display text-2xl font-semibold text-white disabled:opacity-40"
      >
        {busy ? "Un momento…" : label}
      </button>
    </div>
  );
}
