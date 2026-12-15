import { Downloads } from "@/components/panel/downloads";
import { requirePlatformAdmin } from "@/lib/auth";

export const metadata = { title: "Descargas" };

export default async function PlatformDownloadsPage() {
  await requirePlatformAdmin();
  return <Downloads />;
}
