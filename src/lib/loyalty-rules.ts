import { type EarnMode, formatPesos, rateLabel } from "./loyalty-rate";

/**
 * "Reglas del juego" del programa de puntos de una sucursal: cómo se ganan, cuándo vencen, qué se
 * canjea, las reglas propias que agregó el equipo de Cuéntanos y qué se hace con los datos. Las
 * usan la página pública /r/[slug]/reglas, la pantalla del celular en la encuesta y la respuesta de
 * WhatsApp. Puro: sin base de datos, para poder probarlo.
 */
export type RulesInput = {
  restaurantName: string;
  mode: EarnMode;
  fixedPoints: number;
  spend: { pesos: number; points: number };
  basis: "SPEND" | "PERSONS";
  personPoints: number;
  personProduct: string | null;
  nightFromHour: number | null;
  nightEarnPercent: number;
  nightRedeemPercent: number;
  earnsPerDay: number;
  expiryMonths: number;
  splitBills: boolean;
  rewards: { name: string; pointsCost: number }[];
  /** Reglas propias, una por renglón. */
  extra: string | null;
};

export type LoyaltyRules = { title: string; rules: string[]; privacy: string[] };

const n = (v: number) => v.toLocaleString("es-MX");
const pts = (v: number) => `${n(v)} ${v === 1 ? "punto" : "puntos"}`;
const hour = (h: number) => (h === 12 ? "las 12 del día" : h < 12 ? `las ${h} de la mañana` : `las ${h - 12} de la tarde`);
const nightLabel = (h: number) => (h >= 19 ? `las ${h - 12} de la noche` : hour(h));

/** "medio punto", "un cuarto de punto", "el 70 % de los puntos". */
function share(percent: number, personPoints: number) {
  const tenths = (personPoints * percent) / 10;
  if (personPoints === 1 && percent === 50) return "medio punto";
  if (Number.isInteger(tenths / 10)) return pts(tenths / 10);
  return `${(tenths / 10).toLocaleString("es-MX", { maximumFractionDigits: 1 })} puntos`;
}

export function buildLoyaltyRules(p: RulesInput): LoyaltyRules {
  const rules: string[] = [];
  const product = p.personProduct?.trim() ? p.personProduct.trim().toLowerCase() : null;

  if (p.mode === "FIXED") {
    rules.push(`Ganas ${pts(p.fixedPoints)} cada vez que contestas la encuesta y dejas tu celular.`);
  } else if (p.mode === "WAITER") {
    rules.push(
      `Ganas puntos por tu consumo: ${rateLabel(p.spend).toLowerCase()}. El mesero registra el total de tu ticket en la tablet.`,
    );
    if (p.splitBills) rules.push("Si la cuenta se divide, cada quien gana puntos por lo que pagó.");
    rules.push("Los puntos por consumo solo se ganan en la tablet del restaurante.");
  } else if (p.basis === "PERSONS") {
    rules.push(
      `Ganas ${pts(p.personPoints)} por cada persona de tu mesa${product ? ` (cada ${product} que se cobra cuenta como una persona)` : ""}. Se suman cuando se cobra la cuenta.`,
    );
    rules.push("Los puntos de la mesa son para quien deja su celular primero.");
    if (product)
      rules.push(
        `Si un ${product} se cobra en $0 (por ejemplo, el del cumpleañero), no suma puntos: no aplica con otras promociones.`,
      );
    if (p.nightFromHour !== null && p.nightEarnPercent < 100)
      rules.push(`Desde ${nightLabel(p.nightFromHour)}, cada persona da ${share(p.nightEarnPercent, p.personPoints)}.`);
  } else {
    rules.push(
      `Ganas puntos por tu consumo según tu cuenta: ${rateLabel(p.spend).toLowerCase()}. Se suman cuando se cobra la cuenta.`,
    );
    rules.push("Si la cuenta se reparte entre varias personas, cada una gana por su parte.");
  }
  if (p.nightFromHour !== null && p.nightRedeemPercent < 100) {
    const veces = Math.round(100 / p.nightRedeemPercent);
    rules.push(
      p.nightRedeemPercent === 50
        ? `Desde ${nightLabel(p.nightFromHour)}, al canjear, cada punto vale la mitad: los premios cuestan el doble de puntos.`
        : `Desde ${nightLabel(p.nightFromHour)}, al canjear, cada punto vale el ${p.nightRedeemPercent} %: los premios cuestan unas ${veces} veces más puntos.`,
    );
  }
  rules.push(
    p.earnsPerDay <= 1
      ? "Puedes ganar puntos una vez al día en cada sucursal."
      : `Puedes ganar puntos hasta ${p.earnsPerDay} veces al día en cada sucursal.`,
  );
  if (p.expiryMonths > 0)
    rules.push(`Tus puntos vencen a ${p.expiryMonths === 1 ? "1 mes" : `los ${p.expiryMonths} meses`} de haberlos ganado.`);
  for (const r of p.rewards) rules.push(`Premio: ${r.name}, por ${pts(r.pointsCost)}.`);
  rules.push("Para canjear, el personal te pide confirmar con un mensaje de WhatsApp desde tu celular.");
  for (const line of (p.extra ?? "").split(/\r?\n/)) {
    const t = line.replace(/^[\s•*-]+/, "").trim();
    if (t) rules.push(t.endsWith(".") ? t : `${t}.`);
  }
  rules.push("El programa de puntos puede cambiar sin previo aviso. Los puntos no son canjeables por dinero.");

  const privacy = [
    `Para el programa de puntos de ${p.restaurantName} solo guardamos tu número de celular y los puntos que ganas y canjeas (fecha, sucursal, mesa y la cuenta o encuesta que los generó).`,
    "Los usamos únicamente para llevar tu saldo, confirmar por WhatsApp que el celular es tuyo y que el personal pueda entregarte tus premios.",
    "No te enviamos publicidad ni compartimos tu número con terceros. Tus respuestas a la encuesta solo sirven para mejorar el servicio.",
    "Dejar tu celular es opcional: puedes contestar la encuesta sin él. Para consultar, corregir o borrar tus datos (derechos ARCO), pídelo en el restaurante.",
  ];
  return { title: `Reglas del juego · ${p.restaurantName}`, rules, privacy };
}

export { formatPesos };
