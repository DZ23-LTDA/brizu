import { supabase } from "@/integrations/supabase/client";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";

/** O que decide a regra num item de comanda. Sem `incluido_por`, ele veio do agendamento. */
export type ServicoDaComanda = {
  id: string;
  kind: string;
  service_id: string | null;
  incluido_por: string | null;
  professional_id: string | null;
};

export type ServicoSemQuemFez = {
  id: string;
  comanda_id: string;
  nome: string;
  base_centavos: number;
  /** DD/MM/AAAA no relógio da loja */
  dia: string;
};

export type Profissional = { id: string; name: string; active: boolean };

const RECUSAS: Record<string, string> = {
  COMANDA_FECHADA: "Esta comanda já não está aberta. Atualize a tela.",
  PROFISSIONAL_INVALIDO: "Este profissional não está ativo. Escolha outro.",
  ITEM_INVALIDO: "Este item não aceita dizer quem fez. Atualize a tela.",
  FORA_DA_LISTA: "Este serviço já foi resolvido ou passou de 90 dias. Atualize a tela.",
  SEM_PERCENTUAL:
    "Nada foi criado: nem o serviço nem o profissional têm percentual de comissão. Cadastre um e tente de novo.",
};

function conferirResposta(data: unknown) {
  const { ok, code } = data as { ok: boolean; code?: string };
  if (!ok) throw new ErroComMensagemPronta(RECUSAS[code ?? ""] ?? "Não foi possível registrar.");
}

/** Só o serviço que a equipe incluiu: o do agendamento já tem profissional e comissão próprios. */
export const pedeQuemFez = (item: ServicoDaComanda): boolean =>
  item.kind === "service" && !!item.incluido_por;

/** Quantos serviços incluídos ainda não dizem quem fez. */
export const quantosSemQuemFez = (itens: readonly ServicoDaComanda[]): number =>
  itens.filter((i) => pedeQuemFez(i) && !i.professional_id).length;

/** O serviço incluído que é o mesmo do agendamento: feito uma vez só, seria cobrado e comissionado duas. */
export const repeteOAgendado = (
  item: ServicoDaComanda,
  itens: readonly ServicoDaComanda[],
): boolean =>
  pedeQuemFez(item) &&
  !!item.service_id &&
  itens.some((o) => o.kind === "service" && !o.incluido_por && o.service_id === item.service_id);

export const chaveDosProfissionais = (loja: string) => ["profissionais-quem-fez", loja] as const;

/** Também os inativos: a comanda antiga ainda mostra o nome de quem fez. */
export async function lerProfissionais(loja: string): Promise<Profissional[]> {
  const { data, error } = await supabase
    .from("professionals")
    .select("id,name,active")
    .eq("shop_id", loja)
    .order("name");
  if (error) throw error;
  return data;
}

/** Comanda aberta. Nulo apaga a escolha. */
export async function marcarQuemFez(item: string, profissional: string | null): Promise<void> {
  const { data, error } = await supabase.rpc("brizu_marcar_quem_fez", {
    _item_id: item,
    _professional_id: profissional as string,
  });
  if (error) throw error;
  conferirResposta(data);
}

/** Só a dona e a sócia: serviços de comanda fechada nos últimos 90 dias, sem quem fez. */
export async function lerServicosSemQuemFez(
  loja: string,
): Promise<{ total: number; itens: ServicoSemQuemFez[] }> {
  const { data, error } = await supabase.rpc("brizu_servicos_sem_quem_fez", { _shop_id: loja });
  if (error) throw error;
  return data as unknown as { total: number; itens: ServicoSemQuemFez[] };
}

/** Cria a comissão pendente. A comanda fechada não muda. */
export async function dizerQuemFez(item: string, profissional: string): Promise<void> {
  const { data, error } = await supabase.rpc("brizu_dizer_quem_fez", {
    _item_id: item,
    _professional_id: profissional,
  });
  if (error) throw error;
  conferirResposta(data);
}
