import { DOLAR_DA_CONTA, PRECOS_DE_IA, type PrecoDeIa } from "@/data/precos-de-ia";
import { priceFor } from "@/data/stripe-catalog";
import type { Database } from "@/integrations/supabase/types";

/**
 * Quando a super administração é avisada do gasto de um estabelecimento com IA: 30% do que ele paga no mês pede atenção;
 * 100% é prejuízo. Quem não paga (teste, cortesia) entra em atenção no mesmo valor em reais do plano de entrada.
 * A tela mostra esta regra e o aviso usa a mesma.
 */
export const REGRA_DO_GASTO = { atencao: 0.3, prejuizo: 1 } as const;
export const ATENCAO_SEM_MENSALIDADE_CENTAVOS = Math.round(
  priceFor("starter", "monthly").amountCents * REGRA_DO_GASTO.atencao,
);

/** A limpeza diária guarda 13 meses: o mais antigo que ainda está inteiro é o mesmo mês do ano passado. */
export const mesMaisAntigo = (atual: string): string =>
  `${Number(atual.slice(0, 4)) - 1}${atual.slice(4)}`;

export type NivelDoGasto = "normal" | "atencao" | "prejuizo";

/** `centavos` nulo: a plataforma ainda não cadastrou a tarifa, e o WhatsApp fica fora da conta. */
export type GastoDeWhatsapp = { mensagens: number; centavos: number | null };

export function gastoDeWhatsapp(
  mensagens: number,
  centavosPorMensagem: number | null,
): GastoDeWhatsapp {
  return {
    mensagens,
    centavos: centavosPorMensagem === null ? null : Math.round(mensagens * centavosPorMensagem),
  };
}

export function nivelDoGasto(gastoCentavos: number, pagaCentavos: number): NivelDoGasto {
  if (pagaCentavos <= 0)
    return gastoCentavos >= ATENCAO_SEM_MENSALIDADE_CENTAVOS ? "atencao" : "normal";
  if (gastoCentavos >= pagaCentavos * REGRA_DO_GASTO.prejuizo) return "prejuizo";
  return gastoCentavos >= pagaCentavos * REGRA_DO_GASTO.atencao ? "atencao" : "normal";
}

type Uso = Database["public"]["Functions"]["brizu_plataforma_uso_de_ia"]["Returns"][number];
/** O banco devolve nulo onde não há provedor nem modelo (uso que não pôde ser gravado). */
export type LinhaDeUso = Omit<Uso, "provider" | "model" | "shop_id"> & {
  provider: string | null;
  model: string | null;
  shop_id: string | null;
};

/** Motor no servidor da plataforma: não há conta por uso. */
const PROPRIOS = new Set(["ollama", "local"]);

function precoNoMes(provedor: string, modelo: string, mes: string): PrecoDeIa | null {
  const precos = PRECOS_DE_IA[`${provedor}:${modelo}`]?.precos ?? [];
  return precos.filter((p) => !p.desde || p.desde <= `${mes}-01`).at(-1) ?? null;
}

export type GastoDeIa = {
  /** o que dá para calcular; com `parcial`, o gasto é pelo menos este */
  centavos: number;
  parcial: boolean;
  /** modelos cobrados sem preço na lista */
  semPreco: string[];
  /** chamadas em que o provedor não informou o consumo */
  semMedida: number;
  /** marcas de uso que o servidor não conseguiu gravar, uma por hora: pode ter sido mais de um */
  perdidos: number;
  /** chamadas atendidas pelo servidor próprio, sem custo por uso */
  proprias: number;
  chamadas: number;
};

/** Gasto estimado das linhas de um estabelecimento em um mês (AAAA-MM). O que falta aparece, nunca vira zero. */
export function gastoDeIa(linhas: LinhaDeUso[], mes: string): GastoDeIa {
  const g = { semPreco: new Set<string>(), semMedida: 0, perdidos: 0, proprias: 0, chamadas: 0 };
  let dolares = 0;
  for (const l of linhas) {
    g.perdidos += l.perdidos;
    g.chamadas += l.chamadas;
    // só marcas de uso perdido: não houve chamada a cobrar nesta linha
    if (l.chamadas === 0) continue;
    if (l.provider && PROPRIOS.has(l.provider)) {
      g.proprias += l.chamadas;
      continue;
    }
    g.semMedida += l.sem_medida;
    const preco = l.provider && l.model ? precoNoMes(l.provider, l.model, mes) : null;
    // a lista só tem preço por token: áudio e voz são cobrados por minuto ou por caractere e ficam sem preço, mas os tokens
    // do mesmo grupo (texto e áudio somam numa linha só) continuam contando
    const semPreco = !preco || l.audio_segundos > 0 || l.caracteres > 0;
    // nenhuma chamada com medida: a falta já aparece em semMedida
    if (semPreco && l.sem_medida < l.chamadas) g.semPreco.add(l.model ?? "modelo não informado");
    if (!preco) continue;
    // o provedor soma os tokens do cache na entrada
    const cache = Math.min(l.cached_tokens, l.prompt_tokens);
    dolares +=
      ((l.prompt_tokens - cache) * preco.entrada +
        cache * preco.cache +
        l.completion_tokens * preco.saida) /
      1_000_000;
  }
  return {
    ...g,
    centavos: Math.round(dolares * DOLAR_DA_CONTA.reais * 100),
    parcial: g.semPreco.size > 0 || g.semMedida > 0 || g.perdidos > 0,
    semPreco: [...g.semPreco].sort(),
  };
}
