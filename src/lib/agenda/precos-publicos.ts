/**
 * Preço e duração de cada profissional por serviço, como a página de agendamento os mostra.
 * A mesma conta do banco: valor próprio do profissional quando existe, senão o do serviço.
 */
import type { carregarSupabase } from "@/integrations/supabase/client-sob-demanda";
import type { Service } from "@/integrations/supabase/types-helpers";
import { formatMoney } from "@/lib/reais";
import { textoDoPreco } from "./valor-do-servico";

/** Uma linha por profissional que faz o serviço, com ou sem valor próprio: o banco já resolveu qual vale. */
export type PrecoPublico = {
  service_id: string;
  professional_id: string;
  price: number;
  duration_minutes: number;
  preco_tipo: string;
};

/** O serviço com os valores que a tela mostra e grava. */
export type ServicoComValor = Service & {
  /** "R$ 50,00", "a partir de R$ 50,00" ou "a combinar" */
  precoEmTexto: string;
  /** "30 min" ou "30 a 45 min" (varia conforme o profissional) */
  duracaoEmTexto: string;
};

/** Teto de linhas por resposta da API do banco. */
const PAGINA = 1000;

/** Lança em falha de leitura: sem isto a página anunciaria um preço que a gravação não usa. */
export async function lerPrecosPublicos(
  supabase: Awaited<ReturnType<typeof carregarSupabase>>,
  shopId: string,
  sinal: AbortSignal,
): Promise<PrecoPublico[]> {
  const todos: PrecoPublico[] = [];
  for (;;) {
    const { data, error } = await supabase
      .rpc("list_public_booking_prices", { _shop_id: shopId })
      .range(todos.length, todos.length + PAGINA - 1)
      .abortSignal(sinal);
    if (error) throw error;
    todos.push(...data);
    if (data.length < PAGINA) return todos;
  }
}

/**
 * Com o profissional escolhido, os valores dele. Sem profissional ainda, os do serviço, e o texto
 * anuncia a faixa de quem o faz ("a partir de" o menor preço quando eles diferem).
 */
export function servicoComValor(
  servico: Service,
  precos: readonly PrecoPublico[],
  profissionalId: string | null | undefined,
): ServicoComValor {
  const doServico = precos.filter((p) => p.service_id === servico.id);
  const dele = profissionalId
    ? doServico.find((p) => p.professional_id === profissionalId)
    : undefined;
  const [primeiro] = doServico;
  if (dele || !primeiro) {
    const { price, duration_minutes, preco_tipo } = dele ?? servico;
    return {
      ...servico,
      price,
      duration_minutes,
      preco_tipo,
      precoEmTexto: textoDoPreco(price, preco_tipo),
      duracaoEmTexto: `${duration_minutes} min`,
    };
  }
  const valores = doServico.map((p) => p.price);
  const duracoes = doServico.map((p) => p.duration_minutes);
  const [menor, maior] = [Math.min(...valores), Math.max(...valores)];
  const [curta, longa] = [Math.min(...duracoes), Math.max(...duracoes)];
  const { preco_tipo } = primeiro;
  return {
    ...servico,
    preco_tipo,
    precoEmTexto:
      preco_tipo !== "a_combinar" && menor !== maior
        ? `a partir de ${formatMoney(menor)}`
        : textoDoPreco(menor, preco_tipo),
    duracaoEmTexto: curta === longa ? `${curta} min` : `${curta} a ${longa} min`,
  };
}

/** Cada profissional tem um valor próprio diferente? Só então a escolha dele mostra o preço. */
export function precoVariaPorProfissional(
  precos: readonly PrecoPublico[],
  servicoId: string,
): boolean {
  const doServico = precos.filter((p) => p.service_id === servicoId);
  return doServico.some(
    (p) => p.price !== doServico[0]!.price || p.duration_minutes !== doServico[0]!.duration_minutes,
  );
}
