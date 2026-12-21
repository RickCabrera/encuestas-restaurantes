import { cmdInstaller, connectorScript, publicBaseUrl } from "@/lib/sr-installer";

export const dynamic = "force-dynamic";

/** Archivos del conector de SoftRestaurant: el script y el instalador de doble clic. */
export async function GET(req: Request, { params }: { params: Promise<{ archivo: string }> }) {
  const { archivo } = await params;
  const base = publicBaseUrl(req);
  if (archivo === "cuentanos-sr.ps1") {
    return new Response(connectorScript(base), {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    });
  }
  if (archivo === "Instalar-Cuentanos-SoftRestaurant.cmd") {
    return new Response(cmdInstaller(base), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="Instalar-Cuentanos-SoftRestaurant.cmd"',
        "Cache-Control": "no-store",
      },
    });
  }
  return new Response("No encontrado", { status: 404 });
}
