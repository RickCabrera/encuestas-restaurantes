"use client";

import { useState } from "react";
import { formatPesos, parseAmountToCents, pointsForSpend, type SpendRate } from "@/lib/loyalty-rate";
import type { OpenBill } from "./storage";

/**
 * Cuenta pagada en partes (modo mesero): antes de cada encuesta se registra cuánto pagó esa persona.
 * Lo que paga se resta de lo que falta, así que las partes nunca suman más que el total del ticket.
 */
export function BillPart({
  bill,
  rate,
  onActivity,
  onContinue,
  onClose,
}: {
  bill: OpenBill;
  rate: SpendRate;
  onActivity: () => void;
  onContinue: (amountCents: number) => void;
  onClose: () => void;
}) {
  const remaining = Math.max(0, bill.totalCents - bill.paidCents);
  const [amountText, setAmountText] = useState("");
  const [confirmClose, setConfirmClose] = useState(false);
  const amountCents = parseAmountToCents(amountText);
  const tooMuch = !!amountCents && amountCents > remaining;
  const valid = !!amountCents && !tooMuch;
  const points = valid ? pointsForSpend(amountCents, rate) : 0;

  return (
    <main
      className="flex h-full flex-col items-center overflow-y-auto bg-paper px-6 py-8"
      onPointerDown={onActivity}
      onKeyDown={onActivity}
    >
      <p className="text-lg text-ink-soft">{bill.table ? `Mesa ${bill.table}` : "Sin mesa"} · Cuenta en partes</p>
      <h1 className="mt-1 text-center font-display text-4xl font-semibold">
        {bill.parts === 0 ? "¿Cuánto paga la primera persona?" : "¿Cuánto paga la siguiente persona?"}
      </h1>

      <div className="mt-6 grid w-full max-w-md grid-cols-3 gap-2 text-center">
        <Figure label="Total" value={formatPesos(bill.totalCents)} />
        <Figure label={bill.parts === 1 ? "Pagó 1 persona" : `Pagaron ${bill.parts}`} value={formatPesos(bill.paidCents)} />
        <Figure label="Falta" value={formatPesos(remaining)} strong />
      </div>

      <div className="mt-7 w-full max-w-md">
        <label htmlFor="part-amount" className="mb-2 block text-[15px] font-medium text-ink-soft">
          Lo que pagó esta persona
        </label>
        <div className="flex items-center rounded-2xl border-2 border-line bg-surface focus-within:border-[var(--accent,#0e8a6e)]">
          <span className="pl-5 font-display text-3xl text-ink-faint">$</span>
          <input
            id="part-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            maxLength={12}
            value={amountText}
            onChange={(e) => {
              onActivity();
              setAmountText(e.target.value.replace(/[^\d.,]/g, ""));
            }}
            className="h-16 w-full bg-transparent px-3 font-display text-3xl tabular-nums outline-none"
          />
        </div>
        <p className={`mt-2 min-h-6 text-[16px] ${tooMuch ? "text-chile" : "text-ink-soft"}`} aria-live="polite">
          {tooMuch
            ? `Es más de lo que falta por pagar (${formatPesos(remaining)}).`
            : amountText && !amountCents
              ? "Escribe un monto válido, por ejemplo 350 o 1250.50"
              : valid
                ? `= ${points.toLocaleString("es-MX")} ${points === 1 ? "punto" : "puntos"}`
                : ""}
        </p>
        <button
          type="button"
          onClick={() => {
            onActivity();
            setAmountText((remaining / 100).toFixed(2));
          }}
          className="mt-1 rounded-full border border-line bg-surface px-4 py-2 text-[16px] font-medium text-ink"
        >
          Paga todo lo que falta ({formatPesos(remaining)})
        </button>
      </div>

      <div className="mt-8 grid w-full max-w-md gap-3">
        <button
          type="button"
          disabled={!valid}
          onClick={() => valid && onContinue(amountCents)}
          className="h-16 rounded-2xl bg-basil text-xl font-semibold text-white disabled:opacity-40"
        >
          Continuar a la encuesta
        </button>
        {confirmClose ? (
          <div className="rounded-2xl border-2 border-mustard bg-surface p-4 text-center">
            <p className="text-[17px] text-ink">
              {remaining > 0
                ? `Faltan ${formatPesos(remaining)} por registrar. Si cierras la cuenta, esa parte se queda sin puntos.`
                : "¿Cerrar la cuenta?"}
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setConfirmClose(false)}
                className="h-12 rounded-xl border border-line text-lg font-medium"
              >
                Seguir
              </button>
              <button type="button" onClick={onClose} className="h-12 rounded-xl bg-chile text-lg font-semibold text-white">
                Cerrar cuenta
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => {
              onActivity();
              setConfirmClose(true);
            }}
            className="h-14 rounded-2xl border border-line bg-surface text-lg font-medium text-ink-soft"
          >
            Ya no hay más personas: cerrar la cuenta
          </button>
        )}
      </div>
    </main>
  );
}

function Figure({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={`rounded-2xl border p-3 ${strong ? "border-basil bg-surface" : "border-line bg-surface"}`}>
      <p className="text-[13px] text-ink-soft">{label}</p>
      <p className={`font-display text-xl tabular-nums ${strong ? "font-semibold text-basil" : "text-ink"}`}>{value}</p>
    </div>
  );
}
