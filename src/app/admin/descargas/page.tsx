import { Downloads } from "@/components/panel/downloads";
import { requireUser } from "@/lib/auth";

export const metadata = { title: "Descargas" };

export default async function DownloadsPage() {
  const user = await requireUser();
  // El instalador de la PC se activa con la cuenta de administrador: a los gerentes no les sirve.
  return <Downloads show={user.role === "ADMIN" ? ["admin", "tablet", "pc"] : ["admin", "tablet"]} />;
}
