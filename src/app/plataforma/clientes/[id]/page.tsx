import { ExternalLink } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  createClientAdminInviteAction,
  deleteClientAction,
  restoreInstallationAction,
  revokeInstallationAction,
  setClientActiveAction,
  updateClientAction,
} from "@/app/actions/platform";
import { ModalForm, SpecForm } from "@/components/panel/spec-form";
import { ButtonLink } from "@/components/ui/button";
import { ConfirmSubmit } from "@/components/ui/confirm-submit";
import { Badge, PageHeader, Section, Stat } from "@/components/ui/primitives";
import { BILLING_STATUS_LABEL, formatPeriod } from "@/lib/billing";
import { formatDateTime } from "@/lib/dates";
import { isUuid } from "@/lib/ids";
import { isProtectedOrgName } from "@/lib/orgs";
import {
  clientBillingStatus,
  getClientOrg,
  listClientPointsBranches,
  listClientPosActivity,
  listClientRestaurants,
  listClients,
  listClientUsers,
  listInstallations,
} from "@/lib/queries/platform";
import { LinkModal } from "../../link-modal";
import { PcModePicker } from "./pc-mode";
import {
  type AgentInfo,
  ClientRewards,
  ResetClientPoints,
  EarnModeForm,
  PointsRulesForm,
  PosConnectionForm,
} from "./points-config";
import { listRewards } from "@/lib/loyalty";
import { EARN_MODE_LABEL, rateLabel } from "@/lib/loyalty-rate";

function minutesAgo(d: Date, now: number) {
  const m = Math.max(0, Math.round((now - d.getTime()) / 60_000));
  return m < 1
    ? "hace menos de un minuto"
    : m === 1
      ? "hace 1 minuto"
      : m < 120
        ? `hace ${m} minutos`
        : `hace ${Math.round(m / 60)} horas`;
}

export const metadata = { title: "Cliente" };

export default async function ClientPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const org = await getClientOrg(id);
  if (!org) notFound();
  const [[summary], restaurants, people, billing, pcs, pointsBranches] = await Promise.all([
    listClients({ id }),
    listClientRestaurants(id),
    listClientUsers(id),
    clientBillingStatus(org),
    listInstallations(id),
    listClientPointsBranches(id),
  ]);
  const clientRewards = await listRewards(id);
  const posActivity = await listClientPosActivity(id);
  // eslint-disable-next-line react-hooks/purity -- página del servidor: la hora de esta petición.
  const now = Date.now();
  const isDemo = isProtectedOrgName(org.name);
  const billingTone = billing.status === "PAID" ? "green" : billing.status === "OVERDUE" ? "red" : "amber";

  return (
    <>
      <PageHeader
        back={
          <Link href="/plataforma/clientes" className="link">
            ‹ Clientes
          </Link>
        }
        title={org.name}
        description={
          <span className="flex flex-wrap items-center gap-2">
            {org.active ? <Badge tone="green">Activo</Badge> : <Badge tone="red">Desactivado</Badge>}
            <span>Cliente desde {formatDateTime(org.createdAt)}</span>
          </span>
        }
        actions={
          <form action={setClientActiveAction.bind(null, org.id, !org.active)}>
            <ConfirmSubmit
              variant={org.active ? "danger" : "primary"}
              message={
                org.active
                  ? `¿Desactivar a ${org.name}? Su gente ya no podrá entrar al panel y sus encuestas (QR y tablets) dejarán de recibir respuestas. Sus datos se conservan.`
                  : `¿Reactivar a ${org.name}?`
              }
            >
              {org.active ? "Desactivar cliente" : "Reactivar cliente"}
            </ConfirmSubmit>
          </form>
        }
      />

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat value={summary.restaurants} label="Restaurantes" />
        <Stat value={summary.tablets} label="Tablets vinculadas" />
        <Stat value={summary.users} label="Usuarios activos" />
        <Stat value={summary.responses30} label="Respuestas en 30 días" />
      </div>

      <Section
        title="Pagos"
        description={
          <span className="flex flex-wrap items-center gap-2">
            Mensualidad de {formatPeriod(billing.period)}:{" "}
            <Badge tone={billingTone}>{BILLING_STATUS_LABEL[billing.status]}</Badge>
            <span>· corte el día {org.billingDay}</span>
          </span>
        }
        actions={
          <ButtonLink href={`/plataforma/pagos/${org.id}`} variant="secondary">
            Ver pagos y día de corte
          </ButtonLink>
        }
      />

      <Section
        title="Cuéntanos en su PC"
        description="Cómo funciona el .exe de este cliente. El cambio se aplica en su PC en unos minutos (o la siguiente vez que entre). Para pasar de «Solo en su PC» a «Nube» sin perder datos, primero ponlo en «PC sincronizada» y deja que suba todo."
      >
        <PcModePicker orgId={org.id} mode={org.pcMode} />
      </Section>

      {pointsBranches.length ? (
        <Section
          title="Puntos por sucursal"
          description="Cómo gana puntos el comensal en cada sucursal. Lo elige el equipo de Cuéntanos: fijos por encuesta, por consumo que captura el mesero (con foto del ticket) o por consumo desde SoftRestaurant (conector directo o Yo Controlo)."
        >
          <div className="space-y-4">
            {pointsBranches.map((b) => {
              const posConnected = b.ycConnected || b.agentConnected;
              return (
                <div key={b.id} className="space-y-3">
                  <div className="panel p-4 sm:p-5">
                    <p className="mb-3 font-display text-lg font-semibold">
                      {b.name} {b.active ? null : <Badge>Inactivo</Badge>}
                    </p>
                    <EarnModeForm
                      branch={{
                        id: b.id,
                        name: b.name,
                        mode: b.mode,
                        posConnected,
                        split: b.split,
                        rateLabel:
                          b.mode === "FIXED"
                            ? `${EARN_MODE_LABEL.FIXED}: ${b.points} por encuesta`
                            : b.mode === "POS" && b.posBasis === "PERSONS"
                              ? `Por persona: ${b.personPoints} ${b.personPoints === 1 ? "punto" : "puntos"}${b.personProduct ? ` por cada ${b.personProduct}` : ""}`
                              : rateLabel({ pesos: b.ratePesos, points: b.ratePoints }),
                      }}
                    />
                    <PointsRulesForm
                      branch={{
                        id: b.id,
                        posBasis: b.posBasis,
                        personPoints: b.personPoints,
                        personProduct: b.personProduct,
                        personShare: b.personShare,
                        nightFromHour: b.nightFromHour,
                        nightEarnPercent: b.nightEarnPercent,
                        earnsPerDay: b.earnsPerDay,
                        nightRedeemPercent: b.nightRedeemPercent,
                        rules: b.rules,
                      }}
                      slug={b.slug}
                      mode={b.mode}
                    />
                  </div>
                  <PosConnectionForm
                    branch={{
                      id: b.id,
                      name: `${b.name} · conexión con SoftRestaurant`,
                      connected: b.ycConnected,
                      agentConnected: b.agentConnected,
                      agentSeenLabel: b.agentSeenAt ? minutesAgo(b.agentSeenAt, now) : null,
                      agentAlive: !!b.agentSeenAt && now - b.agentSeenAt.getTime() < 15 * 60_000,
                      agentInfo: (b.agentInfo ?? null) as AgentInfo | null,
                      url: b.posApiUrl,
                      checkedAt: b.posCheckedAt ? b.posCheckedAt.toISOString() : null,
                      lastError: b.posLastError,
                    }}
                  />
                </div>
              );
            })}
          </div>
        </Section>
      ) : null}

      <Section
        title="Premios"
        description="El catálogo de premios del cliente (lo mismo que ve su administrador en Puntos → Premios)."
      >
        <ClientRewards
          organizationId={id}
          rewards={clientRewards.map((r) => ({ id: r.id, name: r.name, pointsCost: r.pointsCost, active: r.active }))}
        />
      </Section>

      {posActivity.claims.length || posActivity.checks.length ? (
        <Section
          title="Actividad de SoftRestaurant"
          description="Las últimas encuestas que esperan a que se cobre su mesa y las últimas cuentas que mandó el conector."
        >
          <div className="panel space-y-4 overflow-x-auto p-4 text-[14px] sm:p-5">
            <div>
              <h3 className="mb-2 font-semibold">Encuestas con puntos por SoftRestaurant</h3>
              <ul className="divide-y divide-line-soft">
                {posActivity.claims.map((c) => (
                  <li key={c.id} className="py-2" data-claim-status={c.status}>
                    Mesa {c.tableRef} · {c.branch} · cel. {c.phone} · {formatDateTime(c.submittedAt)} ·{" "}
                    <strong>{c.status}</strong>
                    {c.points ? ` · ${c.points} pts` : ""} · {c.attempts} revisiones
                    {c.status === "PENDING" ? ` · próxima ${formatDateTime(c.nextCheckAt)}` : ""}
                    {c.detail ? ` · ${c.detail}` : ""}
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="mb-2 font-semibold">Cuentas recibidas</h3>
              <ul className="divide-y divide-line-soft">
                {posActivity.checks.map((c) => (
                  <li key={c.restaurantId + c.checkKey} className="py-2" data-check-folio={c.folio}>
                    Folio {c.folio} · mesa {c.mesa ?? "—"} · {c.guests ?? "?"} personas · abierta {formatDateTime(c.openedAt)} ·{" "}
                    {c.closedAt ? `cobrada ${formatDateTime(c.closedAt)}` : "abierta"}
                    {c.cancelled ? " · CANCELADA" : ""} · ${(c.totalCents / 100).toFixed(2)}
                    {c.hasLines ? ` · ${c.lines.join(", ")}` : " · sin productos"}
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </Section>
      ) : null}

      <Section
        title="Borrón y cuenta nueva de puntos"
        description="Para cuentas de prueba: deja todos los saldos en cero y borra el historial de puntos."
      >
        <ResetClientPoints organizationId={org.id} name={org.name} />
      </Section>

      <Section title="Datos del cliente" description="Para saber a quién llamar. Solo los ve el equipo de Cuéntanos.">
        <div className="panel p-5">
          <SpecForm
            action={updateClientAction.bind(null, org.id)}
            submitLabel="Guardar datos"
            fields={[
              { name: "name", label: "Nombre del negocio", defaultValue: org.name, wide: true },
              { name: "contactName", label: "Contacto", defaultValue: org.contactName ?? "" },
              { name: "contactPhone", label: "Teléfono", type: "tel", defaultValue: org.contactPhone ?? "" },
              { name: "contactEmail", label: "Correo", type: "email", defaultValue: org.contactEmail ?? "", wide: true },
              { name: "notes", label: "Notas", type: "textarea", defaultValue: org.notes ?? "" },
            ]}
          />
        </div>
      </Section>

      <Section title="Restaurantes" description="Las sucursales que el cliente dio de alta en su panel.">
        {restaurants.length === 0 ? (
          <div className="panel px-5 py-6 text-sm text-ink-soft">
            {pcs.some((p) => !p.revokedAt)
              ? "En la web no tiene restaurantes: usa Cuéntanos instalado en su PC. Lo que hay ahí se ve abajo, en «Instalaciones en PC»."
              : "Todavía no da de alta restaurantes."}
          </div>
        ) : (
          <ul className="panel divide-y divide-line-soft">
            {restaurants.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-5 py-4">
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">
                    {r.name} {r.active ? null : <Badge>Inactivo</Badge>}
                  </p>
                  <p className="mt-0.5 text-sm text-ink-soft">
                    {[r.address, r.active_survey ? `Encuesta: ${r.active_survey}` : "Sin encuesta publicada"]
                      .filter(Boolean)
                      .join(" · ")}
                  </p>
                </div>
                <Badge tone={r.tablets > 0 ? "green" : "neutral"}>
                  {r.tablets} {r.tablets === 1 ? "tablet" : "tablets"}
                </Badge>
                <Badge>{r.responses30} resp. 30 días</Badge>
                <a href={`/r/${r.slug}`} target="_blank" rel="noreferrer" className="link inline-flex items-center gap-1 text-sm">
                  Encuesta QR <ExternalLink size={14} aria-hidden />
                </a>
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Usuarios"
        description="Quién entra al panel de este negocio."
        actions={
          <LinkModal
            action={createClientAdminInviteAction.bind(null, org.id)}
            title="Enlace para otro administrador"
            triggerLabel="Enlace para administrador"
            triggerVariant="secondary"
            description={`La persona que lo abra crea su cuenta como administrador de ${org.name}. Sirve una vez y vence en 7 días.`}
          />
        }
      >
        {people.length === 0 ? (
          <div className="panel px-5 py-6 text-sm text-ink-soft">Nadie se ha registrado todavía.</div>
        ) : (
          <ul className="panel divide-y divide-line-soft">
            {people.map((u) => (
              <li key={u.id} className={`flex flex-wrap items-center gap-3 px-5 py-3.5 ${u.active ? "" : "opacity-60"}`}>
                <div className="min-w-0 flex-1">
                  <p className="font-medium">
                    {u.name} <span className="text-sm font-normal text-ink-soft">· {u.email}</span>
                  </p>
                  <p className="text-[13px] text-ink-faint">
                    Último acceso: {u.lastLoginAt ? formatDateTime(u.lastLoginAt) : "nunca"}
                  </p>
                </div>
                {u.platformAdmin ? <Badge tone="amber">Administración</Badge> : null}
                <Badge>{u.role === "ADMIN" ? "Administrador" : "Gerente"}</Badge>
                {u.active ? null : <Badge tone="red">Desactivado</Badge>}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section
        title="Instalaciones en PC"
        description="Las PCs donde el cliente instaló Cuéntanos (el .exe). Cada una se activó al entrar con una cuenta de este negocio y renueva su licencia mientras se usa. Si desactivas al cliente o das de baja una PC, se bloquea en unos minutos (o, si la PC no tiene internet, en máximo 7 días)."
      >
        {pcs.length === 0 ? (
          <div className="panel px-5 py-6 text-sm text-ink-soft">No tiene ninguna PC activada.</div>
        ) : (
          <ul className="panel divide-y divide-line-soft">
            {pcs.map((pc) => (
              <li key={pc.id} className={`flex flex-wrap items-center gap-3 px-5 py-4 ${pc.revokedAt ? "opacity-60" : ""}`}>
                <div className="min-w-0 flex-1">
                  <p className="flex flex-wrap items-center gap-2 font-semibold">
                    {pc.name}
                    {pc.appVersion ? <Badge>v{pc.appVersion}</Badge> : null}
                    {pc.revokedAt ? <Badge tone="red">Dada de baja</Badge> : <Badge tone="green">Activa</Badge>}
                  </p>
                  <p className="mt-0.5 text-sm text-ink-soft">
                    Activada por {pc.activatedByEmail} el {formatDateTime(pc.createdAt)} · última revisión{" "}
                    {formatDateTime(pc.lastSeenAt)}
                    {pc.revokedAt ? ` · dada de baja por ${pc.revokedByName} el ${formatDateTime(pc.revokedAt)}` : ""}
                    {pc.lastSyncAt ? ` · última sincronización ${formatDateTime(pc.lastSyncAt)}` : ""}
                  </p>
                  {pc.stats ? (
                    <p className="mt-1.5 text-sm">
                      <strong>En esta PC:</strong> {pc.stats.orgNames.join(", ") || "sin cadena"} · {pc.stats.restaurants}{" "}
                      {pc.stats.restaurants === 1 ? "restaurante" : "restaurantes"} · {pc.stats.tablets} tablets ·{" "}
                      {pc.stats.users} usuarios · {pc.stats.responses30} respuestas en 30 días
                      {pc.stats.lastResponseAt ? ` · última ${formatDateTime(new Date(pc.stats.lastResponseAt))}` : ""}
                    </p>
                  ) : null}
                </div>
                {pc.revokedAt ? (
                  <form action={restoreInstallationAction.bind(null, pc.id)}>
                    <ConfirmSubmit
                      variant="secondary"
                      size="sm"
                      message={`¿Reactivar "${pc.name}"? Vuelve a funcionar en su siguiente revisión (unos minutos).`}
                    >
                      Reactivar
                    </ConfirmSubmit>
                  </form>
                ) : (
                  <form action={revokeInstallationAction.bind(null, pc.id)}>
                    <ConfirmSubmit
                      variant="danger"
                      size="sm"
                      message={`¿Dar de baja "${pc.name}"? Esa PC dejará de funcionar para este cliente en unos minutos, hasta que la reactives.`}
                    >
                      Dar de baja
                    </ConfirmSubmit>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </Section>

      {isDemo ? null : (
        <Section
          title="Zona de peligro"
          description="Borrar el cliente elimina sus restaurantes, encuestas, tablets, respuestas, usuarios y pagos. No se puede deshacer."
        >
          <ModalForm
            action={deleteClientAction.bind(null, org.id)}
            title="Borrar cliente"
            triggerLabel="Borrar cliente"
            triggerVariant="danger"
            submitVariant="danger"
            submitLabel="Borrar para siempre"
            description={
              <>
                Escribe <strong className="text-ink">{org.name}</strong> para confirmar. Si solo quieres pausarlo, mejor
                desactívalo.
              </>
            }
            fields={[{ name: "confirm", label: "Nombre del cliente", wide: true }]}
          />
        </Section>
      )}
    </>
  );
}
