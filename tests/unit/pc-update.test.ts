import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { isNewer, pcUpdateStatus, requestPcUpdate } = await import("@/lib/pc-update");

describe("isNewer", () => {
  it("compara por números, no como texto", () => {
    expect(isNewer("1.0.40", "1.0.36")).toBe(true);
    expect(isNewer("1.0.100", "1.0.99")).toBe(true);
    expect(isNewer("1.0.36", "1.0.36")).toBe(false);
    expect(isNewer("1.0.9", "1.0.36")).toBe(false);
    expect(isNewer("1.1", "1.0.99")).toBe(true);
  });
});

describe("Actualizar ahora en la PC", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pc-update-"));
    vi.stubEnv("APP_MODE", "local");
    vi.stubEnv("APP_VERSION", "1.0.36");
    vi.stubEnv("UPDATE_REQUEST_FILE", join(dir, "actualizar-ahora.flag"));
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ version: "1.0.40" }), { status: 200 })),
    );
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(dir, { recursive: true, force: true });
  });

  it("ofrece la versión nueva y, al pedirla, deja la solicitud para la tarea de Windows", async () => {
    expect(await pcUpdateStatus()).toEqual({ state: "available", installed: "1.0.36", available: "1.0.40" });
    requestPcUpdate();
    expect(existsSync(join(dir, "actualizar-ahora.flag"))).toBe(true);
    expect(readFileSync(join(dir, "actualizar-ahora.flag"), "utf8")).toMatch(/^\d{4}-/);
    expect(await pcUpdateStatus()).toMatchObject({ state: "requested" });
  });

  it("en la nube (sin APP_MODE=local) no aparece ni se puede pedir", async () => {
    vi.stubEnv("APP_MODE", "");
    vi.stubEnv("NEXT_PUBLIC_APP_MODE", "");
    expect(await pcUpdateStatus()).toEqual({ state: "none" });
    expect(() => requestPcUpdate()).toThrow();
  });
});
