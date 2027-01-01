import { lerTodas } from "@/lib/comum/ler-todas";
import {
  DIAS_DO_CICLO,
  mensalidadeCentavos,
  parsePlanCode,
  planoVendido,
  resolveStripePrice,
} from "@/lib/financeiro/billing/catalog";
import {
  gastoDeIa,
  gastoDeWhatsapp,
  nivelDoGasto,
  type GastoDeIa,
  type GastoDeWhatsapp,
  type LinhaDeUso,
  type NivelDoGasto,
} from "@/lib/plataforma/custo-de-ia";
import { diaNaLoja, FUSO_PLATAFORMA } from "@/lib/shop-clock";
import { chaveDoMes, chavesDoMes, mesDoTeto, type UsoDaIa } from "@/lib/sofia/teto-da-ia";

/** Situações em que o plano gravado está sendo pago (em atraso ainda cobra). */
const PAGANDO = ["active", "past_due"];
/** Concessão que não dá plano nenhum. */
const SEM_PLANO = ["cancel", "block"];
const UM_DIA_MS = 24 * 60 * 60 * 1000;

export type CustoDoEstabelecimento = {
  id: string;
  nome: string;
  plano: string | null;
  situacao: string;
  pagaCentavos: number;
  gasto: GastoDeIa;
  whatsapp: GastoDeWhatsapp;
  margemCentavos: number;
  nivel: NivelDoGasto;
  /** usos contados no teto do mês corrente; nulo em meses passados, em que o contador já não vale */
  teto: Record<UsoDaIa, number> | null;
};
export type CustosDeIa = {
  mes: string;
  mesAtual: string;
  /** o mês é de antes de a transcrição e a voz entrarem na medida */
  semAudioEVoz: boolean;
  itens: CustoDoEstabelecimento[];
  /** tarifa do mês por mensagem enviada, em centavos; nulo: não configurada */
  tarifaDoWhatsapp: number | null;
  /** uso da própria plataforma: blog e conversas da super administração */
  daPlataforma: GastoDeIa;
};

function agrupar<T, C>(linhas: T[], chave: (linha: T) => C): Map<C, T[]> {
  const grupos = new Map<C, T[]>();
  for (const linha of linhas) {
    const grupo = grupos.get(chave(linha));
    if (grupo) grupo.push(linha);
    else grupos.set(chave(linha), [linha]);
  }
  return grupos;
}

/**
 * Consumo de IA de cada estabelecimento em um mês (AAAA-MM), com o que ele paga hoje pelo plano. Só leitura e sem conteúdo de
 * conversa. Quem chama já passou por assertSuperAdmin.
 */
export async function custosDeIa(mes: string, agora = new Date()): Promise<CustosDeIa> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const mesAtual = mesDoTeto(agora);
  const umAnoAtras = new Date(
    agora.getTime() - (DIAS_DO_CICLO.yearly + 1) * UM_DIA_MS,
  ).toISOString();
  const contadores = (uso: UsoDaIa) =>
    mes !== mesAtual
      ? Promise.resolve([])
      : lerTodas((de, ate) =>
          supabaseAdmin
            .from("rate_limit_buckets")
            .select("key, count")
            .like("key", chavesDoMes(uso, agora))
            .order("key")
            .range(de, ate),
        );

  const [usos, lojas, concessoes, assinaturas, pix, primeiroAudio, respostas, audios, whatsapp] =
    await Promise.all([
      lerTodas<LinhaDeUso>((de, ate) =>
        supabaseAdmin
          .rpc("brizu_plataforma_uso_de_ia", { _mes: `${mes}-01` })
          .order("shop_id")
          .order("feature")
          .order("provider")
          .order("model")
          .range(de, ate),
      ),
      lerTodas((de, ate) =>
        supabaseAdmin
          .from("shops")
          .select("id, name, plan, plan_status, plan_cycle")
          .order("id")
          .range(de, ate),
      ),
      lerTodas((de, ate) =>
        supabaseAdmin
          .from("subscription_overrides")
          .select("shop_id, action, amount_cents, expires_at")
          .eq("active", true)
          .order("id")
          .range(de, ate),
      ),
      lerTodas((de, ate) =>
        supabaseAdmin
          .from("stripe_subscriptions")
          .select("shop_id, price_id")
          .in("status", PAGANDO)
          .order("id")
          .range(de, ate),
      ),
      lerTodas((de, ate) =>
        supabaseAdmin
          .from("pix_charges")
          .select("shop_id, plan_code, ativa_ate, paid_at, updated_at")
          .eq("status", "paid")
          .gte("updated_at", umAnoAtras)
          .order("id")
          .range(de, ate),
      ),
      supabaseAdmin
        .from("ai_usage_logs")
        .select("created_at")
        .or("audio_segundos.not.is.null,caracteres.not.is.null")
        .order("created_at")
        .limit(1),
      contadores("resposta"),
      contadores("audio"),
      supabaseAdmin.rpc("brizu_plataforma_whatsapp_do_mes", { _mes: `${mes}-01` }),
    ]);
  if (primeiroAudio.error) throw new Error(primeiroAudio.error.message);
  if (whatsapp.error) throw new Error(whatsapp.error.message);
  const doWhatsapp = whatsapp.data as {
    centavos_por_mensagem: number | null;
    mensagens: Record<string, number>;
  };

  const vigentes = agrupar(
    concessoes.filter(
      (c) =>
        !SEM_PLANO.includes(c.action) &&
        (!c.expires_at || Date.parse(c.expires_at) > agora.getTime()),
    ),
    (c) => c.shop_id,
  );
  const pagaNaStripe = new Map<string, number>();
  for (const a of assinaturas) {
    const preco = resolveStripePrice(a.price_id);
    if (a.shop_id && preco)
      pagaNaStripe.set(a.shop_id, mensalidadeCentavos(preco.tier, preco.cycle));
  }
  const pagaNoPix = new Map<string, number>();
  for (const p of pix) {
    const [tier, ciclo] = p.plan_code.split("_");
    if (!planoVendido(tier)) continue;
    const { cycle } = parsePlanCode(p.plan_code);
    const fim = p.ativa_ate
      ? Date.parse(p.ativa_ate)
      : Date.parse(p.paid_at ?? p.updated_at) + DIAS_DO_CICLO[cycle] * UM_DIA_MS;
    if (fim > agora.getTime()) pagaNoPix.set(p.shop_id, mensalidadeCentavos(tier, ciclo));
  }
  /**
   * O plano gravado de quem tem concessão é o concedido, que pode ser cortesia: aí vale o que ele paga de fato, na Stripe ou
   * no Pix, mais o valor lançado na concessão.
   */
  const paga = (l: (typeof lojas)[number]): number => {
    const dadas = vigentes.get(l.id);
    if (!dadas)
      return PAGANDO.includes(l.plan_status) ? mensalidadeCentavos(l.plan, l.plan_cycle) : 0;
    return (
      (pagaNaStripe.get(l.id) ?? pagaNoPix.get(l.id) ?? 0) +
      dadas.reduce((soma, c) => soma + c.amount_cents, 0)
    );
  };

  const usosDe = agrupar(usos, (u) => u.shop_id);
  const contados = new Map([...respostas, ...audios].map((c) => [c.key, c.count]));
  const primeiro = primeiroAudio.data[0]?.created_at;
  return {
    mes,
    mesAtual,
    semAudioEVoz: !primeiro || mes < diaNaLoja(primeiro, FUSO_PLATAFORMA).slice(0, 7),
    itens: lojas
      .map((l) => {
        const gasto = gastoDeIa(usosDe.get(l.id) ?? [], mes);
        const pagaCentavos = paga(l);
        const noWhatsapp = gastoDeWhatsapp(
          doWhatsapp.mensagens[l.id] ?? 0,
          doWhatsapp.centavos_por_mensagem,
        );
        const total = gasto.centavos + (noWhatsapp.centavos ?? 0);
        return {
          id: l.id,
          nome: l.name,
          plano: l.plan,
          situacao: l.plan_status,
          pagaCentavos,
          gasto,
          whatsapp: noWhatsapp,
          margemCentavos: pagaCentavos - total,
          nivel: nivelDoGasto(total, pagaCentavos),
          teto:
            mes === mesAtual
              ? {
                  resposta: contados.get(chaveDoMes("resposta", l.id, agora)) ?? 0,
                  audio: contados.get(chaveDoMes("audio", l.id, agora)) ?? 0,
                }
              : null,
        };
      })
      // quem mais passa do que paga vem primeiro
      .sort((a, b) => a.margemCentavos - b.margemCentavos || a.nome.localeCompare(b.nome, "pt-BR")),
    tarifaDoWhatsapp: doWhatsapp.centavos_por_mensagem,
    daPlataforma: gastoDeIa(usosDe.get(null) ?? [], mes),
  };
}
