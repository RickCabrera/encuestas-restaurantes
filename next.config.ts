import type { NextConfig } from "next";

const isDev = process.env.NODE_ENV !== "production";
// Build de la versión instalable en PC (docs/INSTALAR-PC.md). Sin APP_MODE=local, el build es el de nube.
const isLocal = process.env.APP_MODE === "local";

const csp = [
  "default-src 'self'",
  // Next.js inyecta scripts inline para la hidratación.
  // 'wasm-unsafe-eval': el OCR del ticket en la tablet (tesseract.js) corre en WebAssembly.
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.sentry.io https://*.ingest.sentry.io https://*.ingest.us.sentry.io",
  "worker-src 'self'",
  "manifest-src 'self'",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  // En modo local se sirve por http: HSTS no aplica.
  ...(isLocal ? [] : [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }]),
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
];

// La cámara solo se permite en el modo tablet (foto del ticket en "puntos por consumo").
const noCamera = { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" };
const kioskCamera = { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=()" };

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Permite correr un segundo servidor (pruebas E2E) sin chocar con el de desarrollo.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Modo local: servidor autocontenido (.next/standalone) y el modo visible también en el navegador.
  ...(isLocal ? { output: "standalone" as const, env: { NEXT_PUBLIC_APP_MODE: "local" } } : {}),
  // El conector de SoftRestaurant se sirve desde scripts/sr (src/app/sr): que entre en el build.
  outputFileTracingIncludes: { "/sr/**": ["./scripts/sr/**"] },
  experimental: {
    serverActions: { bodySizeLimit: "2mb" },
  },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/((?!kiosk).*)", headers: [noCamera] },
      { source: "/kiosk", headers: [kioskCamera] },
      {
        source: "/sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/" },
        ],
      },
    ];
  },
};

export default nextConfig;
