import { describe, expect, it } from "vitest";
import { amountsInLine, checkReceiptText, sharpness } from "@/lib/receipt-ocr";

const TICKET = `RESTAURANTE CASA JAROCHA
FOLIO: 004521 MESA: 15
21/12/2026 14:35
2 TACOS PASTOR $120.00
1 PESCADO VERACRUZ $385.50
SUBTOTAL $650.43
IVA 16% $109.07
TOTAL $759.50
EFECTIVO $800.00
CAMBIO $ 40.50`;

describe("revisión del ticket por OCR", () => {
  it("encuentra el monto en el renglón del total", () => {
    const r = checkReceiptText(TICKET, 75_950);
    expect(r.status).toBe("MATCH");
    expect(r.onTotalLine).toBe(true);
    expect(r.totalGuess).toBe(75_950);
  });
  it("marca cuando el monto capturado no aparece y sugiere el total", () => {
    const r = checkReceiptText(TICKET, 95_000);
    expect(r.status).toBe("MISMATCH");
    expect(r.totalGuess).toBe(75_950);
  });
  it("el total no se confunde con el subtotal, el IVA o el efectivo", () => {
    expect(checkReceiptText(TICKET, 1).totalGuess).toBe(75_950);
  });
  it("sin montos legibles es UNREADABLE", () => {
    expect(checkReceiptText("~~ ## ..\n", 10_000).status).toBe("UNREADABLE");
  });
  it("tolera confusiones típicas del OCR (O por 0, S por 5, comas)", () => {
    expect(amountsInLine("TOTAL $1,2S4.5O")).toEqual([125_450]);
    expect(amountsInLine("TOTAL 350,00")).toEqual([35_000]);
    expect(amountsInLine("TOTAL $ 1 234.50")).toEqual([123_450]);
    expect(checkReceiptText("TOTAL\n$ 350.00", 35_000).onTotalLine).toBe(true);
  });
  it("no toma folios ni fechas como dinero", () => {
    expect(amountsInLine("FOLIO 004521 MESA 15 21/12/2026")).toEqual([]);
  });
  it("una imagen con bordes es más nítida que una lisa", () => {
    const w = 20;
    const flat = new Uint8Array(w * w).fill(128);
    const edges = new Uint8Array(w * w).map((_, i) => ((i % w) % 2 ? 255 : 0));
    expect(sharpness(edges, w, w)).toBeGreaterThan(sharpness(flat, w, w));
    expect(sharpness(flat, w, w)).toBe(0);
  });
});

describe("dos lecturas del mismo ticket", () => {
  it("si discrepan, el total sugerido es el de la primera lectura", () => {
    const r = checkReceiptText("TOTAL $759.50\nTOTAL $759.56", 95_000);
    expect(r.totalGuess).toBe(75_950);
  });
});
