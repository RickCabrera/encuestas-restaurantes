import "server-only";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isLocalMode } from "./app-mode";

/** Dirección pública de este servidor (la que el conector usará para mandar datos). */
export function publicBaseUrl(req: Request) {
  const env = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  // En la versión de PC la IP puede cambiar: vale la dirección con la que se pidió el script.
  if (env && !isLocalMode()) return env;
  const u = new URL(req.url);
  return `${u.protocol}//${u.host}`;
}

let cache: string | null = null;

/** El script del conector con la dirección de este servidor adentro. */
export function connectorScript(baseUrl: string) {
  cache ??= readFileSync(join(process.cwd(), "scripts", "sr", "cuentanos-sr.ps1"), "utf8");
  // Con BOM: Windows PowerShell 5.1 lee un .ps1 sin BOM como ANSI y rompe los acentos.
  return "\uFEFF" + cache.replace(/^\uFEFF/, "").replaceAll("__CUENTANOS_URL__", baseUrl);
}

/**
 * Versión vigente del conector y la huella (SHA-256) del archivo tal como se sirve en
 * /sr/cuentanos-sr.ps1 a ese servidor: el conector se actualiza solo cuando su versión es menor.
 */
export function connectorRelease(baseUrl: string) {
  const text = connectorScript(baseUrl);
  const version = /\$VERSION = '([^']+)'/.exec(text)?.[1] ?? null;
  return { version, sha256: createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex") };
}

/**
 * Lo que corre `irm <servidor>/sr | iex`: baja el script a un archivo y lo ejecuta (así puede
 * pedir permiso de administrador y copiarse a su carpeta). El código va en CUENTANOS_CODIGO.
 */
export function bootstrapScript(baseUrl: string) {
  return [
    "# Cuéntanos · instalador del conector de SoftRestaurant",
    "try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch { }",
    "$f = Join-Path $env:TEMP 'cuentanos-sr.ps1'",
    `(New-Object Net.WebClient).DownloadFile('${baseUrl}/sr/cuentanos-sr.ps1', $f)`,
    "$a = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $f)",
    "if ($env:CUENTANOS_CODIGO) { $a += @('-Codigo', $env:CUENTANOS_CODIGO) }",
    "& (Join-Path $env:SystemRoot 'System32\\WindowsPowerShell\\v1.0\\powershell.exe') @a",
    "",
  ].join("\r\n");
}

/** Doble clic: el .cmd baja el script y lo corre (pide el código). */
export function cmdInstaller(baseUrl: string) {
  return [
    "@echo off",
    "title Cuentanos - Conector de SoftRestaurant",
    `powershell -NoProfile -ExecutionPolicy Bypass -Command "try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch { }; $f = Join-Path $env:TEMP 'cuentanos-sr.ps1'; (New-Object Net.WebClient).DownloadFile('${baseUrl}/sr/cuentanos-sr.ps1', $f); & $f %*"`,
    "echo.",
    "pause",
    "",
  ].join("\r\n");
}
