import type { Metadata, Viewport } from "next";
import "@fontsource-variable/bricolage-grotesque";
import "@fontsource-variable/public-sans";
import "./globals.css";
// Adornos navideños (solo en temporada; una capa encima, no toca la app).
import { Navidad } from "@/components/navidad/Navidad";

export const metadata: Metadata = {
  title: { default: "Cuéntanos · Encuestas de experiencia", template: "%s · Cuéntanos" },
  description: "Encuestas de experiencia para restaurantes, en tablets y por QR, con resultados el mismo día.",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#0e8a6e",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="es-MX">
      <head>
        {/* Color de acento elegido en Administración → Ajustes (ver src/app/theme.css/route.ts). */}
        {/* eslint-disable-next-line @next/next/no-css-tags -- hoja dinámica, no un archivo del build */}
        <link rel="stylesheet" href="/theme.css" precedence="default" />
      </head>
      <body className="min-h-dvh">
        {children}
        <Navidad />
      </body>
    </html>
  );
}
