import { bootstrapScript, publicBaseUrl } from "@/lib/sr-installer";

export const dynamic = "force-dynamic";

/** `irm https://cuentanos.com.mx/sr | iex` en PowerShell instala el conector de SoftRestaurant. */
export function GET(req: Request) {
  return new Response(bootstrapScript(publicBaseUrl(req)), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}
