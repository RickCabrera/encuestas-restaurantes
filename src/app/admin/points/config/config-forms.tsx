"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import {
  createSrAgentCodeAction,
  disconnectPosAction,
  disconnectSrAgentAction,
  saveLoyaltyProgramAction,
  savePosConnectionAction,
  saveRewardAction,
  saveSurveyPointsAction,
  setRewardActiveAction,
} from "@/app/actions/loyalty";
import { EARN_MODE_LABEL, type EarnMode, pointsForSpend } from "@/lib/loyalty-rate";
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

type BranchPoints = {
  id: string;
  name: string;
  loyaltyPoints: number;
  loyaltyEarnsPerDay: number;
  loyaltyEarnMode: EarnMode;
  loyaltySpendPesos: number;
  loyaltySpendPoints: number;
  posConnected: boolean;
  active: boolean;
};

export function SurveyPointsForm({ branches, max, maxPerDay }: { branches: BranchPoints[]; max: number; maxPerDay: number }) {
  const [state, action] = useActionState(saveSurveyPointsAction, initialState);
  return (
    <form action={action} className="space-y-4">
      {state.error ? <Notice tone="red">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="green">{state.message}</Notice> : null}
      <div className="space-y-3">
        {branches.map((b) => (
          <BranchPointsRow key={b.id} b={b} max={max} maxPerDay={maxPerDay} />
        ))}
      </div>
      <div className="flex justify-end">
        <SubmitButton>Guardar puntos</SubmitButton>
      </div>
    </form>
  );
}

function BranchPointsRow({ b, max, maxPerDay }: { b: BranchPoints; max: number; maxPerDay: number }) {
  const [mode, setMode] = useState<EarnMode>(b.loyaltyEarnMode);
  const [pesos, setPesos] = useState(String(b.loyaltySpendPesos));
  const [pts, setPts] = useState(String(b.loyaltySpendPoints));
  const example = pointsForSpend(35_000, { pesos: Number(pesos) || 0, points: Number(pts) || 0 });
  return (
    <div className="panel space-y-4 p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-display text-lg font-semibold">
          {b.name}
          {!b.active ? <span className="ml-2 text-[13px] font-normal text-ink-faint">(inactivo)</span> : null}
        </p>
      </div>
      <Field label="Cómo gana puntos el comensal" htmlFor={`mode-${b.id}`}>
        <select
          id={`mode-${b.id}`}
          name={`mode:${b.id}`}
          value={mode}
          onChange={(e) => setMode(e.target.value as EarnMode)}
          className="input w-full max-w-lg"
        >
          <option value="FIXED">{EARN_MODE_LABEL.FIXED}</option>
          <option value="WAITER">{EARN_MODE_LABEL.WAITER}</option>
          <option value="POS" disabled={!b.posConnected}>
            {EARN_MODE_LABEL.POS}
            {b.posConnected ? "" : " (conéctalo abajo)"}
          </option>
        </select>
      </Field>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-4">
        {mode === "FIXED" ? (
          <Field label="Puntos por encuesta" htmlFor={`points-${b.id}`}>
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
          </Field>
        ) : (
          <>
            <input type="hidden" name={`points:${b.id}`} value={b.loyaltyPoints} />
            <div>
              <p className="mb-1.5 text-[15px] font-medium text-ink">Puntos por consumo</p>
              <div className="flex flex-wrap items-center gap-2 text-[15px]">
                <span>Cada $</span>
                <input
                  aria-label={`Pesos de consumo en ${b.name}`}
                  name={`ratePesos:${b.id}`}
                  type="number"
                  min={1}
                  step={1}
                  required
                  value={pesos}
                  onChange={(e) => setPesos(e.target.value)}
                  className="input w-28 tabular-nums"
                />
                <span>=</span>
                <input
                  aria-label={`Puntos que dan en ${b.name}`}
                  name={`ratePoints:${b.id}`}
                  type="number"
                  min={1}
                  step={1}
                  required
                  value={pts}
                  onChange={(e) => setPts(e.target.value)}
                  className="input w-24 tabular-nums"
                />
                <span>puntos</span>
              </div>
              <p className="mt-1 text-[13px] text-ink-soft">
                Ejemplo: un consumo de $350 da {example.toLocaleString("es-MX")} puntos.
              </p>
            </div>
          </>
        )}
        {mode === "FIXED" ? (
          <>
            <input type="hidden" name={`ratePesos:${b.id}`} value={b.loyaltySpendPesos} />
            <input type="hidden" name={`ratePoints:${b.id}`} value={b.loyaltySpendPoints} />
          </>
        ) : null}
        <Field label="Veces por día" htmlFor={`perday-${b.id}`}>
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
            className="input w-28 tabular-nums"
          />
        </Field>
      </div>
      {mode === "WAITER" ? (
        <p className="text-[14px] text-ink-soft">
          En la tablet, antes de entregarla, el mesero escribe el total que pagó el comensal y toma foto del ticket. La tablet lee
          el ticket y confirma que el monto coincide; los que no coinciden quedan en Puntos → Tickets por revisar. Desde el QR de
          la mesa no se ganan puntos en este modo.
        </p>
      ) : mode === "POS" ? (
        <p className="text-[14px] text-ink-soft">
          El comensal deja su celular en la encuesta (tablet o QR de la mesa) y los puntos se suman cuando SoftRestaurant cobra la
          cuenta de esa mesa. Si la cuenta se dividió o se pagó en partes, se reparte entre quienes dejaron su celular.
        </p>
      ) : null}
    </div>
  );
}

export type AgentInfo = {
  version?: string;
  srVersion?: string | null;
  server?: string;
  database?: string;
  host?: string;
  checks?: number;
  open?: number;
};

/**
 * Conexión de una sucursal con SoftRestaurant: el conector directo (un script en la PC de la caja)
 * o, si ya la tiene, la de Yo Controlo.
 */
export function PosConnectionForm({
  branch,
}: {
  branch: {
    id: string;
    name: string;
    connected: boolean;
    url: string | null;
    checkedAt: string | null;
    lastError: string | null;
    agentConnected: boolean;
    /** "hace 2 minutos" (lo calcula el servidor). */
    agentSeenLabel: string | null;
    agentAlive: boolean;
    agentInfo: AgentInfo | null;
  };
}) {
  const router = useRouter();
  const [state, action] = useActionState(async (prev: ActionState, fd: FormData) => {
    const r = await savePosConnectionAction(branch.id, prev, fd);
    if (r.ok) router.refresh();
    return r;
  }, initialState);
  const [pending, start] = useTransition();
  const [code, setCode] = useState<{ code: string; expiresAt: string } | null>(null);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const oneLiner = code ? `$env:CUENTANOS_CODIGO='${code.code}'; irm ${origin}/sr | iex` : "";
  const alive = branch.agentAlive;

  return (
    <div className="panel space-y-4 p-4 sm:p-5">
      <p className="font-display text-lg font-semibold">{branch.name}</p>

      <div className="space-y-3 rounded-xl border border-line p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="font-medium">Directo a SoftRestaurant</p>
          {branch.agentConnected ? (
            alive ? (
              <span className="text-[14px] text-basil">Conectado · último envío {branch.agentSeenLabel}</span>
            ) : (
              <span className="text-[14px] text-chile">
                Instalado, pero sin envíos {branch.agentSeenLabel ?? ""}: revisa que la PC esté prendida y con internet
              </span>
            )
          ) : (
            <span className="text-[14px] text-ink-faint">Sin instalar</span>
          )}
        </div>
        {branch.agentConnected && branch.agentInfo ? (
          <p className="text-[14px] text-ink-soft">
            {branch.agentInfo.host ? `PC ${branch.agentInfo.host} · ` : ""}
            {branch.agentInfo.database ? `base ${branch.agentInfo.database}` : ""}
            {branch.agentInfo.srVersion ? ` · SoftRestaurant ${branch.agentInfo.srVersion}` : ""}
            {typeof branch.agentInfo.checks === "number"
              ? ` · ${branch.agentInfo.checks} cuentas recientes, ${branch.agentInfo.open ?? 0} mesas abiertas`
              : ""}
          </p>
        ) : null}
        {code ? (
          <div className="space-y-2 rounded-lg bg-line-soft p-3 text-[14px]">
            <p>
              En la PC donde está SoftRestaurant, abre <strong>PowerShell</strong> (menú Inicio → escribe PowerShell) y pega esto.
              Pide permiso de administrador y en un minuto dice <strong>LISTO</strong>:
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="min-w-0 flex-1 break-all rounded bg-surface px-2 py-1.5 font-mono text-[13px]">{oneLiner}</code>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  void navigator.clipboard
                    .writeText(oneLiner)
                    .then(() => setCopied(true))
                    .catch(() => setCopied(false));
                }}
              >
                {copied ? "Copiado" : "Copiar"}
              </Button>
            </div>
            <p className="text-ink-soft">
              O descarga{" "}
              <a className="link" href="/sr/Instalar-Cuentanos-SoftRestaurant.cmd">
                Instalar-Cuentanos-SoftRestaurant.cmd
              </a>
              , dale doble clic y escribe el código <strong className="font-mono text-ink">{code.code}</strong>. Vence en 30
              minutos.
            </p>
          </div>
        ) : null}
        {codeError ? <Notice tone="red">{codeError}</Notice> : null}
        <div className="flex flex-wrap gap-3">
          <Button
            size="sm"
            disabled={pending}
            onClick={() =>
              start(async () => {
                setCodeError(null);
                setCopied(false);
                const r = await createSrAgentCodeAction(branch.id);
                if ("error" in r && r.error) setCodeError(r.error);
                else if ("code" in r) setCode({ code: r.code!, expiresAt: r.expiresAt! });
              })
            }
          >
            {branch.agentConnected ? "Reinstalar (código nuevo)" : "Instalar en la PC de SoftRestaurant"}
          </Button>
          {branch.agentConnected ? (
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  await disconnectSrAgentAction(branch.id);
                  setCode(null);
                  router.refresh();
                })
              }
              className="text-[14px] text-ink-soft underline underline-offset-2"
            >
              Quitar conector
            </button>
          ) : null}
        </div>
      </div>

      <details className="rounded-xl border border-line p-4" open={branch.connected}>
        <summary className="cursor-pointer font-medium">
          O a través de Yo Controlo{" "}
          {branch.connected ? (
            branch.lastError ? (
              <span className="ml-2 text-[14px] font-normal text-chile">con error: {branch.lastError}</span>
            ) : (
              <span className="ml-2 text-[14px] font-normal text-basil">conectada ✓</span>
            )
          ) : (
            <span className="ml-2 text-[14px] font-normal text-ink-faint">sin conectar</span>
          )}
        </summary>
        <form action={action} className="mt-3 space-y-3">
          <p className="text-[14px] text-ink-soft">
            En Yo Controlo (panel.yocontrolo.com.mx): Administración → Sucursales → «Llave para Cuéntanos». Pega aquí la dirección
            y la llave que te muestra.
          </p>
          {state.error ? <Notice tone="red">{state.error}</Notice> : null}
          {state.ok && state.message ? <Notice tone="green">{state.message}</Notice> : null}
          <div className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
            <Field label="Dirección de Yo Controlo" htmlFor={`pos-url-${branch.id}`}>
              <input
                id={`pos-url-${branch.id}`}
                name="url"
                className="input"
                placeholder="https://panel.yocontrolo.com.mx/api"
                defaultValue={branch.url ?? ""}
                required
              />
            </Field>
            <Field
              label={branch.connected ? "Llave (deja vacío para no cambiarla)" : "Llave de Cuéntanos"}
              htmlFor={`pos-key-${branch.id}`}
            >
              <input
                id={`pos-key-${branch.id}`}
                name="key"
                className="input font-mono"
                autoComplete="off"
                placeholder={branch.connected ? "••••••••" : "ycq_…"}
                required={!branch.connected}
              />
            </Field>
            <SubmitButton pendingText="Probando…">{branch.connected ? "Guardar y probar" : "Conectar"}</SubmitButton>
          </div>
          {branch.connected ? (
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  await disconnectPosAction(branch.id);
                  router.refresh();
                })
              }
              className="text-[14px] text-ink-soft underline underline-offset-2"
            >
              Desconectar Yo Controlo
            </button>
          ) : null}
        </form>
      </details>
    </div>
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
