import "server-only";
import { existsSync, writeFileSync } from "node:fs";
import { isLocalMode } from "./app-mode";
import { logger } from "./logger";

/**
 * "Actualizar ahora" de la versión instalada en PC (docs/INSTALAR-PC.md).
 *
 * El panel corre con una cuenta limitada de Windows y no puede instalar. Deja un archivo en
 * UPDATE_REQUEST_FILE (lo define el servicio, installer/scripts/install.ps1) y la tarea
 * "Cuéntanos - Actualizar ahora" (SYSTEM, cada minuto) lo ve y corre el actualizador en ese momento.
 */

const MANIFEST =
  process.env.PC_UPDATE_MANIFEST_URL ||
  "https://github.com/RickCabrera/encuestas-restaurantes/releases/download/pc-latest/version.json";
const CACHE_MS = 30 * 60_000;

let cache: { at: number; version: string | null } | null = null;

/** Compara "1.0.36" con "1.0.40" por números. */
export function isNewer(candidate: string, installed: string) {
  const a = candidate.split(".").map((x) => Number.parseInt(x, 10) || 0);
  const b = installed.split(".").map((x) => Number.parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

/** Versión publicada en GitHub (se consulta como mucho cada 30 min). null sin internet. */
async function publishedVersion(): Promise<string | null> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.version;
  let version: string | null = null;
  try {
    const res = await fetch(MANIFEST, { cache: "no-store", signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const v = String(((await res.json()) as { version?: unknown }).version ?? "").trim();
      version = /^\d+(\.\d+){1,3}$/.test(v) ? v : null;
    }
  } catch {
    version = null;
  }
  cache = { at: Date.now(), version };
  return version;
}

function requestFile() {
  return process.env.UPDATE_REQUEST_FILE || null;
}

export type PcUpdateStatus =
  | { state: "none" }
  /** Hay versión nueva publicada. */
  | { state: "available"; installed: string; available: string }
  /** Ya se pidió: se instala en el siguiente minuto. */
  | { state: "requested"; installed: string; available: string | null };

/** Solo en la PC y si su instalación permite pedir la actualización. */
export async function pcUpdateStatus(): Promise<PcUpdateStatus> {
  const installed = process.env.APP_VERSION;
  const file = requestFile();
  if (!isLocalMode() || !installed || !file) return { state: "none" };
  const available = await publishedVersion();
  // turbopackIgnore: la ruta viene de una variable de entorno; sin esto el build empaqueta todo el proyecto.
  if (existsSync(/*turbopackIgnore: true*/ file)) return { state: "requested", installed, available };
  if (available && isNewer(available, installed)) return { state: "available", installed, available };
  return { state: "none" };
}

/** Deja la solicitud para la tarea de Windows. */
export function requestPcUpdate() {
  const file = requestFile();
  if (!isLocalMode() || !file) throw new Error("Esta instalación no permite actualizar desde el panel.");
  writeFileSync(/*turbopackIgnore: true*/ file, new Date().toISOString());
  logger.info("pc.update_requested", { installed: process.env.APP_VERSION ?? null });
}
