"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { reviewReceiptAction } from "@/app/actions/loyalty";
import { Button } from "@/components/ui/button";

export function ReceiptActions({ id, canRevoke }: { id: string; canRevoke: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const run = (action: "ok" | "revoke") =>
    start(async () => {
      if (action === "revoke" && !window.confirm("¿Quitar los puntos que dio este ticket?")) return;
      const r = await reviewReceiptAction(id, action);
      if (r.error) setError(r.error);
      else router.refresh();
    });
  return (
    <div className="pt-2">
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={pending} onClick={() => run("ok")}>
          Está bien
        </Button>
        {canRevoke ? (
          <Button size="sm" variant="ghost" disabled={pending} onClick={() => run("revoke")}>
            Quitar puntos
          </Button>
        ) : null}
      </div>
      {error ? <p className="mt-1 text-[13px] text-chile">{error}</p> : null}
    </div>
  );
}
