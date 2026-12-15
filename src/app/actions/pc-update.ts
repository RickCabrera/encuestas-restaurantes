"use server";

import { revalidatePath } from "next/cache";
import { isLocalMode } from "@/lib/app-mode";
import { requireAdmin } from "@/lib/auth";
import { requestPcUpdate } from "@/lib/pc-update";

/** "Actualizar ahora" en la PC: solo el administrador. */
export async function updatePcNowAction() {
  if (!isLocalMode()) return;
  await requireAdmin();
  requestPcUpdate();
  revalidatePath("/admin", "layout");
}
