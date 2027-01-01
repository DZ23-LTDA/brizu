import { supabase } from "@/integrations/supabase/client";

type CodigoDaRecusa =
  | "SEM_SESSAO"
  | "NAO_ENCONTRADO"
  | "MOTIVO_OBRIGATORIO"
  | "LOJA_SOMENTE_LEITURA"
  | "NAO_CONCLUIDO"
  | "FORA_DO_PRAZO"
  | "COMANDA_FECHADA"
  | "JA_DEVOLVIDO"
  | "COMISSAO_PAGA"
  | "FALE_COM_A_DONA"
  | "PONTOS_USADOS";

export type RecusaDoDesfazer = { ok: false; code: CodigoDaRecusa; dona?: boolean };

/** O que volta ao desfazer: a tela lista antes de pedir o motivo. */
export type PreviaDoDesfazer = {
  ok: true;
  receita: boolean;
  pontos: boolean;
  material: boolean;
  pacote: boolean;
  pesquisa_enviada: boolean;
};

type ConclusaoDesfeita = { ok: true; ja_desfeita: boolean; status: string };

/** O tamanho mínimo do motivo; o banco exige o mesmo. */
export const MOTIVO_MINIMO = 3;

export async function verDesfazerConclusao(
  atendimento: string,
): Promise<PreviaDoDesfazer | RecusaDoDesfazer> {
  const { data, error } = await supabase.rpc("brizu_ver_desfazer_conclusao", {
    _appointment_id: atendimento,
  });
  if (error) throw error;
  return data as unknown as PreviaDoDesfazer | RecusaDoDesfazer;
}

export async function desfazerConclusao(
  atendimento: string,
  motivo: string,
): Promise<ConclusaoDesfeita | RecusaDoDesfazer> {
  const { data, error } = await supabase.rpc("brizu_desfazer_conclusao", {
    _appointment_id: atendimento,
    _motivo: motivo,
  });
  if (error) throw error;
  return data as unknown as ConclusaoDesfeita | RecusaDoDesfazer;
}

/** Por que não dá, e o que fazer no lugar. */
export function textoDaRecusa({ code, dona }: RecusaDoDesfazer): string {
  switch (code) {
    case "NAO_ENCONTRADO":
      return "Só a dona, a sócia ou a gerência pode desfazer uma conclusão.";
    case "MOTIVO_OBRIGATORIO":
      return "Escreva o motivo para desfazer a conclusão.";
    case "LOJA_SOMENTE_LEITURA":
      return "O estabelecimento está suspenso. Não dá para desfazer agora.";
    case "NAO_CONCLUIDO":
      return "Este atendimento não está mais concluído. Atualize a agenda.";
    case "FORA_DO_PRAZO":
      return dona
        ? "Só dá para desfazer no dia em que foi concluído, ou até 3 horas depois. Corrija a comissão em Comissões e o valor no Financeiro."
        : "Só dá para desfazer no dia em que foi concluído, ou até 3 horas depois. Fale com a dona ou a sócia.";
    case "COMANDA_FECHADA":
      return dona
        ? "A comanda já foi fechada. Para devolver o dinheiro ao cliente, use Devolver na comanda."
        : "A comanda já foi fechada. Fale com a dona ou a sócia: só elas devolvem o dinheiro ao cliente.";
    case "JA_DEVOLVIDO":
      return "Já houve devolução ou contestação do pagamento deste atendimento.";
    case "COMISSAO_PAGA":
      return "A comissão deste atendimento já foi paga. Corrija em Comissões.";
    case "FALE_COM_A_DONA":
      return "Este atendimento não pode mais ser desfeito por aqui. Fale com a dona ou a sócia.";
    case "PONTOS_USADOS":
      return dona
        ? "O cliente já usou os pontos deste atendimento. Desfazer deixaria o saldo dele negativo."
        : "O cliente já usou os pontos deste atendimento. Fale com a dona ou a sócia.";
    case "SEM_SESSAO":
      return "Sua sessão expirou. Entre de novo.";
    default:
      return "Não foi possível desfazer a conclusão.";
  }
}

/** As linhas de "o que volta", na ordem em que a pessoa procura. */
export function oQueVolta(previa: PreviaDoDesfazer): string[] {
  return [
    previa.receita && "A receita sai do Financeiro.",
    "A comissão por pagar é cancelada.",
    previa.pontos && "Os pontos e o cashback saem do saldo do cliente.",
    previa.material && "O material usado volta ao estoque.",
    previa.pacote && "A sessão do pacote deixa de contar como feita e continua reservada.",
  ].filter((linha): linha is string => typeof linha === "string");
}

export function textoDoSucesso({ ja_desfeita, status }: ConclusaoDesfeita): string {
  if (ja_desfeita) return "Esta conclusão já tinha sido desfeita.";
  return `Conclusão desfeita. O atendimento voltou para ${status === "pending" ? "pendente" : "confirmado"}.`;
}
