import "server-only";
import { logger } from "./logger";

/**
 * Últimas versiones publicadas de las apps (página "Descargas"). Cada workflow de GitHub Actions publica
 * su release "<app>-latest" con el instalador y un version.json que dice cómo se llama el archivo.
 */
const RELEASES = "https://github.com/RickCabrera/encuestas-restaurantes/releases/download";

const APPS = {
  admin: { tag: "admin-latest", file: /^cuentanos-admin-[\w.-]+\.apk$/ },
  tablet: { tag: "tablet-latest", file: /^cuentanos-tablet-[\w.-]+\.apk$/ },
  pc: { tag: "pc-latest", file: /^Cuentanos-Setup-[\w.-]+\.exe$/ },
} as const;

export type AppId = keyof typeof APPS;
export type Release = { version: string; url: string };

const CACHE_MS = 10 * 60_000;
/** Si falló la consulta (o aún no se publica) se vuelve a intentar pronto. */
const RETRY_MS = 60_000;
const cache = new Map<AppId, { at: number; release: Release | null }>();

/** Valida el version.json: el archivo tiene que ser el instalador de esa app, no cualquier ruta. */
export function parseManifest(app: AppId, data: unknown): Release | null {
  const m = (data ?? {}) as { version?: unknown; versionName?: unknown; archivo?: unknown };
  const version = String(m.versionName ?? m.version ?? "").trim();
  const file = String(m.archivo ?? "");
  if (!/^\d+(\.\d+){1,3}$/.test(version) || !APPS[app].file.test(file)) return null;
  return { version, url: `${RELEASES}/${APPS[app].tag}/${file}` };
}

export async function latestRelease(app: AppId): Promise<Release | null> {
  const hit = cache.get(app);
  if (hit && Date.now() - hit.at < (hit.release ? CACHE_MS : RETRY_MS)) return hit.release;
  let release: Release | null = null;
  try {
    const res = await fetch(`${RELEASES}/${APPS[app].tag}/version.json`, {
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) release = parseManifest(app, await res.json());
  } catch (e) {
    logger.warn("releases.fetch_failed", { app, error: e instanceof Error ? e.message : String(e) });
  }
  // Sin conexión por un momento: mejor la última conocida que nada.
  release ??= hit?.release ?? null;
  cache.set(app, { at: Date.now(), release });
  return release;
}

/** Versión de la app de administradores desde la que se abre el panel, o null en un navegador. */
export function adminAppVersion(userAgent: string | null) {
  const m = /CuentanosAdmin\/(\d+(?:\.\d+){1,3}) \((Android|iOS)\)/.exec(userAgent ?? "");
  return m ? { version: m[1], platform: m[2] as "Android" | "iOS" } : null;
}
