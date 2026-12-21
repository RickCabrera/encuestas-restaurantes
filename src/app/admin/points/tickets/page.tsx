import Link from "next/link";
import { Badge, EmptyState, PageHeader, Section } from "@/components/ui/primitives";
import { requireClientUser } from "@/lib/auth";
import { formatDateTime } from "@/lib/dates";
import { formatPesos } from "@/lib/loyalty-rate";
import { countReceiptsToReview, listPosClaims, listReceipts } from "@/lib/loyalty-tickets";
import { formatPhone } from "@/lib/phone";
import { ReceiptActions } from "./receipt-actions";

export const metadata = { title: "Tickets de puntos" };

const OCR: Record<string, { label: string; tone: "green" | "amber" | "red" | "neutral" }> = {
  MATCH: { label: "Coincide ✓", tone: "green" },
  MISMATCH: { label: "No coincide", tone: "red" },
  UNREADABLE: { label: "Ilegible", tone: "amber" },
  SKIPPED: { label: "Sin revisar", tone: "amber" },
};

const CLAIM: Record<string, { label: string; tone: "green" | "amber" | "red" | "neutral" }> = {
  PENDING: { label: "Esperando el cobro", tone: "amber" },
  AWARDED: { label: "Acreditado", tone: "green" },
  LIMIT: { label: "Sin puntos", tone: "neutral" },
  NO_MATCH: { label: "Sin puntos", tone: "neutral" },
  EXPIRED: { label: "Venció", tone: "red" },
};

export default async function TicketsPage({ searchParams }: { searchParams: Promise<{ ver?: string }> }) {
  const user = await requireClientUser();
  const { ver } = await searchParams;
  const view = ver === "todos" ? "all" : "review";
  const [receipts, pending, claims] = await Promise.all([
    listReceipts(user, view),
    countReceiptsToReview(user),
    listPosClaims(user),
  ]);
  const isAdmin = user.role === "ADMIN";

  return (
    <>
      <PageHeader
        title="Tickets de puntos"
        back={
          <Link href="/admin/points" className="link">
            Puntos
          </Link>
        }
        description="Puntos por consumo. En modo mesero la tablet lee cada ticket y confirma el monto sola: aquí solo quedan por revisar los que no pudo confirmar."
      />

      <div className="mb-6 flex flex-wrap gap-2">
        <Link
          href="/admin/points/tickets"
          className={`rounded-full border px-4 py-1.5 text-[15px] ${view === "review" ? "border-ink bg-ink text-paper" : "border-line"}`}
        >
          Por revisar ({pending.toLocaleString("es-MX")})
        </Link>
        <Link
          href="/admin/points/tickets?ver=todos"
          className={`rounded-full border px-4 py-1.5 text-[15px] ${view === "all" ? "border-ink bg-ink text-paper" : "border-line"}`}
        >
          Todos
        </Link>
      </div>

      {receipts.length === 0 ? (
        <EmptyState title={view === "review" ? "No hay tickets por revisar" : "Aún no hay tickets"}>
          {view === "review"
            ? "Todos los tickets que capturaron los meseros coincidieron con la foto o ya se revisaron."
            : "Aquí aparecen los consumos que capturan los meseros en la tablet y las cuentas de SoftRestaurant."}
        </EmptyState>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {receipts.map((r) => (
            <article key={r.id} className="panel flex gap-4 p-4">
              {r.hasPhoto ? (
                <a href={`/api/receipts/${r.id}`} target="_blank" rel="noreferrer" className="shrink-0">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={`/api/receipts/${r.id}`}
                    alt="Foto del ticket"
                    loading="lazy"
                    className="h-40 w-28 rounded-lg border border-line object-cover"
                  />
                </a>
              ) : (
                <div className="flex h-40 w-28 shrink-0 items-center justify-center rounded-lg border border-line text-center text-[13px] text-ink-faint">
                  {r.source === "POS" ? `SoftRestaurant\n${r.posRef ?? ""}` : "Sin foto"}
                </div>
              )}
              <div className="min-w-0 flex-1 space-y-1 text-[15px]">
                <p className="font-display text-2xl font-semibold tabular-nums">{formatPesos(r.amountCents)}</p>
                <div className="flex flex-wrap gap-1.5">
                  {r.source === "POS" ? (
                    <Badge tone="green">SoftRestaurant · {r.posRef}</Badge>
                  ) : r.ocrStatus ? (
                    <Badge tone={OCR[r.ocrStatus].tone}>{OCR[r.ocrStatus].label}</Badge>
                  ) : null}
                  {r.points > 0 ? <Badge tone="green">+{r.points.toLocaleString("es-MX")} pts</Badge> : <Badge>Sin puntos</Badge>}
                </div>
                {r.billId && r.billTotalCents ? (
                  <p className="text-ink-soft">
                    Su parte de una cuenta de <strong className="text-ink">{formatPesos(r.billTotalCents)}</strong> pagada en
                    partes ({r.billParts ?? 1} {r.billParts === 1 ? "registrada" : "registradas"},{" "}
                    {formatPesos(r.billPaidCents ?? 0)}
                    {(r.billPaidCents ?? 0) < r.billTotalCents
                      ? `; faltó registrar ${formatPesos(r.billTotalCents - (r.billPaidCents ?? 0))}`
                      : ", cuadra con el total"}
                    )
                  </p>
                ) : null}
                {r.source === "WAITER" && r.ocrStatus === "MISMATCH" && r.ocrTotalCents ? (
                  <p className="text-ink-soft">
                    El ticket parece decir <strong className="text-ink">{formatPesos(r.ocrTotalCents)}</strong>
                  </p>
                ) : null}
                <p className="text-ink-soft">
                  {r.restaurantName}
                  {r.tableRef ? ` · Mesa ${r.tableRef}` : ""}
                  {r.deviceName ? ` · ${r.deviceName}` : ""}
                </p>
                <p className="text-ink-soft">
                  {formatDateTime(r.createdAt)}
                  {r.phone ? (
                    <>
                      {" · "}
                      <Link href={`/admin/points?tel=${r.phone}`} className="link tabular-nums">
                        {formatPhone(r.phone)}
                      </Link>
                    </>
                  ) : null}
                </p>
                {r.reviewedAt ? (
                  <p className="text-[13px] text-ink-faint">
                    Revisado por {r.reviewedByName} · {formatDateTime(r.reviewedAt)}
                  </p>
                ) : r.source === "WAITER" && r.ocrStatus !== "MATCH" ? (
                  <ReceiptActions id={r.id} canRevoke={isAdmin && r.points > 0} />
                ) : null}
              </div>
            </article>
          ))}
        </div>
      )}

      {claims.length > 0 ? (
        <Section
          title="Desde SoftRestaurant"
          description="Encuestas en sucursales que dan puntos según la cuenta de la mesa. Se acreditan solas cuando la cuenta se cobra."
          className="mt-12"
        >
          <div className="panel overflow-x-auto">
            <table className="table table-cards">
              <thead>
                <tr>
                  <th>Encuesta</th>
                  <th>Celular</th>
                  <th>Mesa</th>
                  <th>Estado</th>
                  <th>Detalle</th>
                  <th className="text-right">Puntos</th>
                </tr>
              </thead>
              <tbody>
                {claims.map((c) => (
                  <tr key={c.id}>
                    <td className="whitespace-nowrap text-ink-soft">
                      {formatDateTime(c.submittedAt)}
                      <span className="block text-[13px]">{c.restaurantName}</span>
                    </td>
                    <td data-label="Celular" className="tabular-nums">
                      <Link href={`/admin/points?tel=${c.phone}`} className="link">
                        {formatPhone(c.phone)}
                      </Link>
                    </td>
                    <td data-label="Mesa">{c.tableRef}</td>
                    <td data-label="Estado">
                      <Badge tone={CLAIM[c.status].tone}>{CLAIM[c.status].label}</Badge>
                    </td>
                    <td data-label="Detalle" className="text-ink-soft">
                      {c.detail ?? "—"}
                      {c.amountCents ? <span className="block">Su parte: {formatPesos(c.amountCents)}</span> : null}
                    </td>
                    <td data-label="Puntos" className="text-right tabular-nums">
                      {c.points ? `+${c.points.toLocaleString("es-MX")}` : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      ) : null}
    </>
  );
}
