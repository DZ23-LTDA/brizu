/**
 * Registro de push nativo (Capacitor → FCM/APNs).
 *
 * POR QUE ESTE ARQUIVO EXISTE: `@capacitor/push-notifications` estava instalado,
 * a tabela `device_tokens` existia, o endpoint `POST /api/push/register-token`
 * estava implementado e autenticado — e NADA no app chamava esse endpoint. O
 * único uso do plugin em todo o código era `unregister()` no logout. Resultado:
 * `device_tokens` nunca recebia uma linha, e o subsistema inteiro de push
 * nativo era decoração.
 *
 * O QUE AINDA FALTA (não é código, é credencial): o ENVIO. Ver
 * `dispatchPushToUser` em `src/lib/realtime/push-orchestration.server.ts` —
 * FCM e APNs precisam de credencial do Firebase e da Apple. Este arquivo fecha a
 * metade do cliente: com ele, os tokens passam a existir de verdade e o envio
 * fica bloqueado só pela credencial.
 *
 * Na web tudo aqui é no-op: o push do navegador é outro caminho
 * (`src/lib/push-client.ts` → `push_subscriptions` → `web-push`).
 */
import { platform } from "@/lib/secure-storage";

type RegistroResultado =
  | { ok: true; token: string }
  | { ok: false; motivo: "web" | "permissao_negada" | "sem_token" | "falha_no_servidor" };

let registrado = false;

/**
 * Pede permissão, registra no serviço da plataforma e envia o token ao servidor.
 *
 * `shopId` é obrigatório porque `device_tokens.tenant_id` é NOT NULL e a policy
 * (migration 236) exige que o chamador tenha vínculo real com a loja — token
 * com tenant forjado é recusado pelo banco.
 */
export async function registrarPushNativo(
  shopId: string,
  accessToken: string,
): Promise<RegistroResultado> {
  if ((await platform()) === "web") return { ok: false, motivo: "web" };
  if (registrado) return { ok: false, motivo: "sem_token" };

  const { PushNotifications } = await import("@capacitor/push-notifications");

  const permissao = await PushNotifications.checkPermissions();
  const concedida =
    permissao.receive === "granted"
      ? true
      : (await PushNotifications.requestPermissions()).receive === "granted";

  if (!concedida) return { ok: false, motivo: "permissao_negada" };

  // O token não volta da chamada: chega pelo listener. Por isso a promessa.
  const token = await new Promise<string | null>((resolve) => {
    const timeout = setTimeout(() => resolve(null), 15000);

    void PushNotifications.addListener("registration", (t) => {
      clearTimeout(timeout);
      resolve(t.value);
    });
    void PushNotifications.addListener("registrationError", () => {
      clearTimeout(timeout);
      resolve(null);
    });
    void PushNotifications.register();
  });

  if (!token) return { ok: false, motivo: "sem_token" };

  const plataforma = (await platform()) === "ios" ? "ios" : "android";
  const resposta = await fetch("/api/push/register-token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({ token, platform: plataforma, shop_id: shopId }),
  }).catch(() => null);

  if (!resposta?.ok) return { ok: false, motivo: "falha_no_servidor" };

  registrado = true;
  return { ok: true, token };
}

/** Chamado no logout: o próximo usuário do aparelho não herda o registro. */
export function marcarPushNativoComoNaoRegistrado(): void {
  registrado = false;
}
