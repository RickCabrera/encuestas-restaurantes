"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import { saveLoyaltyProgramAction, saveRewardAction, saveSurveyPointsAction, setRewardActiveAction } from "@/app/actions/loyalty";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Field, Notice } from "@/components/ui/primitives";
import { SubmitButton } from "@/components/ui/submit-button";
import { type ActionState, initialState } from "@/lib/action-state";

const MONTH_LABEL = (m: number) => (m === 0 ? "No vencen" : m === 1 ? "1 mes" : `${m} meses`);

/** Encender/apagar el programa y cuánto duran los puntos. */
export function LoyaltyProgramForm({
  enabled,
  expiryMonths,
  verifyEachEarn,
  options,
}: {
  enabled: boolean;
  expiryMonths: number;
  verifyEachEarn: boolean;
  options: readonly number[];
}) {
  const [state, action] = useActionState(saveLoyaltyProgramAction, initialState);
  return (
    <form action={action} className="space-y-5">
      {state.error ? <Notice tone="red">{state.error}</Notice> : null}
      {state.ok && state.message ? <Notice tone="green">{state.message}</Notice> : null}
      <label className="flex items-start gap-3">
        <input type="checkbox" name="enabled" defaultChecked={enabled} className="mt-1 h-5 w-5 accent-[var(--accent)]" />
        <span>
          <strong className="text-ink">Programa de puntos activo</strong>
          <span className="block text-[15px] text-ink-soft">
            Si lo desactivas, las encuestas (QR y tablets) dejan de pedir el celular y no se gana ni se canjea en ninguna
            sucursal. Los saldos se conservan por si lo vuelves a activar.
          </span>
        </span>
      </label>
      <Field label="Los puntos duran" htmlFor="expiry-months">
        <select id="expiry-months" name="expiryMonths" className="input w-48" defaultValue={String(expiryMonths)}>
          {options.map((m) => (
            <option key={m} value={m}>
              {MONTH_LABEL(m)}
            </option>
          ))}
        </select>
      </Field>
      <p className="text-[15px] text-ink-soft">
        Cada punto vence a ese plazo desde que se ganó; al canjear se gastan primero los más viejos.
      </p>
      <Field label="Confirmar el celular con WhatsApp" htmlFor="verify-each">
        <select
          id="verify-each"
          name="verifyEachEarn"
          className="input w-full max-w-md"
          defaultValue={verifyEachEarn ? "each" : "first"}
        >
          <option value="first">Solo la primera vez y al canjear (recomendado)</option>
          <option value="each">Cada vez que gana puntos y al canjear</option>
        </select>
      </Field>
      <p className="text-[15px] text-ink-soft">
        Con &quot;Solo la primera vez&quot;, después de confirmar su número el comensal solo lo escribe para ganar puntos. Para
        canjear siempre se le pide confirmar.
      </p>
      <SubmitButton pendingText="Guardando…">Guardar</SubmitButton>
    </form>
  );
}

export function SurveyPointsForm({
  branches,
  max,
  maxPerDay,
}: {
  branches: { id: string; name: string; loyaltyPoints: number; loyaltyEarnsPerDay: number; active: boolean }[];
  max: number;
  maxPerDay: number;
}) {
  const [state, action] = useActionState(saveSurveyPointsAction, initialState);
  return (
    <form action={action} className="space-y-4">
      {state.error ? <Notice tone="red">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="green">{state.message}</Notice> : null}
      <div className="panel overflow-x-auto">
        <table className="table table-cards">
          <thead>
            <tr>
              <th>Sucursal</th>
              <th className="w-48">Puntos por encuesta</th>
              <th className="w-48">Veces por día</th>
            </tr>
          </thead>
          <tbody>
            {branches.map((b) => (
              <tr key={b.id}>
                <td>
                  <label htmlFor={`points-${b.id}`} className="font-medium">
                    {b.name}
                  </label>
                  {!b.active ? <span className="ml-2 text-[13px] text-ink-faint">(inactivo)</span> : null}
                </td>
                <td data-label="Puntos por encuesta">
                  <input
                    id={`points-${b.id}`}
                    name={`points:${b.id}`}
                    type="number"
                    min={0}
                    max={max}
                    step={1}
                    defaultValue={b.loyaltyPoints}
                    className="input w-32 tabular-nums"
                  />
                </td>
                <td data-label="Veces por día">
                  <input
                    id={`perday-${b.id}`}
                    name={`perday:${b.id}`}
                    type="number"
                    min={1}
                    max={maxPerDay}
                    step={1}
                    required
                    defaultValue={b.loyaltyEarnsPerDay}
                    aria-label={`Veces por día que un celular gana puntos en ${b.name}`}
                    className="input w-32 tabular-nums"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="flex justify-end">
        <SubmitButton>Guardar puntos</SubmitButton>
      </div>
    </form>
  );
}

type RewardValues = { id: string; name: string; description: string; pointsCost: number; active: boolean };

function RewardForm({ reward, onSaved }: { reward?: RewardValues; onSaved: () => void }) {
  const router = useRouter();
  const [state, action] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await saveRewardAction(reward?.id ?? null, prev, fd);
    if (r.ok) {
      router.refresh();
      onSaved();
    }
    return r;
  }, initialState);
  const fe = state.fieldErrors ?? {};
  const v = state.values;
  return (
    <form action={action} className="space-y-5">
      {state.error ? <Notice tone="red">{state.error}</Notice> : null}
      <Field label="Nombre" htmlFor="reward-name" error={fe.name}>
        <input
          id="reward-name"
          name="name"
          className="input"
          required
          maxLength={80}
          defaultValue={v?.name ?? reward?.name}
          placeholder="Postre de la casa"
        />
      </Field>
      <Field label="Puntos que cuesta" htmlFor="reward-cost" error={fe.pointsCost}>
        <input
          id="reward-cost"
          name="pointsCost"
          type="number"
          min={1}
          step={1}
          className="input w-40"
          required
          defaultValue={v?.pointsCost ?? reward?.pointsCost}
        />
      </Field>
      <Field
        label="Descripción (opcional)"
        htmlFor="reward-description"
        error={fe.description}
        hint="Condiciones, por ejemplo “No aplica con otras promociones”."
      >
        <input
          id="reward-description"
          name="description"
          className="input"
          maxLength={200}
          defaultValue={v?.description ?? reward?.description}
        />
      </Field>
      <div className="flex justify-end">
        <SubmitButton>{reward ? "Guardar cambios" : "Agregar premio"}</SubmitButton>
      </div>
    </form>
  );
}

export function AddReward() {
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  return (
    <>
      <Button
        onClick={() => {
          setFormKey((k) => k + 1);
          setOpen(true);
        }}
      >
        Agregar premio
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Agregar premio">
        <RewardForm key={formKey} onSaved={() => setOpen(false)} />
      </Modal>
    </>
  );
}

export function RewardRowActions({ reward }: { reward: RewardValues }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [formKey, setFormKey] = useState(0);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col items-end gap-1 sm:flex-row sm:justify-end">
      <Button
        variant="ghost"
        size="sm"
        onClick={() => {
          setFormKey((k) => k + 1);
          setOpen(true);
        }}
      >
        Editar
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={pending}
        onClick={() =>
          start(async () => {
            await setRewardActiveAction(reward.id, !reward.active);
            router.refresh();
          })
        }
      >
        {reward.active ? "Desactivar" : "Activar"}
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Editar premio">
        <RewardForm key={formKey} reward={reward} onSaved={() => setOpen(false)} />
      </Modal>
    </div>
  );
}
