"use client";

import type { LucideIcon } from "lucide-react";
import { Ellipsis, LogOut, X } from "lucide-react";
import Link, { useLinkStatus } from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { logoutAction } from "@/app/actions/auth";
import { Logo } from "@/components/brand/logo";
import { ThemeToggle } from "@/components/ui/theme-toggle";
import { cn } from "@/lib/cn";

export type NavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  exact?: boolean;
  /** Pendientes por ver: número junto al nombre y globito en la barra de abajo. */
  count?: number;
  /** En celular va fijo en la barra de abajo (máximo 4); los demás quedan en "Más". */
  tab?: boolean;
};
export type NavGroup = { label?: string; items: NavItem[] };

function isActive(item: NavItem, pathname: string) {
  return item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(`${item.href}/`);
}

/** Contenido de un botón de la barra de abajo. Se marca desde que se toca, sin esperar a que cargue la página. */
function TabFace({ icon: Icon, label, active, count }: { icon: LucideIcon; label: string; active: boolean; count?: number }) {
  return (
    <>
      <span
        className={cn(
          "relative flex h-8 w-14 items-center justify-center rounded-full transition-colors",
          active ? "bg-basil text-white" : "text-white/65",
        )}
      >
        <Icon size={21} strokeWidth={1.9} aria-hidden />
        {count ? (
          <span className="absolute -top-0.5 right-1.5 min-w-[17px] rounded-full bg-mustard px-1 text-center text-[11px] leading-[17px] font-bold text-night">
            {count > 99 ? "99+" : count}
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          "max-w-full truncate text-[11px] leading-[1.15] tracking-tight min-[360px]:text-[11.5px] min-[360px]:tracking-normal font-medium",
          active ? "text-white" : "text-white/65",
        )}
      >
        {label}
      </span>
    </>
  );
}

function LinkTabFace(props: { icon: LucideIcon; label: string; active: boolean; count?: number }) {
  const { pending } = useLinkStatus();
  return <TabFace {...props} active={props.active || pending} />;
}

const tabClass = "flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl px-0.5 pt-2 pb-2 active:bg-white/[0.06]";

/**
 * Navegación de los paneles (negocio y Administración). En computadora es un menú lateral oscuro:
 * marca, secciones y, abajo, quién está dentro, el tema y cerrar sesión. En celular es como una app:
 * barra de botones fija abajo con las secciones principales y "Más" (los tres puntos) con el resto.
 */
export function SidebarFrame({
  subtitle,
  groups,
  user,
  theme,
  themeTarget,
  extra,
}: {
  subtitle: string;
  groups: NavGroup[];
  user: { name: string; detail: string };
  theme: "light" | "dark";
  themeTarget: string;
  /** Enlaces o avisos debajo del menú (p. ej. "Ir a la Administración"). */
  extra?: React.ReactNode;
}) {
  const pathname = usePathname();
  // "Más" se cierra solo al navegar: queda abierto solo para la ruta en que se abrió.
  const [openAt, setOpenAt] = useState<string | null>(null);
  const open = openAt === pathname;
  const sheet = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = sheet.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  const items = groups.flatMap((g) => g.items);
  const tabs = items.filter((i) => i.tab);
  const moreActive = !tabs.some((i) => isActive(i, pathname));
  const moreGroups = groups.map((g) => ({ ...g, items: g.items.filter((i) => !i.tab) })).filter((g) => g.items.length > 0);

  const renderNav = (list: NavGroup[], label: string) => (
    <nav aria-label={label} className="flex flex-col gap-6">
      {list.map((g, gi) => (
        <div key={g.label ?? gi}>
          {g.label ? (
            <p className="mb-2 px-3 text-[11px] font-semibold tracking-[0.08em] text-white/40 uppercase">{g.label}</p>
          ) : null}
          <ul className="space-y-1">
            {g.items.map((item) => {
              const active = isActive(item, pathname);
              const Icon = item.icon;
              return (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    onClick={() => setOpenAt(null)}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex items-center gap-3 rounded-[10px] px-3 py-2.5 text-[14.5px] font-medium transition-colors",
                      active
                        ? "bg-basil text-white shadow-[0_6px_20px_-8px_var(--color-basil)]"
                        : "text-white/80 hover:bg-white/[0.07] hover:text-white",
                    )}
                  >
                    <Icon size={18} strokeWidth={1.8} aria-hidden />
                    {item.count ? `${item.label} (${item.count})` : item.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {extra}
    </nav>
  );

  const footer = (
    <div className="mt-auto border-t border-white/10 pt-5">
      <div className="px-3">
        <p className="truncate text-[14px] font-semibold text-white">{user.name}</p>
        <p className="truncate text-[12.5px] text-white/55" title={user.detail}>
          {user.detail}
        </p>
      </div>
      <div className="mt-3">
        <ThemeToggle initial={theme} targetId={themeTarget} />
      </div>
      <form action={logoutAction} className="mt-2 px-1">
        <button
          type="submit"
          className="flex w-full items-center justify-center gap-2 rounded-[10px] border border-white/15 px-3 py-2.5 text-[14px] font-medium text-white/90 transition-colors hover:border-white/30 hover:bg-white/[0.06]"
        >
          <LogOut size={16} aria-hidden />
          Cerrar sesión
        </button>
      </form>
    </div>
  );

  const glow = (
    <span
      aria-hidden
      className="pointer-events-none absolute inset-0 -z-10"
      style={{
        background:
          "radial-gradient(120% 60% at 0% 0%, color-mix(in oklab, var(--color-basil) 32%, transparent) 0%, transparent 60%), radial-gradient(90% 50% at 100% 100%, rgba(232,163,23,.14) 0%, transparent 70%)",
      }}
    />
  );

  return (
    <>
      <div className="panel-appbar sticky top-0 isolate z-30 overflow-hidden bg-night px-4 py-2.5 text-white lg:hidden print:hidden">
        {glow}
        <Logo tone="light" size={30} subtitle={subtitle} className="max-w-full" />
      </div>

      <aside className="sticky top-0 isolate hidden h-dvh flex-col overflow-y-auto bg-night px-4 py-7 lg:flex">
        {glow}
        <div className="mb-9 px-2">
          <Logo tone="light" size={38} subtitle={subtitle} />
        </div>
        {renderNav(groups, "Principal")}
        <div className="h-6 shrink-0" />
        {footer}
      </aside>

      <nav
        aria-label="Secciones"
        className="panel-tabbar fixed inset-x-0 bottom-0 z-40 flex border-t border-white/10 bg-night px-1.5 pb-[env(safe-area-inset-bottom)] lg:hidden print:hidden"
      >
        {tabs.map((item) => {
          const active = isActive(item, pathname);
          return (
            <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} className={tabClass}>
              <LinkTabFace icon={item.icon} label={item.label} active={active} count={item.count} />
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setOpenAt(pathname)}
          aria-haspopup="dialog"
          aria-expanded={open}
          className={tabClass}
        >
          <TabFace icon={Ellipsis} label="Más" active={moreActive} />
        </button>
      </nav>

      <dialog
        ref={sheet}
        aria-label="Más opciones"
        onClose={() => setOpenAt(null)}
        onClick={(e) => {
          if (e.target === sheet.current) setOpenAt(null);
        }}
        className="sheet mx-0 mt-auto mb-0 max-h-[88dvh] w-full max-w-none overflow-y-auto overscroll-contain rounded-t-[22px] bg-night p-0 text-white backdrop:bg-black/60 lg:hidden"
      >
        <div className="flex flex-col gap-5 px-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <div className="sticky top-0 z-10 flex items-center justify-between bg-night pt-4 pl-3">
            <h2 className="text-lg font-semibold">Más</h2>
            <button
              type="button"
              onClick={() => setOpenAt(null)}
              aria-label="Cerrar"
              className="rounded-full p-2.5 text-white/70 active:bg-white/10"
            >
              <X size={20} aria-hidden />
            </button>
          </div>
          {renderNav(moreGroups, "Más secciones")}
          {footer}
        </div>
      </dialog>
    </>
  );
}
