/*
 * Copia a public/ocr/ lo que necesita el OCR del ticket en la tablet (tesseract.js): el worker, el
 * motor (WebAssembly) y el idioma. Se sirven desde el mismo servidor para que funcione en la red
 * local (versión de PC) y sin depender de un CDN. Corre antes de `next build` y `next dev`.
 */
import { copyFileSync, mkdirSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const out = join(process.cwd(), "public", "ocr");
mkdirSync(join(out, "core"), { recursive: true });
mkdirSync(join(out, "lang"), { recursive: true });

const tess = dirname(require.resolve("tesseract.js/package.json"));
copyFileSync(join(tess, "dist", "worker.min.js"), join(out, "worker.min.js"));

const core = dirname(require.resolve("tesseract.js-core/package.json"));
// Solo el motor LSTM (el que usa el modo por omisión) en sus tres variantes; el navegador elige.
for (const f of readdirSync(core)) {
  if (/^tesseract-core(-simd|-relaxedsimd)?-lstm\.wasm\.js$/.test(f)) copyFileSync(join(core, f), join(out, "core", f));
}

const eng = dirname(require.resolve("@tesseract.js-data/eng/package.json"));
copyFileSync(join(eng, "4.0.0_best_int", "eng.traineddata.gz"), join(out, "lang", "eng.traineddata.gz"));
console.log("OCR del ticket: archivos copiados a public/ocr");
