/**
 * Lista de espera do lado do cliente (20261124003590): pedir aviso num dia cheio, ver os próprios pedidos e sair. A regra é do
 * banco; aqui ficam as chamadas e o texto de cada recusa. O cliente do Supabase vem sob demanda: a página pública não o carrega.
 */
import { z } from "zod";
import { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";

export type PedidoDeAviso = {
  shopId: string;
  /** AAAA-MM-DD, no calendário do estabelecimento */
  dia: string;
  servicoId: string;
  /** nulo = qualquer profissional */
  profissionalId: string | null;
};

export type RespostaDoPedido =
  | { tipo: "na_lista" }
  | { tipo: "confirmar_telefone" }
  | { tipo: "recusado"; mensagem: string };

const FALHA = "Não foi possível entrar na lista agora. Tente de novo.";
const RECUSAS: Record<string, string> = {
  indisponivel: "Este estabelecimento não está avisando de vagas no momento.",
  dia_fora: "Este dia não aceita mais pedidos de aviso. Escolha outro.",
  oferta_mudou: "O serviço ou o profissional mudou. Atualize a página e escolha de novo.",
  limite:
    "Você já tem o máximo de pedidos de aviso neste estabelecimento. Saia de um deles em Minha conta.",
  fale_com_o_estabelecimento: "Para entrar na lista, fale direto com o estabelecimento.",
};

const resposta = z.object({ ok: z.boolean(), code: z.string().optional() });

export async function filaDisponivel(shopId: string): Promise<boolean> {
  const supabase = await carregarSupabase();
  const { data, error } = await supabase.rpc("brizu_fila_disponivel", { _shop_id: shopId });
  if (error) throw error;
  return data === true;
}

export async function entrarNaFila(pedido: PedidoDeAviso): Promise<RespostaDoPedido> {
  const supabase = await carregarSupabase();
  const { data, error } = await supabase.rpc("brizu_entrar_na_fila", {
    _shop_id: pedido.shopId,
    _dia: pedido.dia,
    _service_id: pedido.servicoId,
    _professional_id: pedido.profissionalId ?? undefined,
  });
  if (error) throw error;
  const { ok, code } = resposta.parse(data);
  if (ok) return { tipo: "na_lista" };
  if (code === "telefone_sem_confirmar") return { tipo: "confirmar_telefone" };
  return { tipo: "recusado", mensagem: RECUSAS[code ?? ""] ?? FALHA };
}

const espera = z.object({
  id: z.string(),
  dia: z.string(),
  estabelecimento: z.string(),
  slug: z.string(),
  servico: z.string().nullable(),
  profissional: z.string().nullable(),
  avisada: z.boolean(),
});
export type Espera = z.infer<typeof espera>;

export async function minhasEsperas(): Promise<Espera[]> {
  const supabase = await carregarSupabase();
  const { data, error } = await supabase.rpc("brizu_minhas_esperas");
  if (error) throw error;
  return z.array(espera).parse(data);
}

/** Pedido que já não existe conta como saída: a pessoa queria sair, e está fora. */
export async function sairDaFila(id: string): Promise<void> {
  const supabase = await carregarSupabase();
  const { error } = await supabase.rpc("brizu_sair_da_fila", { _id: id });
  if (error) throw error;
}
