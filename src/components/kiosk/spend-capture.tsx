"use client";

import { Camera, CheckCircle2, RefreshCw, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { formatPesos, parseAmountToCents, pointsForSpend, rateLabel, type SpendRate } from "@/lib/loyalty-rate";
import type { OcrCheck } from "@/lib/receipt-ocr";
import { inPageCameraAvailable, TicketCamera } from "./ticket-camera";
import {
  checkReading,
  type PreparedReceipt,
  prepareReceipt,
  readReceipt,
  readReceiptHarder,
  type ReceiptReading,
} from "./receipt-photo";

export type CapturedSpend = {
  amountCents: number;
  points: number;
  photo: string;
  capturedAt: string;
  ocr: { status: OcrCheck["status"]; amounts: number[]; totalGuess: number | null };
};

/**
 * Modo "confiar en el mesero": antes de entregar la tablet, el mesero escribe cuánto consumió el
 * comensal y toma la foto del ticket. La tablet revisa que la foto esté nítida y lee el ticket (OCR)
 * para confirmar que el monto aparece. Si no lo confirma, se puede mandar igual: queda "por revisar"
 * en el panel.
 */
export function SpendCapture({
  table,
  rate,
  splitAllowed = false,
  onActivity,
  onDone,
  onSkip,
}: {
  table: string | null;
  rate: SpendRate;
  /** La sucursal deja pagar la cuenta en partes: se pregunta si se paga de una vez. */
  splitAllowed?: boolean;
  onActivity: () => void;
  /** `split`: la cuenta se paga en partes (cada comensal registrará lo que pagó). */
  onDone: (spend: CapturedSpend, split: boolean) => void;
  onSkip: () => void;
}) {
  const [amountText, setAmountText] = useState("");
  const [photo, setPhoto] = useState<PreparedReceipt | null>(null);
  const [capturedAt, setCapturedAt] = useState<string | null>(null);
  const [preparing, setPreparing] = useState(false);
  const [reading, setReading] = useState<ReceiptReading | null>(null);
  const [reading2Busy, setReading2Busy] = useState(false);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);
  /** La cámara de la página falló: se usa el selector de archivos del sistema. */
  const [useFilePicker, setUseFilePicker] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const photoSeq = useRef(0);

  const amountCents = parseAmountToCents(amountText);
  const points = amountCents ? pointsForSpend(amountCents, rate) : 0;
  const check: OcrCheck | null = reading && amountCents ? checkReading(reading, amountCents) : null;
  const checking = preparing || (!!photo && !reading) || reading2Busy;

  // Si la primera lectura no encontró el monto, una segunda (alto contraste) antes de rendirse.
  useEffect(() => {
    if (!photo || !reading || reading.passes !== 1 || !amountCents || reading2Busy) return;
    if (checkReading(reading, amountCents).status === "MATCH" || (reading.failed && !reading.text)) return;
    const seq = photoSeq.current;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setReading2Busy(true);
    void readReceiptHarder(photo, reading).then((r) => {
      if (seq === photoSeq.current) setReading(r);
      setReading2Busy(false);
    });
  }, [photo, reading, amountCents, reading2Busy]);

  const onFile = async (file: Blob | undefined) => {
    onActivity();
    if (!file) return;
    const seq = ++photoSeq.current;
    setPhotoError(null);
    setPreparing(true);
    setReading(null);
    setPhoto(null);
    try {
      const p = await prepareReceipt(file);
      if (seq !== photoSeq.current) return;
      setPhoto(p);
      setCapturedAt(new Date().toISOString());
      setPreparing(false);
      const r = await readReceipt(p);
      if (seq === photoSeq.current) setReading(r);
    } catch {
      if (seq === photoSeq.current) {
        setPhotoError("No se pudo abrir la foto. Inténtalo otra vez.");
        setPreparing(false);
      }
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const takePhoto = () => {
    onActivity();
    if (!useFilePicker && inPageCameraAvailable()) setCameraOpen(true);
    else fileRef.current?.click();
  };

  const submit = (split = false) => {
    if (!amountCents || !photo || !capturedAt || checking) return;
    const c = check ?? { status: "SKIPPED" as const, amounts: [], totalGuess: null };
    onDone(
      {
        amountCents,
        points,
        photo: photo.dataUrl,
        capturedAt,
        ocr: { status: c.status, amounts: c.amounts, totalGuess: c.totalGuess },
      },
      split,
    );
  };
  const ready = !!amountCents && !!photo && !checking;

  const verified = check?.status === "MATCH" && !photo?.blurry;

  return (
    <main
      className="flex h-full flex-col items-center overflow-y-auto bg-paper px-6 py-8"
      onPointerDown={onActivity}
      onKeyDown={onActivity}
    >
      <p className="text-lg text-ink-soft">{table ? `Mesa ${table}` : "Sin mesa"}</p>
      <h1 className="mt-1 text-center font-display text-4xl font-semibold">Consumo del comensal</h1>
      <p className="mt-2 max-w-md text-center text-[17px] text-ink-soft">
        {splitAllowed ? "Escribe el total de la cuenta" : "Escribe lo que pagó"} y toma una foto nítida del ticket donde se vea el
        total. {rateLabel(rate)}.
      </p>

      <div className="mt-7 w-full max-w-md">
        <label htmlFor="spend-amount" className="mb-2 block text-[15px] font-medium text-ink-soft">
          Total del ticket
        </label>
        <div className="flex items-center rounded-2xl border-2 border-line bg-surface focus-within:border-[var(--accent,#0e8a6e)]">
          <span className="pl-5 font-display text-3xl text-ink-faint">$</span>
          <input
            id="spend-amount"
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            maxLength={12}
            value={amountText}
            onChange={(e) => {
              onActivity();
              setAmountText(e.target.value.replace(/[^\d.,]/g, ""));
            }}
            className="h-16 w-full bg-transparent px-3 font-display text-3xl tabular-nums outline-none"
          />
        </div>
        <p className="mt-2 h-6 text-[16px] text-ink-soft" aria-live="polite">
          {amountText && !amountCents
            ? "Escribe un monto válido, por ejemplo 350 o 1250.50"
            : amountCents
              ? `= ${points.toLocaleString("es-MX")} ${points === 1 ? "punto" : "puntos"}${splitAllowed ? " si la paga una sola persona" : ""}`
              : ""}
        </p>
      </div>

      {cameraOpen ? (
        <TicketCamera
          onCapture={(b) => {
            setCameraOpen(false);
            void onFile(b);
          }}
          onCancel={() => setCameraOpen(false)}
          onUnavailable={(reason) => {
            setCameraOpen(false);
            setUseFilePicker(true);
            setPhotoError(`${reason}. Vuelve a tocar el botón de la foto para elegirla de otra forma.`);
          }}
        />
      ) : null}

      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => void onFile(e.target.files?.[0])}
      />

      <div className="mt-4 w-full max-w-md">
        {photo ? (
          <div className="flex items-start gap-4 rounded-2xl border border-line bg-surface p-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.dataUrl} alt="Foto del ticket" className="h-28 w-20 shrink-0 rounded-lg object-cover" />
            <div className="min-w-0 flex-1 text-[16px]" aria-live="polite">
              <OcrStatusLine
                blurry={photo.blurry}
                checking={checking}
                check={check}
                hasAmount={!!amountCents}
                amountCents={amountCents}
                onUseTotal={(cents) => setAmountText((cents / 100).toFixed(2))}
              />
              <button
                type="button"
                onClick={takePhoto}
                className="mt-2 inline-flex items-center gap-1.5 text-[15px] font-medium text-ink underline-offset-2 hover:underline"
              >
                <RefreshCw className="h-4 w-4" /> Tomar otra foto
              </button>
            </div>
          </div>
        ) : (
          <button
            type="button"
            onClick={takePhoto}
            disabled={preparing}
            className="flex h-20 w-full items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-line bg-surface text-xl font-medium text-ink disabled:opacity-50"
          >
            <Camera className="h-7 w-7" /> {preparing ? "Procesando foto…" : "Tomar foto del ticket"}
          </button>
        )}
        {photoError ? <p className="mt-2 text-[15px] text-chile">{photoError}</p> : null}
      </div>

      <div className="mt-8 grid w-full max-w-md gap-3">
        {splitAllowed ? (
          <>
            <p className="text-center text-xl font-semibold text-ink">¿Se paga de una vez?</p>
            {ready && !verified ? (
              <p className="-mt-2 text-center text-[15px] text-ink-soft">El ticket quedará para revisión en el panel.</p>
            ) : null}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => submit(false)}
                disabled={!ready}
                className="h-20 rounded-2xl bg-basil px-3 text-lg leading-tight font-semibold text-white disabled:opacity-40"
              >
                {checking ? "Revisando…" : "Sí, paga una sola persona"}
              </button>
              <button
                type="button"
                onClick={() => submit(true)}
                disabled={!ready}
                className="h-20 rounded-2xl border-2 border-basil bg-surface px-3 text-lg leading-tight font-semibold text-ink disabled:opacity-40"
              >
                {checking ? "Revisando…" : "No, se paga en partes"}
              </button>
            </div>
          </>
        ) : (
          <button
            type="button"
            onClick={() => submit()}
            disabled={!amountCents || !photo || checking}
            className={`h-16 rounded-2xl text-xl font-semibold disabled:opacity-40 ${
              verified ? "bg-basil text-white" : "border-2 border-mustard bg-surface text-ink"
            }`}
          >
            {checking
              ? "Revisando el ticket…"
              : verified || !photo || !amountCents
                ? "Entregar al comensal"
                : "Mandar para revisión y entregar"}
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            onActivity();
            onSkip();
          }}
          className="h-14 rounded-2xl border border-line bg-surface text-lg font-medium text-ink-soft"
        >
          Sin puntos (solo la encuesta)
        </button>
      </div>
    </main>
  );
}

function OcrStatusLine({
  blurry,
  checking,
  check,
  hasAmount,
  amountCents,
  onUseTotal,
}: {
  blurry: boolean;
  checking: boolean;
  check: OcrCheck | null;
  hasAmount: boolean;
  amountCents: number | null;
  onUseTotal: (cents: number) => void;
}) {
  if (checking) return <p className="text-ink-soft">Revisando el ticket…</p>;
  if (!hasAmount) return <p className="text-ink-soft">Escribe el total para revisarlo contra la foto.</p>;
  if (blurry && check?.status !== "MATCH") {
    return (
      <p className="flex gap-2 text-ink">
        <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-mustard" />
        La foto salió borrosa. Tómala otra vez de frente, con buena luz y sin moverte.
      </p>
    );
  }
  if (!check) return null;
  if (check.status === "MATCH") {
    return (
      <p className="flex gap-2 font-medium text-basil">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0" /> El ticket coincide: {formatPesos(amountCents!)}
      </p>
    );
  }
  if (check.status === "MISMATCH") {
    return (
      <div className="text-ink">
        <p className="flex gap-2">
          <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-mustard" />
          No encontramos {formatPesos(amountCents!)} en el ticket.
        </p>
        {check.totalGuess && check.totalGuess !== amountCents ? (
          <button
            type="button"
            onClick={() => onUseTotal(check.totalGuess!)}
            className="mt-1 rounded-full border border-line px-3 py-1 text-[15px] font-medium"
          >
            El ticket dice {formatPesos(check.totalGuess)}: usar ese
          </button>
        ) : null}
      </div>
    );
  }
  if (check.status === "UNREADABLE") {
    return (
      <p className="flex gap-2 text-ink">
        <TriangleAlert className="mt-0.5 h-5 w-5 shrink-0 text-mustard" />
        No se alcanza a leer el ticket. Toma otra foto de frente, que se vea el TOTAL.
      </p>
    );
  }
  return <p className="text-ink-soft">No se pudo revisar la foto aquí; quedará para revisión.</p>;
}
