import { Download, Monitor, Smartphone, Tablet, type LucideIcon } from "lucide-react";
import { headers } from "next/headers";
import { buttonClass } from "@/components/ui/button";
import { Badge, PageHeader } from "@/components/ui/primitives";
import { isNewer } from "@/lib/pc-update";
import { adminAppVersion, latestRelease, type AppId } from "@/lib/releases";

const APPS: { id: AppId; icon: LucideIcon; name: string; file: string; text: string }[] = [
  {
    id: "admin",
    icon: Smartphone,
    name: "Cuéntanos Admin",
    file: "APK para celular Android",
    text: "Este panel como app en tu celular. Los cambios del panel te llegan solos; solo hay que reinstalarla si aquí sale una versión más nueva.",
  },
  {
    id: "tablet",
    icon: Tablet,
    name: "Cuéntanos Tablet",
    file: "APK para tablet Android",
    text: "La que contestan los comensales en el restaurante. Se vincula con el código de la sección Tablets.",
  },
  {
    id: "pc",
    icon: Monitor,
    name: "Cuéntanos para PC",
    file: "Instalador para Windows",
    text: "Para la computadora del restaurante. Abre esta página desde esa PC para descargarlo. Una vez instalado, se actualiza solo de madrugada.",
  },
];

/** Página "Descargas" de los dos paneles: la versión más reciente de cada app. */
export async function Downloads({ show = ["admin", "tablet", "pc"] }: { show?: AppId[] }) {
  const apps = APPS.filter((a) => show.includes(a.id));
  const releases = await Promise.all(apps.map((a) => latestRelease(a.id)));
  const installed = adminAppVersion((await headers()).get("user-agent"));

  return (
    <>
      <PageHeader title="Descargas" description="La versión más reciente de cada app." />
      <ul className="grid gap-3 lg:grid-cols-2 lg:gap-4">
        {apps.map((app, i) => {
          const release = releases[i];
          const mine = app.id === "admin" && installed?.platform === "Android" ? installed.version : null;
          const upToDate = !!mine && !!release && !isNewer(release.version, mine);
          const Icon = app.icon;
          return (
            <li key={app.id} className="panel flex flex-col p-4 sm:p-5">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--radius-md)] bg-basil-tint text-basil-ink">
                  <Icon size={22} strokeWidth={1.8} aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="text-[17px] font-semibold">{app.name}</h2>
                  <p className="text-[13px] text-ink-soft">
                    {app.file}
                    {release ? ` · versión ${release.version}` : ""}
                  </p>
                </div>
                {mine && release ? (
                  upToDate ? (
                    <Badge tone="green">Al día</Badge>
                  ) : (
                    <Badge tone="amber">Tienes la {mine}</Badge>
                  )
                ) : null}
              </div>
              <p className="mt-3 mb-4 text-sm text-ink-soft">{app.text}</p>
              {release ? (
                <a
                  href={release.url}
                  className={buttonClass(upToDate ? "secondary" : "primary", "md", "mt-auto h-11 w-full sm:w-auto sm:self-start")}
                >
                  <Download size={17} aria-hidden />
                  {upToDate ? "Descargar de nuevo" : mine ? "Descargar actualización" : "Descargar"}
                </a>
              ) : (
                <p className="mt-auto text-sm text-mustard-ink">
                  Por ahora no se pudo obtener la descarga. Intenta de nuevo en unos minutos.
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <p className="mt-5 max-w-2xl text-[13px] text-ink-soft">
        Para instalar un APK: descárgalo, ábrelo y, si Android lo pide, permite instalar apps desde tu navegador. Se instala
        encima de la versión que ya tengas, sin perder tu sesión ni la configuración.
      </p>
    </>
  );
}
