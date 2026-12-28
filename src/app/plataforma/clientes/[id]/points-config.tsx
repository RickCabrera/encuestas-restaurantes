"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";
import {
  createSrAgentCodeAction,
  disconnectPosAction,
  disconnectSrAgentAction,
  savePosConnectionAction,
  addClientRewardAction,
  resetClientPointsAction,
  savePointsRulesAction,
  setClientRewardActiveAction,
  setEarnModeAction,
} from "@/app/actions/platform-loyalty";
import { Button } from "@/components/ui/button";
import { Field, Notice } from "@/components/ui/primitives";
import { SubmitButton } from "@/components/ui/submit-button";
import { type ActionState, initialState } from "@/lib/action-state";
import { EARN_MODE_LABEL, type EarnMode } from "@/lib/loyalty-rate";

/** Cómo gana puntos una sucursal: solo lo cambia el equipo de Cuéntanos. */
export function EarnModeForm({
  branch,
}: {
  branch: { id: string; name: string; mode: EarnMode; posConnected: boolean; rateLabel: string; split: boolean };
}) {
  const [state, action] = useActionState(setEarnModeAction.bind(null, branch.id), initialState);
  return (
    <form action={action} className="space-y-2">
      {state.error ? <Notice tone="red">{state.error}</Notice> : null}
      {state.ok && state.message ? <Notice tone="green">{state.message}</Notice> : null}
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Cómo gana puntos el comensal" htmlFor={`mode-${branch.id}`}>
          <select id={`mode-${branch.id}`} name="mode" defaultValue={branch.mode} className="input w-full max-w-lg">
            <option value="FIXED">{EARN_MODE_LABEL.FIXED}</option>
            <option value="WAITER">{EARN_MODE_LABEL.WAITER}</option>
            <option value="POS" disabled={!branch.posConnected}>
              {EARN_MODE_LABEL.POS}
              {branch.posConnected ? "" : " (conéctalo abajo)"}
            </option>
          </select>
        </Field>
        <SubmitButton pendingText="Guardando…">Guardar</SubmitButton>
      </div>
      <p className="text-[13px] text-ink-soft">
        {branch.rateLabel}
        {branch.mode === "WAITER" ? (branch.split ? " · Permite dividir la cuenta" : " · Sin dividir la cuenta") : ""}. La tasa,
        las veces por día y si se divide la cuenta los elige el restaurante en su panel (Puntos → Premios y configuración).
      </p>
    </form>
  );
}

export type PointsRules = {
  posBasis: "SPEND" | "PERSONS";
  personPoints: number;
  personProduct: string | null;
  personShare: "HOST" | "EACH";
  nightFromHour: number | null;
  nightEarnPercent: number;
  earnsPerDay: number;
  nightRedeemPercent: number;
  rules: string | null;
};

/**
 * Reglas de puntos de la sucursal (solo el equipo de Cuéntanos): con SoftRestaurant, si los puntos
 * salen del consumo o de las personas de la mesa; el horario de noche; y reglas propias que salen en
 * "Reglas del juego".
 */
export function PointsRulesForm({ branch, slug, mode }: { branch: { id: string } & PointsRules; slug: string; mode: EarnMode }) {
  const [state, action] = useActionState(savePointsRulesAction.bind(null, branch.id), initialState);
  const [basis, setBasis] = useState(branch.posBasis);
  const id = (k: string) => `${k}-${branch.id}`;
  return (
    <form action={action} className="mt-4 space-y-4 border-t border-line-soft pt-4">
      {state.error ? <Notice tone="red">{state.error}</Notice> : null}
      {state.ok && state.message ? <Notice tone="green">{state.message}</Notice> : null}
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Con SoftRestaurant, los puntos salen de" htmlFor={id("basis")}>
          <select
            id={id("basis")}
            name="basis"
            value={basis}
            onChange={(e) => setBasis(e.target.value as "SPEND" | "PERSONS")}
            className="input w-full"
          >
            <option value="SPEND">El consumo de la cuenta (tasa del restaurante)</option>
            <option value="PERSONS">Las personas de la mesa</option>
          </select>
        </Field>
        <Field label="Puntos por persona" htmlFor={id("pp")}>
          <input
            id={id("pp")}
            name="personPoints"
            type="number"
            min={1}
            max={1000}
            defaultValue={branch.personPoints}
            className="input w-full"
          />
        </Field>
        <Field label="Producto que cuenta una persona" htmlFor={id("prod")}>
          <input
            id={id("prod")}
            name="personProduct"
            placeholder="p. ej. BUFFET (vacío: las personas que captura el mesero)"
            defaultValue={branch.personProduct ?? ""}
            className="input w-full"
          />
        </Field>
        <Field label="A quién van los puntos de la mesa" htmlFor={id("share")}>
          <select id={id("share")} name="personShare" defaultValue={branch.personShare} className="input w-full">
            <option value="HOST">Todos al primer celular que se registra</option>
            <option value="EACH">Cada celular gana lo de una persona</option>
          </select>
        </Field>
        <Field label="Horario de noche desde (hora, 0 a 23)" htmlFor={id("night")}>
          <input
            id={id("night")}
            name="nightFromHour"
            type="number"
            min={0}
            max={23}
            placeholder="Vacío: no hay"
            defaultValue={branch.nightFromHour ?? ""}
            className="input w-full"
          />
        </Field>
        <Field label="De noche, al canjear, cada punto vale (%)" htmlFor={id("nr")}>
          <input
            id={id("nr")}
            name="nightRedeemPercent"
            type="number"
            min={1}
            max={100}
            defaultValue={branch.nightRedeemPercent}
            className="input w-full"
          />
        </Field>
        <Field label="De noche, al ganar, cada persona da (% de sus puntos)" htmlFor={id("ne")}>
          <input
            id={id("ne")}
            name="nightEarnPercent"
            type="number"
            min={1}
            max={100}
            defaultValue={branch.nightEarnPercent}
            className="input w-full"
          />
        </Field>
        <Field label="Veces por día que un celular puede ganar puntos aquí" htmlFor={id("epd")}>
          <input
            id={id("epd")}
            name="earnsPerDay"
            type="number"
            min={1}
            defaultValue={branch.earnsPerDay}
            className="input w-full"
          />
        </Field>
      </div>
      <Field label="Reglas propias para «Reglas del juego» (una por renglón)" htmlFor={id("rules")}>
        <textarea
          id={id("rules")}
          name="rules"
          rows={3}
          maxLength={2000}
          placeholder="p. ej. No aplica con otras promociones."
          defaultValue={branch.rules ?? ""}
          className="input w-full"
        />
      </Field>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-[13px] text-ink-soft">
          {mode === "POS" && basis === "PERSONS"
            ? "Un producto en $0 (cumpleañero, cortesía) no cuenta como persona. Para contar productos hace falta el conector directo 1.1 o más nuevo."
            : "Las reglas propias y el horario de noche de los canjes aplican en cualquier modo."}{" "}
          <a href={`/r/${slug}/reglas`} target="_blank" rel="noreferrer" className="link">
            Ver «Reglas del juego»
          </a>
        </p>
        <SubmitButton pendingText="Guardando…">Guardar reglas</SubmitButton>
      </div>
    </form>
  );
}

/** Premios del catálogo del cliente: el equipo de Cuéntanos puede agregarlos y apagarlos. */
export function ClientRewards({
  organizationId,
  rewards,
}: {
  organizationId: string;
  rewards: { id: string; name: string; pointsCost: number; active: boolean }[];
}) {
  const [state, action] = useActionState(addClientRewardAction.bind(null, organizationId), initialState);
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <div className="panel space-y-4 p-4 sm:p-5">
      {rewards.length ? (
        <ul className="divide-y divide-line-soft">
          {rewards.map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 py-2">
              <span className={r.active ? "" : "text-ink-faint line-through"}>
                {r.name} · {r.pointsCost.toLocaleString("es-MX")} pts
              </span>
              <Button
                variant="ghost"
                size="sm"
                disabled={pending}
                onClick={() =>
                  start(async () => {
                    await setClientRewardActiveAction(organizationId, r.id, !r.active);
                    router.refresh();
                  })
                }
              >
                {r.active ? "Desactivar" : "Activar"}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-[15px] text-ink-soft">Este cliente todavía no tiene premios.</p>
      )}
      <form action={action} className="flex flex-wrap items-end gap-3 border-t border-line-soft pt-4">
        {state.error ? <Notice tone="red">{state.error}</Notice> : null}
        {state.ok && state.message ? <Notice tone="green">{state.message}</Notice> : null}
        <Field label="Premio" htmlFor="client-reward-name">
          <input
            id="client-reward-name"
            name="name"
            required
            maxLength={80}
            placeholder="p. ej. Buffet gratis"
            className="input w-64"
          />
        </Field>
        <Field label="Puntos que cuesta" htmlFor="client-reward-cost">
          <input id="client-reward-cost" name="pointsCost" type="number" min={1} required className="input w-32" />
        </Field>
        <SubmitButton pendingText="Agregando…">Agregar premio</SubmitButton>
      </form>
    </div>
  );
}

/** Borrón y cuenta nueva de los puntos del cliente (para cuentas de prueba). */
export function ResetClientPoints({ organizationId, name }: { organizationId: string; name: string }) {
  const [state, action] = useActionState(resetClientPointsAction.bind(null, organizationId), initialState);
  return (
    <form action={action} className="panel space-y-3 p-4 sm:p-5">
      {state.error ? <Notice tone="red">{state.error}</Notice> : null}
      {state.ok && state.message ? <Notice tone="green">{state.message}</Notice> : null}
      <p className="text-[15px] text-ink-soft">
        Borra los saldos y todo el historial de puntos de todas las sucursales: movimientos, canjes, tickets y cuentas recibidas
        de SoftRestaurant. La configuración, los premios, el conector y las encuestas se quedan. No se puede deshacer.
      </p>
      <Field label={`Escribe «${name}» para confirmar`} htmlFor="reset-points-name">
        <input id="reset-points-name" name="confirmName" required autoComplete="off" className="input w-72" />
      </Field>
      <SubmitButton pendingText="Borrando…">Borrar puntos del cliente</SubmitButton>
    </form>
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
