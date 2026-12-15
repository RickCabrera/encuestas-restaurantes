import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { adminAppVersion, parseManifest } = await import("@/lib/releases");
const BASE = "https://github.com/RickCabrera/encuestas-restaurantes/releases/download";

describe("Descargas: version.json de cada release", () => {
  it("arma el enlace del archivo publicado", () => {
    expect(parseManifest("admin", { versionName: "1.0.4", archivo: "cuentanos-admin-1.0.4-4.apk" })).toEqual({
      version: "1.0.4",
      url: `${BASE}/admin-latest/cuentanos-admin-1.0.4-4.apk`,
    });
    expect(parseManifest("pc", { version: "1.0.42", archivo: "Cuentanos-Setup-1.0.42.exe" })?.url).toBe(
      `${BASE}/pc-latest/Cuentanos-Setup-1.0.42.exe`,
    );
  });

  it("rechaza archivos que no son de esa app o rutas raras", () => {
    expect(parseManifest("admin", { versionName: "1.1.0", archivo: "cuentanos-tablet-1.1.0-14.apk" })).toBeNull();
    expect(parseManifest("admin", { versionName: "1.0.4", archivo: "cuentanos-admin-../../x.apk" })).toBeNull();
    expect(parseManifest("admin", { versionName: "nueva", archivo: "cuentanos-admin-1.0.4-4.apk" })).toBeNull();
    expect(parseManifest("admin", null)).toBeNull();
  });

  it("reconoce la versión instalada por el user agent de la app", () => {
    expect(adminAppVersion("Mozilla/5.0 (Linux; Android 16) Chrome/140 CuentanosAdmin/1.0.3 (Android)")).toEqual({
      version: "1.0.3",
      platform: "Android",
    });
    expect(adminAppVersion("Mozilla/5.0 (Linux; Android 16) Chrome/140")).toBeNull();
    expect(adminAppVersion(null)).toBeNull();
  });
});
