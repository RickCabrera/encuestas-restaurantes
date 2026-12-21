"use client";

import type { RunnerSurvey, SubmitPayload } from "@/components/survey/types";

export type KioskConfig = {
  device: { id: string; name: string };
  restaurant: {
    id: string;
    name: string;
    active: boolean;
    primaryColor: string;
    logoUrl: string | null;
    resetSeconds: number;
    idleSeconds: number;
    pinHash: string;
  };
  survey: RunnerSurvey | null;
  fetchedAt: string;
};

export type QueueItem = { payload: SubmitPayload; enqueuedAt: number; attempts: number };

/**
 * Cuenta que se está pagando en partes (modo mesero): el mesero capturó el total y la foto una vez y
 * cada comensal registra lo que pagó. Vive en la tablet hasta que se termina de pagar o se cierra.
 */
export type OpenBill = {
  id: string;
  table: string | null;
  totalCents: number;
  /** Lo que ya registraron los comensales que contestaron. */
  paidCents: number;
  parts: number;
  /** La foto viaja con la primera parte; después se borra de aquí. */
  photo: string | null;
  capturedAt: string;
  ocr: { status: "MATCH" | "MISMATCH" | "UNREADABLE" | "SKIPPED"; amounts: number[]; totalGuess: number | null };
  startedAt: number;
  touchedAt: number;
};

/** Una cuenta en partes que nadie toca en este tiempo se cierra sola (el turno ya pasó). */
export const OPEN_BILL_MAX_IDLE_MS = 3 * 60 * 60_000;

const K = {
  token: "kiosk:token",
  config: "kiosk:config",
  queue: "kiosk:queue",
  bill: "kiosk:bill",
};

function read<T>(key: string): T | null {
  try {
    const v = localStorage.getItem(key);
    return v ? (JSON.parse(v) as T) : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* almacenamiento lleno o bloqueado */
  }
}

export const kioskStore = {
  getToken: () => read<string>(K.token),
  setToken: (t: string | null) => write(K.token, t),
  getConfig: () => read<KioskConfig>(K.config),
  setConfig: (c: KioskConfig | null) => write(K.config, c),
  getQueue: () => read<QueueItem[]>(K.queue) ?? [],
  setQueue: (q: QueueItem[]) => write(K.queue, q),
  getBill: () => {
    const b = read<OpenBill>(K.bill);
    return b && Date.now() - b.touchedAt < OPEN_BILL_MAX_IDLE_MS && b.paidCents < b.totalCents ? b : null;
  },
  setBill: (b: OpenBill | null) => write(K.bill, b),
  clearAll: () => {
    write(K.bill, null);
    write(K.token, null);
    write(K.config, null);
    write(K.queue, null);
  },
};

/** Debe coincidir con `kioskPinHash` en src/lib/crypto.ts. */
export async function hashPin(restaurantId: string, pin: string) {
  return sha256Hex(`kiosk:${restaurantId}:${pin}`);
}

async function sha256Hex(input: string) {
  const bytes = new TextEncoder().encode(input);
  if (typeof crypto !== "undefined" && crypto.subtle) {
    const buf = await crypto.subtle.digest("SHA-256", bytes);
    return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
  }
  return sha256Fallback(bytes);
}

/** SHA-256 en JS puro para contextos sin crypto.subtle (http en red local). */
function sha256Fallback(msg: Uint8Array) {
  const K256 = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
    0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
    0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
    0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
    0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
    0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const len = msg.length;
  const padded = new Uint8Array(((len + 9 + 63) >> 6) << 6);
  padded.set(msg);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 4, len * 8);
  view.setUint32(padded.length - 8, Math.floor((len * 8) / 2 ** 32));
  const W = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(W[i - 15], 7) ^ rotr(W[i - 15], 18) ^ (W[i - 15] >>> 3);
      const s1 = rotr(W[i - 2], 17) ^ rotr(W[i - 2], 19) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + K256[i] + W[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }
  return [...H].map((x) => x.toString(16).padStart(8, "0")).join("");
}

export const __test = { sha256Fallback };
