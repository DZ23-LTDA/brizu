/**
 * Gravação compartilhada de uma conexão WhatsApp Cloud API da loja
 * (provider "cloud_api", kind "whatsapp") em `integration_providers`.
 *
 * O bloco de upsert com concorrência otimista + tratamento de colisão de número
 * era interno a `updateMetaCredentials` (caminho BYOC: a dona cola o token). O
 * Cadastro Incorporado (Embedded Signup) grava a MESMA linha por outro caminho
 * (troca de code por token, sem a dona copiar nada), com o mesmo índice único de
 * número e a mesma corrida de duas abas. Extrair aqui mantém uma única regra de
 * gravação para os dois, sem duplicar a lógica sutil de corrida.
 *
 * Cada chamador monta os `campos` (config, segredos cifrados, posse) e passa o
 * `existing` que já leu (id, updated_at) para a concorrência otimista. Este
 * módulo não decide o que gravar: só grava com segurança e traduz a colisão de
 * número no texto certo para a tela, sem jamais revelar dados de outra loja.
 *
 * SERVER-ONLY: usa `supabaseAdmin` (service role). O chamador é responsável por
 * ter conferido que o usuário é dono da loja ANTES de montar os campos.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import {
  ehLinhaDaLojaJaCriada,
  ehNumeroDeOutraLoja,
  ondeEstaONumeroRepetido,
  textoDoNumeroRepetido,
} from "@/lib/atendimento/posse-do-numero-meta.server";

/**
 * Campos gravados na linha da conexão (colunas de integration_providers). Cada
 * caminho grava um conjunto: o BYOC guarda secret_refs.verify_token; o Embedded
 * Signup grava secret_refs vazio ({}), porque o webhook da plataforma assina com
 * o segredo institucional, não com segredo por linha.
 */
export type CamposDaConexaoMeta = Database["public"]["Tables"]["integration_providers"]["Update"];

export interface EntradaPersistir {
  shopId: string;
  /** Já aparado pelo chamador; o índice único e o webhook casam por texto exato. */
  phoneNumberId: string;
  /** A linha atual (id, updated_at) que o chamador leu; null = primeira gravação. */
  existing: { id: string; updated_at: string | null } | null;
  campos: CamposDaConexaoMeta;
}

const TENTE_DE_NOVO =
  "A conexão com a Meta mudou enquanto a conferência rodava. Nada foi gravado: tente de novo.";

/**
 * Grava (insert ou update) a linha da conexão Meta Cloud da loja.
 *
 * - update com trava otimista em `updated_at` (renovado pelo gatilho
 *   trg_integ_prov_updated): um salvar lento não desfaz uma remoção feita no
 *   meio nem sobrescreve outra aba; 0 linhas afetadas vira "tente de novo";
 * - colisão do índice único de número (23505): relê só as linhas DESTA loja e
 *   devolve o texto certo (duplo clique, outra conexão da loja, outra empresa,
 *   ou não deu para conferir), sem vazar nada de outra loja.
 *
 * Lança com a mensagem já pronta para a tela. Sucesso: { ok: true }.
 */
export async function persistirConexaoMetaCloud(
  admin: SupabaseClient<Database>,
  entrada: EntradaPersistir,
): Promise<{ ok: true }> {
  const { shopId, phoneNumberId, existing, campos } = entrada;

  let error: { code?: string; message: string } | null;
  if (existing) {
    // o `.eq("shop_id", shopId)` é defesa em profundidade: os chamadores leem o
    // `id` já escopado pela loja, mas o helper é API compartilhada e service role
    // (sem RLS) — assim um `id` de outra loja nunca sobrescreveria a conexão dela.
    const filtro = admin
      .from("integration_providers")
      .update(campos)
      .eq("id", existing.id)
      .eq("shop_id", shopId);
    const resposta = await (
      existing.updated_at === null
        ? filtro.is("updated_at", null)
        : filtro.eq("updated_at", existing.updated_at)
    ).select("id");
    error = resposta.error;
    if (!error && (resposta.data ?? []).length === 0) {
      throw new Error(TENTE_DE_NOVO);
    }
  } else {
    // shop_id/provider/kind depois do spread: garantem o não-nulo que o Insert exige
    ({ error } = await admin
      .from("integration_providers")
      .insert({ ...campos, shop_id: shopId, provider: "cloud_api", kind: "whatsapp" }));
  }

  // número repetido: relê as linhas desta loja e diz onde ele está (duplo clique,
  // outra conexão desta loja, outra empresa, ou não deu para conferir)
  if (ehNumeroDeOutraLoja(error)) {
    const onde = await ondeEstaONumeroRepetido(admin, shopId, phoneNumberId, existing?.id ?? null);
    throw new Error(textoDoNumeroRepetido(onde, TENTE_DE_NOVO));
  }
  // outra aba criou a linha da Meta desta loja enquanto a Meta respondia
  if (ehLinhaDaLojaJaCriada(error)) throw new Error(TENTE_DE_NOVO);
  if (error) throw error;

  return { ok: true };
}
