import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";

/**
 * Quem pode conectar, desconectar, sincronizar e ler o Google Agenda de um
 * profissional: o PRÓPRIO profissional (professionals.user_id) ou o dono/admin
 * da loja dele (`is_shop_owner`, a mesma régua de quem escreve em
 * professional_services). Gerente, recepção e colega, NÃO: conectar leva os
 * eventos, com nome e telefone dos clientes, para a conta Google pessoal de
 * quem conecta. É saída de dado para fora do Brizu, e fica com quem responde
 * pela loja ou com o dono da agenda (decisão do orquestrador, 23/12).
 *
 * A regra mora SÓ aqui: as rotas de API, as funções do servidor e os dois
 * retornos do Google chamam esta função (duas cópias foi como o buraco ficou
 * escondido). Com o client do usuário, a leitura passa pela RLS; no retorno do
 * Google, com o do servidor. Erro de banco = negado (falha fechada).
 */
export type DecisaoConectarGoogle =
  | { ok: true; profissional: { id: string; shop_id: string; user_id: string | null } }
  | { ok: false; motivo: "nao_encontrado" | "proibido" }
  | { ok: false; motivo: "erro"; codigo: string };

export async function podeConectarGoogleDoProfissional(
  cliente: SupabaseClient<Database>,
  usuarioId: string,
  profissionalId: string,
): Promise<DecisaoConectarGoogle> {
  const { data: profissional, error } = await cliente
    .from("professionals")
    .select("id, shop_id, user_id")
    .eq("id", profissionalId)
    .maybeSingle();
  if (error) return { ok: false, motivo: "erro", codigo: error.code ?? "desconhecido" };
  if (!profissional) return { ok: false, motivo: "nao_encontrado" };
  if (profissional.user_id === usuarioId) return { ok: true, profissional };
  const { data: dono, error: erroDono } = await cliente.rpc("is_shop_owner", {
    _shop_id: profissional.shop_id,
    _user_id: usuarioId,
  });
  if (erroDono) return { ok: false, motivo: "erro", codigo: erroDono.code ?? "desconhecido" };
  return dono === true ? { ok: true, profissional } : { ok: false, motivo: "proibido" };
}
