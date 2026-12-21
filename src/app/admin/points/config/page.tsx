import { and, asc, eq, sql } from "drizzle-orm";
import Link from "next/link";
import { db } from "@/db";
import { restaurants } from "@/db/schema";
import { Badge, EmptyState, Notice, PageHeader, Section } from "@/components/ui/primitives";
import { requireAdmin } from "@/lib/auth";
import { restaurantScope } from "@/lib/authz";
import { EXPIRY_OPTIONS, getLoyaltySettings, listRewards, MAX_EARNS_PER_DAY, MAX_POINTS_PER_SURVEY } from "@/lib/loyalty";
import { loyaltyVerificationEnabled } from "@/lib/whatsapp";
import {
  AddReward,
  type AgentInfo,
  LoyaltyProgramForm,
  PosConnectionForm,
  RewardRowActions,
  SurveyPointsForm,
} from "./config-forms";

export const metadata = { title: "Premios y configuración de puntos" };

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

export default async function PointsConfigPage() {
  const admin = await requireAdmin();
  const branches = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      loyaltyPoints: restaurants.loyaltyPoints,
      loyaltyEarnsPerDay: restaurants.loyaltyEarnsPerDay,
      loyaltyEarnMode: restaurants.loyaltyEarnMode,
      loyaltySpendPesos: restaurants.loyaltySpendPesos,
      loyaltySpendPoints: restaurants.loyaltySpendPoints,
      posConnected: sql<boolean>`(${restaurants.posApiKey} is not null or ${restaurants.posAgentTokenHash} is not null)`,
      ycConnected: sql<boolean>`${restaurants.posApiKey} is not null`,
      agentConnected: sql<boolean>`${restaurants.posAgentTokenHash} is not null`,
      agentSeenAt: restaurants.posAgentSeenAt,
      agentInfo: restaurants.posAgentInfo,
      posApiUrl: restaurants.posApiUrl,
      posCheckedAt: restaurants.posCheckedAt,
      posLastError: restaurants.posLastError,
      active: restaurants.active,
    })
    .from(restaurants)
    .where(and(eq(restaurants.organizationId, admin.organizationId), restaurantScope(admin, restaurants.id)))
    .orderBy(asc(restaurants.name));
  const rewards = await listRewards(admin.organizationId);
  const program = await getLoyaltySettings(admin.organizationId);
  // eslint-disable-next-line react-hooks/purity -- página del servidor: la hora de esta petición.
  const now = Date.now();

  return (
    <>
      <PageHeader
        title="Premios y configuración"
        back={
          <Link href="/admin/points" className="link">
            Puntos
          </Link>
        }
        description="Los puntos son de toda la cadena: el comensal junta en una sucursal y canjea en cualquiera."
      />

      <div className="mb-8">
        {loyaltyVerificationEnabled() ? (
          <Notice tone="green">
            Verificación por WhatsApp activa: el comensal confirma su celular con un código para ganar puntos, y para canjear se
            le manda otro código que debe dictarle al personal.
          </Notice>
        ) : (
          <Notice tone="amber">
            La verificación por WhatsApp no está configurada: los puntos se ganan y se canjean sin código.
          </Notice>
        )}
      </div>

      <Section title="Programa de puntos" description="Aplica a todas las sucursales de la cadena." className="mb-12">
        <LoyaltyProgramForm
          enabled={program.enabled}
          expiryMonths={program.expiryMonths}
          verifyEachEarn={program.verifyEachEarn}
          options={EXPIRY_OPTIONS}
        />
      </Section>

      <Section
        title="Cómo se ganan los puntos"
        description={`Por sucursal: puntos fijos por encuesta (máximo ${MAX_POINTS_PER_SURVEY.toLocaleString(
          "es-MX",
        )}; con 0 la encuesta no pide el celular) o según lo que consumió el comensal. Por consumo, el mesero escribe el total en la tablet y toma foto del ticket (la tablet lo revisa sola), o el total sale de la cuenta de la mesa en SoftRestaurant. En "Veces por día" eliges cuántas veces al día puede ganar puntos un mismo celular en esa sucursal.`}
      >
        {branches.length === 0 ? (
          <EmptyState title="Aún no hay restaurantes" />
        ) : (
          <SurveyPointsForm branches={branches} max={MAX_POINTS_PER_SURVEY} maxPerDay={MAX_EARNS_PER_DAY} />
        )}
      </Section>

      <Section
        title="Conexión con SoftRestaurant"
        description="Para dar puntos según la cuenta real de la mesa, sin depender del mesero. Lo más directo: instala el conector en la PC donde está SoftRestaurant (un solo comando, solo lee). Si la sucursal ya tiene Yo Controlo, también puedes conectarla por ahí."
        className="mt-12"
      >
        {branches.length === 0 ? null : (
          <div className="space-y-4">
            {branches.map((b) => (
              <PosConnectionForm
                key={b.id}
                branch={{
                  id: b.id,
                  name: b.name,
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
            ))}
          </div>
        )}
      </Section>

      <Section
        title="Catálogo de premios"
        description="Lo que el comensal puede canjear con sus puntos. Un premio desactivado ya no aparece para canjear, pero su historial se conserva."
        actions={<AddReward />}
        className="mt-12"
      >
        {rewards.length === 0 ? (
          <EmptyState title="Aún no hay premios" action={<AddReward />}>
            Por ejemplo: “Postre de la casa” por 100 puntos o “Bebida gratis” por 60.
          </EmptyState>
        ) : (
          <div className="panel overflow-x-auto">
            <table className="table table-cards">
              <thead>
                <tr>
                  <th className="min-w-[140px]">Premio</th>
                  <th className="text-right">Puntos</th>
                  <th>Estado</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rewards.map((r) => (
                  <tr key={r.id} className={r.active ? "" : "text-ink-faint"}>
                    <td>
                      <p className="font-medium">{r.name}</p>
                      {r.description ? <p className="text-[13px] text-ink-soft">{r.description}</p> : null}
                    </td>
                    <td data-label="Puntos" className="text-right tabular-nums">
                      {r.pointsCost.toLocaleString("es-MX")}
                    </td>
                    <td data-label="Estado">{r.active ? <Badge tone="green">Activo</Badge> : <Badge>Desactivado</Badge>}</td>
                    <td className="text-right">
                      <RewardRowActions
                        reward={{
                          id: r.id,
                          name: r.name,
                          description: r.description,
                          pointsCost: r.pointsCost,
                          active: r.active,
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}
