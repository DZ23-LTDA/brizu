/**
 * Quem está num aparelho a confirmar tira o número da conta antiga e começa uma vazia (migração 20261124003565, item 1.286).
 * O banco decide se pode; o código do WhatsApp só é gasto depois disso.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { recusaDoCodigo } from "@/lib/conta/codigo-do-whatsapp.server";
import {
  abrirContaDoNumero,
  LIMITE_DE_TROCAS,
  type Entrada,
} from "@/lib/conta/entrada-whatsapp.server";
import { logger } from "@/lib/infra/logger";
import { sendPushBatch, sendPushToUser, type PushSubscriptionRow } from "@/lib/infra/push.server";

/** O que acontece com o que a pessoa marcou neste aparelho. */
export type Horarios = "nenhum" | "vao" | "ficam";
type Troca =
  | { ok: true; telefone: string; horarios: Horarios; avisar: PushSubscriptionRow[] }
  | { ok: false; error: string };

const FALHA = { ok: false, error: "Não foi possível agora. Tente de novo." } as const;

/** Sem o número provado pelo código, só confere. */
async function trocar(conta: string, sessao: string, provado?: string): Promise<Troca> {
  const { data, error } = await supabaseAdmin.rpc("brizu_comecar_conta_nova", {
    _user_id: conta,
    _sessao: sessao,
    _provado: provado,
  });
  if (error) {
    logger.error("[conta nova] o banco recusou", { codigo: error.code });
    return FALHA;
  }
  const r = data as unknown as {
    situacao: string;
    telefone?: string;
    horarios?: Horarios;
    avisar?: PushSubscriptionRow[];
  };
  if (r.situacao === "limite") return { ok: false, error: LIMITE_DE_TROCAS };
  if (!r.telefone || !r.horarios) {
    return {
      ok: false,
      error: "Esta conta mudou, ou este aparelho já foi confirmado. Abra o Perfil de novo.",
    };
  }
  return { ok: true, telefone: r.telefone, horarios: r.horarios, avisar: r.avisar ?? [] };
}

export const conferirContaNova = (conta: string, sessao: string) => trocar(conta, sessao);

export async function comecar(conta: string, sessao: string, codigo: string): Promise<Entrada> {
  const pode = await trocar(conta, sessao);
  if (!pode.ok) return pode;
  const recusa = await recusaDoCodigo(pode.telefone, codigo);
  if (recusa) return { ok: false, error: recusa };
  const feito = await trocar(conta, sessao, pode.telefone);
  if (!feito.ok) return feito;

  await avisarContaAntiga(conta, feito.avisar);
  const entrada = await abrirContaDoNumero(feito.telefone);
  // o número já saiu: a próxima entrada por ele termina a troca
  return entrada.ok
    ? entrada
    : {
        ok: false,
        code: "ENTRE_DE_NOVO",
        error: "Falta pouco: entre de novo pelo WhatsApp para abrir a sua conta nova.",
      };
}

/** Quem ficou na conta antiga lê nos aparelhos dela, e também nos que o banco acabou de desligar. Falha aqui não desfaz a troca. */
async function avisarContaAntiga(conta: string, desligadas: PushSubscriptionRow[]): Promise<void> {
  const recado = {
    title: "O seu WhatsApp saiu da conta",
    body: "Alguém entrou com o seu número e começou uma conta nova. Abra o Brizu e cadastre e-mail e senha para não perder a sua.",
    url: "/app/perfil" as const,
  };
  const envios = await Promise.allSettled([
    sendPushToUser(conta, recado),
    sendPushBatch(desligadas, recado),
  ]);
  for (const e of envios)
    if (e.status === "rejected")
      logger.error("[conta nova] aviso no aparelho falhou", { erro: (e.reason as Error).name });
}
