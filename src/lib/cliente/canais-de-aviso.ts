/**
 * Onde o cliente quer receber os lembretes (R62, migração 20261124003275).
 *
 * Três canais (WhatsApp, aviso no navegador e e-mail). Sem escolha vale o padrão: WhatsApp ligado, e os
 * outros dois só entram quando o WhatsApp não puder entregar. "Sempre" liga o canal além do padrão;
 * "nunca" o desliga, inclusive como reserva. A escolha é da conta e vale em todos os estabelecimentos.
 *
 * As duas funções são do banco, com posse pela conta logada (nunca a tabela, que ninguém da API abre).
 */
import { supabase } from "@/integrations/supabase/client";

export type CanalDeAviso = "whatsapp" | "push" | "email";
export type EscolhaDoCanal = "padrao" | "sempre" | "nunca";

export const CANAIS_DE_AVISO: readonly CanalDeAviso[] = ["whatsapp", "push", "email"];

export type CanaisDeAviso = {
  whatsapp: EscolhaDoCanal;
  push: EscolhaDoCanal;
  email: EscolhaDoCanal;
};

export type LeituraDosCanais = { ok: true; canais: CanaisDeAviso } | { ok: false };

const ESCOLHAS: readonly string[] = ["padrao", "sempre", "nunca"];

function ehEscolha(v: unknown): v is EscolhaDoCanal {
  return typeof v === "string" && ESCOLHAS.includes(v);
}

/** Lê o que o banco devolveu; forma inesperada vira null (quem chama trata como falha, nunca como "tudo padrão"). */
export function lerCanaisDoBanco(data: unknown): CanaisDeAviso | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const j = data as Record<string, unknown>;
  if (!ehEscolha(j.whatsapp) || !ehEscolha(j.push) || !ehEscolha(j.email)) return null;
  return { whatsapp: j.whatsapp, push: j.push, email: j.email };
}

type RespostaDoBanco = { data: unknown; error: unknown };

function lerResposta({ data, error }: RespostaDoBanco): LeituraDosCanais {
  if (error) return { ok: false };
  const canais = lerCanaisDoBanco(data);
  return canais ? { ok: true, canais } : { ok: false };
}

/** A escolha atual da conta logada. */
export async function lerCanaisDeAviso(): Promise<LeituraDosCanais> {
  try {
    return lerResposta(await supabase.rpc("brizu_meus_canais_de_aviso"));
  } catch {
    return { ok: false };
  }
}

/** Grava a escolha de um canal da conta e devolve o estado novo. */
export async function definirCanalDeAviso(
  canal: CanalDeAviso,
  escolha: EscolhaDoCanal,
): Promise<LeituraDosCanais> {
  try {
    return lerResposta(
      await supabase.rpc("brizu_definir_canal_de_aviso", { _canal: canal, _modo: escolha }),
    );
  } catch {
    return { ok: false };
  }
}

/** Os três em "nunca": a pessoa não receberá lembrete nenhum. A tela avisa antes de gravar. */
export function semNenhumLembrete(canais: CanaisDeAviso): boolean {
  return canais.whatsapp === "nunca" && canais.push === "nunca" && canais.email === "nunca";
}
