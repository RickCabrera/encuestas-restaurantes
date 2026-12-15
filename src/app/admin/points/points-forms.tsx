"use client";

import { useActionState, useEffect, useState } from "react";
import {
  adjustPointsAction,
  type LoyaltyActionState,
  type RedeemCodeState,
  redeemRewardAction,
  requestRedeemCodeAction,
} from "@/app/actions/loyalty";
import { Button } from "@/components/ui/button";
import { Field, Notice } from "@/components/ui/primitives";
import { SubmitButton } from "@/components/ui/submit-button";

type Branch = { id: string; name: string };

function BranchSelect({
  id,
  restaurants,
  defaultRestaurant,
  error,
}: {
  id: string;
  restaurants: Branch[];
  defaultRestaurant: string | null;
  error?: string[];
}) {
  return (
    <Field label="Sucursal" htmlFor={id} error={error}>
      <select id={id} name="restaurantId" className="input" defaultValue={defaultRestaurant ?? restaurants[0]?.id} required>
        {restaurants.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </select>
    </Field>
  );
}

type RedeemProps = {
  phone: string;
  balance: number;
  rewards: { id: string; name: string; pointsCost: number }[];
  restaurants: Branch[];
  defaultRestaurant: string | null;
};

/**
 * Canje de premio. Con verificación por WhatsApp (`verify`) va en dos pasos: se manda un código al
 * WhatsApp del cliente y solo se canjea con ese código. Sin verificación, un paso con confirmación.
 */
export function RedeemForm({ verify, ...props }: RedeemProps & { verify: boolean }) {
  const [round, setRound] = useState(0);
  const [done, setDone] = useState<string | null>(null);
  if (!verify) return <DirectRedeemForm {...props} />;
  return (
    <div className="space-y-5">
      {done ? <Notice tone="green">{done}</Notice> : null}
      <VerifiedRedeemForm
        key={round}
        {...props}
        onRedeemed={(msg) => {
          setDone(msg);
          setRound((r) => r + 1);
        }}
        onStart={() => setDone(null)}
        onReset={() => setRound((r) => r + 1)}
      />
    </div>
  );
}

function RewardSelect({
  rewards,
  balance,
  value,
  onChange,
  error,
}: {
  rewards: RedeemProps["rewards"];
  balance: number;
  value: string;
  onChange: (v: string) => void;
  error?: string[];
}) {
  const affordable = rewards.filter((r) => r.pointsCost <= balance);
  return (
    <Field label="Premio" htmlFor="redeem-reward" error={error}>
      <select
        id="redeem-reward"
        name="rewardId"
        className="input"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
      >
        {affordable.length === 0 ? <option value="">Ningún premio le alcanza todavía</option> : null}
        {rewards.map((r) => (
          <option key={r.id} value={r.id} disabled={r.pointsCost > balance}>
            {r.name} · {r.pointsCost.toLocaleString("es-MX")} pts
            {r.pointsCost > balance ? " (no le alcanza)" : ""}
          </option>
        ))}
      </select>
    </Field>
  );
}

function VerifiedRedeemForm({
  phone,
  balance,
  rewards,
  restaurants,
  defaultRestaurant,
  onRedeemed,
  onStart,
  onReset,
}: RedeemProps & { onRedeemed: (message: string) => void; onStart: () => void; onReset: () => void }) {
  const [codeState, requestAction] = useActionState(requestRedeemCodeAction, {} as RedeemCodeState);
  const [redeemState, redeemAction] = useActionState(redeemRewardAction, {} as LoyaltyActionState);
  const affordable = rewards.filter((r) => r.pointsCost <= balance);
  const [rewardId, setRewardId] = useState(affordable[0]?.id ?? "");
  const [branchId, setBranchId] = useState(defaultRestaurant ?? restaurants[0]?.id ?? "");
  const chosen = rewards.find((r) => r.id === rewardId);

  useEffect(() => {
    if (redeemState.ok && redeemState.message) onRedeemed(redeemState.message);
  }, [redeemState, onRedeemed]);
  useEffect(() => {
    if (codeState.redeemed) onRedeemed(codeState.redeemed.message);
  }, [codeState, onRedeemed]);

  const sent = codeState.sent;
  if (!sent) {
    return (
      <form action={requestAction} className="space-y-5" onSubmit={onStart}>
        {codeState.error ? <Notice tone="red">{codeState.error}</Notice> : null}
        <input type="hidden" name="phone" value={phone} />
        <RewardSelect rewards={rewards} balance={balance} value={rewardId} onChange={setRewardId} />
        <Field label="Sucursal" htmlFor="redeem-branch">
          <select
            id="redeem-branch"
            name="restaurantId"
            className="input"
            value={branchId}
            onChange={(e) => setBranchId(e.target.value)}
            required
          >
            {restaurants.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </select>
        </Field>
        <p className="text-[13px] text-ink-soft">
          Le llega un código por WhatsApp al cliente. Pídeselo: solo con ese código se descuentan los puntos.
        </p>
        <div className="flex justify-end">
          <SubmitButton pendingText="Mandando código…" disabled={!chosen || chosen.pointsCost > balance}>
            Enviar código por WhatsApp
          </SubmitButton>
        </div>
      </form>
    );
  }

  const reward = rewards.find((r) => r.id === sent.rewardId);
  const branch = restaurants.find((r) => r.id === sent.restaurantId);
  return (
    <div className="space-y-4">
      <Notice tone="amber">Le mandamos un código al WhatsApp {sent.maskedPhone}. Pídele al cliente que te lo diga.</Notice>
      <p className="text-sm">
        <span className="font-medium">{reward?.name}</span> · {reward?.pointsCost.toLocaleString("es-MX")} pts · {branch?.name}
      </p>
      <form action={redeemAction} className="space-y-4">
        {redeemState.error ? <Notice tone="red">{redeemState.error}</Notice> : null}
        <input type="hidden" name="phone" value={phone} />
        <input type="hidden" name="rewardId" value={sent.rewardId} />
        <input type="hidden" name="restaurantId" value={sent.restaurantId} />
        <input type="hidden" name="otpId" value={sent.otpId} />
        <Field label="Código del cliente" htmlFor="redeem-code">
          <input
            id="redeem-code"
            name="code"
            inputMode="numeric"
            autoComplete="off"
            pattern="[0-9]{6}"
            maxLength={6}
            placeholder="000000"
            className="input w-40 text-center text-lg tracking-[0.3em] tabular-nums"
            required
          />
        </Field>
        <div className="flex justify-end">
          <SubmitButton pendingText="Canjeando…">Canjear</SubmitButton>
        </div>
      </form>
      <form action={requestAction} className="flex flex-wrap justify-end gap-2 border-t border-line-soft pt-3">
        <input type="hidden" name="phone" value={phone} />
        <input type="hidden" name="rewardId" value={sent.rewardId} />
        <input type="hidden" name="restaurantId" value={sent.restaurantId} />
        <Button variant="ghost" size="sm" onClick={onReset}>
          Cambiar premio
        </Button>
        <SubmitButton variant="ghost" size="sm" pendingText="Mandando…">
          Reenviar código
        </SubmitButton>
      </form>
    </div>
  );
}

function DirectRedeemForm({ phone, balance, rewards, restaurants, defaultRestaurant }: RedeemProps) {
  const [state, action] = useActionState(redeemRewardAction, {} as LoyaltyActionState);
  const affordable = rewards.filter((r) => r.pointsCost <= balance);
  const [rewardId, setRewardId] = useState(affordable[0]?.id ?? "");
  const chosen = rewards.find((r) => r.id === rewardId);
  const fe = state.fieldErrors ?? {};

  return (
    <form
      action={action}
      className="space-y-5"
      onSubmit={(e) => {
        if (chosen && !confirm(`¿Canjear “${chosen.name}” por ${chosen.pointsCost.toLocaleString("es-MX")} puntos?`))
          e.preventDefault();
      }}
    >
      {state.error ? <Notice tone="red">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="green">{state.message}</Notice> : null}
      <input type="hidden" name="phone" value={phone} />
      <Field label="Premio" htmlFor="redeem-reward" error={fe.rewardId}>
        <select
          id="redeem-reward"
          name="rewardId"
          className="input"
          value={rewardId}
          onChange={(e) => setRewardId(e.target.value)}
          required
        >
          {affordable.length === 0 ? <option value="">Ningún premio le alcanza todavía</option> : null}
          {rewards.map((r) => (
            <option key={r.id} value={r.id} disabled={r.pointsCost > balance}>
              {r.name} · {r.pointsCost.toLocaleString("es-MX")} pts
              {r.pointsCost > balance ? " (no le alcanza)" : ""}
            </option>
          ))}
        </select>
      </Field>
      <BranchSelect id="redeem-branch" restaurants={restaurants} defaultRestaurant={defaultRestaurant} error={fe.restaurantId} />
      <div className="flex justify-end">
        <SubmitButton pendingText="Canjeando…" disabled={!chosen || chosen.pointsCost > balance}>
          Canjear
        </SubmitButton>
      </div>
    </form>
  );
}

export function AdjustForm({
  phone,
  restaurants,
  defaultRestaurant,
}: {
  phone: string;
  restaurants: Branch[];
  defaultRestaurant: string | null;
}) {
  const [state, action] = useActionState(adjustPointsAction, {} as LoyaltyActionState);
  const fe = state.fieldErrors ?? {};
  return (
    <form action={action} className="space-y-5">
      {state.error ? <Notice tone="red">{state.error}</Notice> : null}
      {state.ok ? <Notice tone="green">{state.message}</Notice> : null}
      <input type="hidden" name="phone" value={phone} />
      <Field label="Puntos" htmlFor="adjust-points" error={fe.points} hint="Negativo para restar, por ejemplo -50.">
        <input id="adjust-points" name="points" type="number" step={1} className="input w-40" required />
      </Field>
      <Field label="Motivo" htmlFor="adjust-note" error={fe.note}>
        <input id="adjust-note" name="note" className="input" required minLength={3} maxLength={200} />
      </Field>
      <BranchSelect id="adjust-branch" restaurants={restaurants} defaultRestaurant={defaultRestaurant} error={fe.restaurantId} />
      <div className="flex justify-end">
        <SubmitButton variant="secondary" pendingText="Guardando…">
          Aplicar ajuste
        </SubmitButton>
      </div>
    </form>
  );
}
