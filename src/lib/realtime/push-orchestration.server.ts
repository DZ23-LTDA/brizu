/**
 * DZ23 Realtime Orchestration — Push Orchestration
 *
 * Device token management: tenant-scoped, user-scoped, platform-scoped.
 * (O envio do push nativo ainda não existe; ver o fim do arquivo.)
 */

import { supabaseAdmin } from "@/integrations/supabase/client.server";

// ─── Device Token Removal ───────────────────────────────────────────────────

/**
 * Desativa o token do aparelho SÓ nas linhas da própria pessoa (logout). Linhas
 * de outra pessoa com o mesmo token (tablet compartilhado) não são tocadas aqui:
 * quem as tira do aparelho é a troca de dono no registro seguinte (operação
 * atômica no banco, lote próprio) e, antes disso, o unregister() do provedor no
 * logout. Devolve se a gravação deu certo.
 */
export async function unregisterDeviceToken(token: string, userId: string): Promise<boolean> {
  const { error } = await supabaseAdmin
    .from("device_tokens")
    .update({ is_active: false, updated_at: new Date().toISOString() })
    .eq("token", token)
    .eq("user_id", userId);
  return !error;
}

// ─── Envio do push nativo ───────────────────────────────────────────────────
//
// NÃO EXISTE. Falta a metade do servidor: credencial do Firebase (FCM) e
// chave da Apple (APNs), mais o código de envio. O stub que havia aqui
// (`dispatchPushToUser`, que só lançava erro) e o montador de payload que só
// ele usava foram apagados na correção 12: nada os chamava. O push que funciona
// hoje é o Web Push, em `src/lib/push.server.ts` (`sendPushToUser`), usado pelo
// canal `push` do outbox.
//
// Quando o envio nativo for escrito: o corpo da notificação NÃO leva dado
// pessoal (nome do cliente, serviço, telefone) — só appointment_id e o tipo do
// evento, com título e texto genéricos. A notificação aparece na tela
// bloqueada e passa pelos logs do provedor.
