"use client";

import { Camera, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** ¿Se puede usar la cámara dentro de la página? (https o localhost; en la app Android, con permiso). */
export function inPageCameraAvailable() {
  return typeof navigator !== "undefined" && !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;
}

/**
 * Cámara dentro de la página para la foto del ticket. Se usa en lugar de abrir la app de cámara
 * porque la tablet puede estar fijada en la encuesta (bloqueo de pantalla), donde Android no deja
 * abrir otras apps. Si la cámara no se puede abrir, `onUnavailable` (se usa el selector de archivos).
 */
export function TicketCamera({
  onCapture,
  onCancel,
  onUnavailable,
}: {
  onCapture: (photo: Blob) => void;
  onCancel: () => void;
  onUnavailable: (reason: string) => void;
}) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    navigator.mediaDevices
      .getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
      })
      .then(async (s) => {
        if (cancelled) return s.getTracks().forEach((t) => t.stop());
        stream.current = s;
        // Enfoque continuo si la cámara lo permite (los tickets se fotografían de cerca).
        const track = s.getVideoTracks()[0];
        try {
          const caps = (track.getCapabilities?.() ?? {}) as { focusMode?: string[] };
          if (caps.focusMode?.includes("continuous")) {
            await track.applyConstraints({ advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet] });
          }
        } catch {
          /* no soportado */
        }
        if (video.current) {
          video.current.srcObject = s;
          await video.current.play().catch(() => undefined);
          setReady(true);
        }
      })
      .catch((e: Error) => {
        if (!cancelled)
          onUnavailable(e?.name === "NotAllowedError" ? "Sin permiso para usar la cámara" : "No se pudo abrir la cámara");
      });
    return () => {
      cancelled = true;
      stream.current?.getTracks().forEach((t) => t.stop());
      stream.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const shoot = () => {
    const v = video.current;
    if (!v || !v.videoWidth || busy) return;
    setBusy(true);
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    c.toBlob(
      (b) => {
        stream.current?.getTracks().forEach((t) => t.stop());
        if (b) onCapture(b);
        else onUnavailable("No se pudo tomar la foto");
      },
      "image/jpeg",
      0.92,
    );
  };

  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-black" role="dialog" aria-modal="true" aria-label="Foto del ticket">
      <div className="relative flex-1 overflow-hidden">
        <video ref={video} playsInline muted className="h-full w-full object-contain" />
        {/* Guía: el ticket completo dentro del marco. */}
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="h-[82%] w-[46%] max-w-md rounded-2xl border-4 border-white/70 shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
        </div>
        <p className="absolute top-4 right-0 left-0 text-center text-lg font-medium text-white drop-shadow">
          {ready ? "Acomoda el ticket dentro del marco, que se vea el TOTAL" : "Abriendo la cámara…"}
        </p>
      </div>
      <div className="flex items-center justify-between gap-4 bg-black px-6 py-5">
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex h-14 items-center gap-2 rounded-full px-5 text-lg text-white/80"
        >
          <X className="h-6 w-6" /> Cancelar
        </button>
        <button
          type="button"
          onClick={shoot}
          disabled={!ready || busy}
          aria-label="Tomar foto"
          className="flex h-20 w-20 items-center justify-center rounded-full border-4 border-white bg-white/20 disabled:opacity-40"
        >
          <Camera className="h-8 w-8 text-white" />
        </button>
        <span className="w-28" />
      </div>
    </div>
  );
}
