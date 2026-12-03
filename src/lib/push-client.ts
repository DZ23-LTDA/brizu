import { logger } from "@/lib/logger";
/**
 * Web Push client helper — gerencia subscription do navegador + sincronização com backend.
 *
 * VAPID public key fica hard-coded aqui propositalmente: é uma chave pública
 * (não secreta). A private key vive só nas env vars do servidor.
 */
import { subscribePushFn, unsubscribePushFn } from "./push.functions";

// Mantém em sincronia com env var VAPID_PUBLIC_KEY do backend.
export const VAPID_PUBLIC_KEY =
  "BL4gbdRfgcI99jrCfgwy_izIW_aOwbbBXxafYnV0LLcGdUk740rgB49LtjrXHYe5oJ15r1m7gKQ9FEmBk92T37k";

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const b64 = (base64 + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

function bufferToBase64(buf: ArrayBuffer | null): string {
  if (!buf) return "";
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

export function isPushSupported(): boolean {
  if (typeof window === "undefined") return false;
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

export function getPermission(): NotificationPermission {
  if (typeof Notification === "undefined") return "default";
  return Notification.permission;
}

async function getReg(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  return (await navigator.serviceWorker.getRegistration("/")) ?? null;
}

export async function enablePush(
  shopId?: string,
): Promise<
  | { ok: true; endpoint: string }
  | { ok: false; error: "unsupported" | "denied" | "no_sw" | "subscribe_failed" | "server_error" }
> {
  if (!isPushSupported()) return { ok: false, error: "unsupported" };

  const perm = await Notification.requestPermission();
  if (perm !== "granted") return { ok: false, error: "denied" };

  const reg = await getReg();
  if (!reg) return { ok: false, error: "no_sw" };

  let sub: PushSubscription | null = null;
  try {
    sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const key = urlBase64ToUint8Array(VAPID_PUBLIC_KEY);
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: key.buffer.slice(
          key.byteOffset,
          key.byteOffset + key.byteLength,
        ) as ArrayBuffer,
      });
    }
  } catch (err) {
    logger.error("[push] subscribe falhou", err);
    return { ok: false, error: "subscribe_failed" };
  }

  const p256dh = bufferToBase64(sub.getKey("p256dh"));
  const authKey = bufferToBase64(sub.getKey("auth"));

  try {
    const res = await subscribePushFn({
      data: {
        endpoint: sub.endpoint,
        p256dh,
        auth: authKey,
        userAgent: navigator.userAgent.slice(0, 512),
        shopId,
      },
    });
    if (!res.ok) return { ok: false, error: "server_error" };
  } catch (err) {
    logger.error("[push] registro no backend falhou", err);
    return { ok: false, error: "server_error" };
  }

  return { ok: true, endpoint: sub.endpoint };
}

export async function disablePush(): Promise<{ ok: boolean }> {
  if (!isPushSupported()) return { ok: false };
  const reg = await getReg();
  if (!reg) return { ok: false };
  const sub = await reg.pushManager.getSubscription();
  if (!sub) return { ok: true };
  const endpoint = sub.endpoint;
  try {
    await sub.unsubscribe();
  } catch {
    /* ignore */
  }
  try {
    await unsubscribePushFn({ data: { endpoint } });
  } catch {
    /* ignore */
  }
  return { ok: true };
}

export async function getCurrentEndpoint(): Promise<string | null> {
  const reg = await getReg();
  if (!reg) return null;
  const sub = await reg.pushManager.getSubscription();
  return sub?.endpoint ?? null;
}
