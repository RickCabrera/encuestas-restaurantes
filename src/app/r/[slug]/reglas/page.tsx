import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLoyaltyRules, getRestaurantBySlug } from "@/lib/queries/public";
import { SLUG_REGEX } from "@/lib/slug";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  const r = SLUG_REGEX.test(slug) ? await getRestaurantBySlug(slug) : undefined;
  return { title: r ? `Reglas del juego · ${r.name}` : "No encontrado" };
}

/** "Reglas del juego": cómo funciona el programa de puntos de la sucursal y qué se hace con los datos. */
export default async function RulesPage({ params }: Props) {
  const { slug } = await params;
  if (!SLUG_REGEX.test(slug)) notFound();
  const r = await getRestaurantBySlug(slug);
  if (!r || !r.active) notFound();
  const rules = await getLoyaltyRules(r.id);
  if (!rules) notFound();
  return (
    <main className="mx-auto max-w-2xl px-6 py-14">
      <p className="text-[15px] text-ink-soft">{r.name}</p>
      <h1 className="text-3xl font-semibold">Reglas del juego</h1>
      <p className="mt-3 text-[16px] text-ink-soft">Cómo funciona el programa de puntos y qué hacemos con tus datos.</p>
      <h2 className="mt-8 text-lg font-semibold">Cómo se ganan y se usan los puntos</h2>
      <ul className="mt-3 list-disc space-y-2 pl-5 text-[16px] leading-relaxed">
        {rules.rules.map((x) => (
          <li key={x}>{x}</li>
        ))}
      </ul>
      <h2 className="mt-8 text-lg font-semibold">Aviso de privacidad</h2>
      <div className="mt-3 space-y-3 text-[16px] leading-relaxed text-ink-soft">
        {rules.privacy.map((x) => (
          <p key={x}>{x}</p>
        ))}
        <p>
          Aviso completo de Cuéntanos:{" "}
          <Link href="/privacidad" className="link">
            cuentanos.com.mx/privacidad
          </Link>
        </p>
      </div>
    </main>
  );
}
