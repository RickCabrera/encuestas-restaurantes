/** Ajustes de los adornos navideños para esta app (ver ./Navidad.tsx). Sólo afectan a los adornos. */
export interface ConfigNavidad {
  /** Prefijo de lo que se guarda en este aparato (nieve prendida, entrada ya vista). */
  clave: string;
  /** El nombre de la app en dos partes: la segunda sale en el color de acento en la entrada. */
  nombre: readonly [string, string];
  lema: string;
  /** La palabra secreta que abre la terminal (escrita fuera de un campo). */
  palabra: string;
  terminal: readonly string[];
  /** Colores de la marca para la entrada y los avisos (los mismos que ya usa la app). */
  fondo: string;
  acento: string;
  logoIntro: string | null;
  /** Selectores CSS de los logos que llevan gorro de Santa. */
  logos: string;
  intro?: boolean;
  guirnalda?: boolean;
}

export const NAVIDAD: ConfigNavidad = {
  clave: "cuentanos.navidad",
  nombre: ["Cuén", "tanos"],
  lema: "Encuestas de experiencia",
  palabra: "cuentanos",
  terminal: [
    "  tablets ........... en línea",
    "  encuestas ......... llegando",
    "  estrellas ......... 5 de 5",
    "  bugs .............. 0 (que sepamos)",
    "  ánimo ............. 100 %",
  ],
  fondo: "#06372c",
  acento: "var(--color-basil, #0e8a6e)",
  logoIntro: "/icon",
  logos: ".rounded-\\[30\\%\\]",
};
