/**
 * "Tem horário" das lojas da página da vitrine (R57 F2), server-only.
 *
 * Recebe os ids da página (até 24), o serviço escolhido (pelo nome, como na busca) e o dia, e
 * devolve, por loja, só `{ tem, primeiro }`: se há horário naquele dia e o primeiro ("15:30").
 * Nunca profissional, cliente nem grade. O cálculo é o do motor da agenda pública (o mesmo de
 * /agendar), com as mesmas condições da loja que a consulta pública de horários exige.
 *
 * Custo e abuso:
 *  - só as lojas pedidas, no máximo 24 por chamada, nunca a UF inteira (a página vem da busca);
 *  - cache de 60 s por loja, serviço e dia, só de loja elegível: id inventado não ocupa o cache
 *    (nem abre balde: os baldes do limite são por rede e global, nunca por loja);
 *  - por loja, no máximo 3 serviços com o nome pedido (os mais curtos), e o motor para no
 *    primeiro horário de cada profissional;
 *  - falha do motor numa loja vira "sem horário" naquela loja e não entra no cache;
 *  - orçamento de trabalho NESTE processo: cada loja que precisa de cálculo (prontidão, serviços e
 *    motor) gasta uma ficha; são 20 por segundo, com folga de 240. Sem ficha, a loja responde
 *    "sem horário" agora e não entra no cache. O balde global do limite conta PEDIDOS (um pedido
 *    pode ter 24 lojas); este conta TRABALHO, e segura a carga no banco e no motor (que /agendar
 *    também usa) qualquer que seja o número de IPs. A página só mostra o rótulo quando `tem`.
 *  - aceito: a prontidão (dz23_shop_ready_for_booking) do que está no cache não é reconferida por
 *    até 60 s; o resto da elegibilidade é relido a cada pedido. O fuso é um só em todas as lojas
 *    (shops_timezone_unico_chk, 20261124001480), por isso a janela de dias é a da plataforma.
 */
import { CURRENT_VERTICAL } from "@/lib/marketplace/current-vertical";
import { belongsToVertical } from "@/lib/marketplace/verticals";
import {
  diaNaJanela,
  MAX_LOJAS_POR_PEDIDO,
  normalizarServico,
  type TemHorario,
} from "@/lib/loja/tem-horario";

export const VALIDADE_DO_CACHE_MS = 60_000;
export const MAXIMO_NO_CACHE = 5_000;
export const SERVICOS_POR_LOJA = 3;
const LOJAS_AO_MESMO_TEMPO = 6;
export const FICHAS_POR_SEGUNDO = 20;
export const FOLGA_DE_FICHAS = 240;
/** Lojas sendo calculadas ao mesmo tempo no processo inteiro (somando todos os pedidos). */
export const TRABALHOS_AO_MESMO_TEMPO = 12;
/** Lojas admitidas e ainda não respondidas no processo (calculando ou na fila). */
export const TETO_EM_ANDAMENTO = 60;
/** Leituras de lojas (a consulta de elegibilidade) ao mesmo tempo no processo; além disso, recusa. */
export const LEITURAS_AO_MESMO_TEMPO = 8;

export type LojaLida = {
  id: string;
  business_type: string | null;
  marketplace_visible: boolean | null;
  plan_status: string | null;
  bookings_enabled: boolean | null;
  timezone: string | null;
};

export type ServicoLido = {
  id: string;
  shop_id: string;
  duration_minutes: number | null;
  name: string | null;
};

export type Dependencias = {
  lerLojas(ids: string[]): Promise<LojaLida[]>;
  lojaPronta(id: string): Promise<boolean>;
  /** Da vertical atual? (o tipo de negócio vem da loja lida) */
  daVertical(businessType: string | null): boolean;
  /** Até SERVICOS_POR_LOJA + 1 serviços ativos da loja com o nome, os mais curtos primeiro. */
  lerServicos(shopId: string, servico: string): Promise<ServicoLido[]>;
  /** "HH:mm" do primeiro horário livre da loja para o serviço no dia, ou null. */
  primeiroHorario(o: {
    shopId: string;
    serviceId: string;
    durationMinutes: number | undefined;
    dateISO: string;
    fuso: string | null;
  }): Promise<string | null>;
  agora(): number;
};

export type Pedido = { shopIds: string[]; servico: string; dia: string };

/** Roda `fn` em cada item com no máximo `limite` ao mesmo tempo. */
async function emLotes<T>(itens: T[], limite: number, fn: (item: T) => Promise<void>) {
  let proximo = 0;
  const trabalhador = async () => {
    while (proximo < itens.length) {
      const item = itens[proximo++]!;
      await fn(item);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limite, itens.length) }, trabalhador));
}

export function criarConsultaTemHorario(deps: Dependencias) {
  // orçamento de trabalho (balde de fichas): enche FICHAS_POR_SEGUNDO por segundo, até a folga
  let fichas = FOLGA_DE_FICHAS;
  let enchidoEm = deps.agora();
  // vez no processo inteiro: o limite de 6 por pedido não segura muitos pedidos juntos
  let ocupados = 0;
  let emAndamento = 0;
  let leiturasEmCurso = 0;
  const naFila: Array<() => void> = [];
  async function naVez<T>(fn: () => Promise<T>): Promise<T> {
    if (ocupados < TRABALHOS_AO_MESMO_TEMPO) ocupados++;
    else await new Promise<void>((entrar) => naFila.push(entrar));
    try {
      return await fn();
    } finally {
      // a vez passa direto para quem espera (ocupados não muda); sem fila, libera
      const proximo = naFila.shift();
      if (proximo) proximo();
      else ocupados--;
    }
  }

  function encher() {
    const agora = deps.agora();
    fichas = Math.min(
      FOLGA_DE_FICHAS,
      fichas + (Math.max(0, agora - enchidoEm) / 1000) * FICHAS_POR_SEGUNDO,
    );
    enchidoEm = agora;
  }
  function gastarFicha(): boolean {
    encher();
    if (fichas < 1) return false;
    fichas -= 1;
    return true;
  }

  const cache = new Map<string, { tem: boolean; primeiro: string | null; ate: number }>();

  /** Cheio, sai o mais antigo, sem varrer o mapa (a consulta é pública). */
  function guardar(chave: string, valor: { tem: boolean; primeiro: string | null }) {
    cache.delete(chave);
    if (cache.size >= MAXIMO_NO_CACHE) cache.delete(cache.keys().next().value!);
    cache.set(chave, { ...valor, ate: deps.agora() + VALIDADE_DO_CACHE_MS });
  }

  async function consultar(pedido: Pedido): Promise<TemHorario[]> {
    const agora = deps.agora();
    if (!diaNaJanela(pedido.dia, agora)) throw new Error("dia_invalido");
    const servico = normalizarServico(pedido.servico);
    if (!servico) throw new Error("servico_invalido");
    // o mesmo uuid em maiúsculas é a mesma loja; repetidos contam uma vez
    const ids = [...new Set(pedido.shopIds.map((id) => id.toLowerCase()))];
    if (ids.length === 0 || ids.length > MAX_LOJAS_POR_PEDIDO) throw new Error("lojas_invalidas");

    const resposta = new Map<string, { tem: boolean; primeiro: string | null; incerto?: true }>();
    // não conferida agora (capacidade ou falha): incerto, nunca "sem horário"; nunca entra no cache
    const incerto = { tem: false, primeiro: null, incerto: true } as const;
    const chaveDe = (id: string) => `${id}|${servico}|${pedido.dia}`;

    // Sem ficha nem vaga, só as lojas com cache válido são lidas (para servir o cache); as outras
    // respondem INCERTO sem leitura nenhuma. Decidido antes de saber se a loja existe ou está na
    // vitrine: igual para loja real, oculta ou inventada (o incerto aqui não revela nada).
    encher();
    const semCapacidade = fichas < 1 || emAndamento >= TETO_EM_ANDAMENTO;
    const aLer = semCapacidade
      ? ids.filter((id) => {
          const g = cache.get(chaveDe(id));
          return g !== undefined && g.ate > agora;
        })
      : ids;
    if (aLer.length === 0) {
      return ids.map((id) => ({ shopId: id, ...incerto }));
    }
    for (const id of ids) if (!aLer.includes(id)) resposta.set(id, incerto);

    // A loja é lida A CADA pedido, inclusive a que está no cache: a que saiu da vitrine há
    // pouco deixa de responder na hora (e fica igual a um id inventado: só esta leitura).
    // As mesmas condições da consulta pública de horários (getPublicAvailability).
    // a leitura das lojas também tem vaga, reservada ANTES dela: rajada de pedidos juntos não vira
    // rajada de consultas ao banco. Sem vaga: incerto para TODOS os ids, sem ler nada (decidido antes
    // de saber se a loja existe: não revela nada)
    if (leiturasEmCurso >= LEITURAS_AO_MESMO_TEMPO) {
      return ids.map((id) => ({ shopId: id, ...incerto }));
    }
    leiturasEmCurso++;
    let lidas: LojaLida[];
    try {
      lidas = await deps.lerLojas(aLer);
    } finally {
      leiturasEmCurso--;
    }
    const visiveis = lidas.filter(
      (l) =>
        aLer.includes(l.id) &&
        l.marketplace_visible === true &&
        l.plan_status === "active" &&
        l.bookings_enabled === true &&
        deps.daVertical(l.business_type),
    );
    const pendentes: LojaLida[] = [];
    for (const loja of visiveis) {
      const guardado = cache.get(chaveDe(loja.id));
      if (guardado && guardado.ate > agora) {
        resposta.set(loja.id, { tem: guardado.tem, primeiro: guardado.primeiro });
      } else {
        if (guardado) cache.delete(chaveDe(loja.id));
        // sem ficha ou fila cheia: incerto, sem prontidão, serviços nem motor. Só loja que está na
        // vitrine chega aqui (a oculta e a inventada já saíram, iguais): o incerto só diz que a loja
        // está na vitrine, o que a vitrine já mostra
        if (emAndamento < TETO_EM_ANDAMENTO && gastarFicha()) {
          emAndamento++;
          pendentes.push(loja);
        } else {
          resposta.set(loja.id, incerto);
        }
      }
    }

    if (pendentes.length > 0) {
      try {
        const elegiveis: LojaLida[] = [];
        await emLotes(pendentes, LOJAS_AO_MESMO_TEMPO, async (loja) => {
          // prontidão que falha: incerto (não derruba o pedido); só loja da vitrine chega aqui
          const pronta = await naVez(() => deps.lojaPronta(loja.id)).catch(() => null);
          if (pronta === null) resposta.set(loja.id, incerto);
          else if (pronta) elegiveis.push(loja);
        });

        // os serviços são lidos POR LOJA, com teto em cada uma: uma loja com muitos serviços com o
        // nome não tira as outras da resposta
        await emLotes(elegiveis, LOJAS_AO_MESMO_TEMPO, (loja) =>
          naVez(async () => {
            try {
              const lidos = (await deps.lerServicos(loja.id, servico)).filter(
                (s) => s.shop_id === loja.id,
              );
              // mais serviços com o nome do que os conferidos: um "sem horário" aqui não é certo
              const haMais = lidos.length > SERVICOS_POR_LOJA;
              const escolhidos = lidos
                .sort(
                  (a, b) =>
                    // duração desconhecida vai para o fim (não passa na frente do serviço curto)
                    (a.duration_minutes ?? Number.MAX_SAFE_INTEGER) -
                      (b.duration_minutes ?? Number.MAX_SAFE_INTEGER) ||
                    (a.name ?? "").localeCompare(b.name ?? "") ||
                    a.id.localeCompare(b.id),
                )
                .slice(0, SERVICOS_POR_LOJA);
              let primeiro: string | null = null;
              for (const s of escolhidos) {
                const h = await deps.primeiroHorario({
                  shopId: loja.id,
                  serviceId: s.id,
                  durationMinutes: s.duration_minutes ?? undefined,
                  dateISO: pedido.dia,
                  fuso: loja.timezone,
                });
                if (h && (primeiro === null || h < primeiro)) primeiro = h;
              }
              const valor = { tem: primeiro !== null, primeiro };
              if (!valor.tem && haMais) {
                // negativo incompleto (sobraram serviços com o nome sem conferir): incerto, sem cache
                resposta.set(loja.id, incerto);
              } else {
                resposta.set(loja.id, valor);
                guardar(chaveDe(loja.id), valor);
              }
            } catch {
              // leitura ou motor com defeito nesta loja (só loja da vitrine e pronta chega aqui):
              // incerto, sem cache (a próxima tenta)
              resposta.set(loja.id, incerto);
            }
          }),
        );
      } finally {
        emAndamento -= pendentes.length;
      }
    }

    // na ordem pedida; loja inexistente ou fora da vitrine responde igual a "sem horário" (nunca
    // incerto: não passa da leitura das lojas)
    return ids.map((id): TemHorario => {
      const r = resposta.get(id);
      if (r?.incerto) return { shopId: id, ...incerto };
      // sem capacidade, o que não saiu do cache é incerto: a loja do cache que saiu da vitrine fica
      // igual a um id inventado (os dois incertos), nunca "sem horário" de um lado e incerto do outro
      if (semCapacidade && !r) return { shopId: id, ...incerto };
      return { shopId: id, tem: r?.tem ?? false, primeiro: r?.primeiro ?? null };
    });
  }

  return { consultar, tamanhoDoCache: () => cache.size };
}

/** As dependências de verdade (banco com service role e o motor da agenda pública). */
export function dependenciasReais(): Dependencias {
  return {
    async lerLojas(ids) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data, error } = await supabaseAdmin
        .from("shops")
        .select("id, business_type, marketplace_visible, plan_status, bookings_enabled, timezone")
        .in("id", ids);
      if (error) throw new Error("tem_horario_lojas_falhou");
      return (data ?? []) as LojaLida[];
    },
    async lojaPronta(id) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data, error } = await supabaseAdmin.rpc("dz23_shop_ready_for_booking", {
        _shop_id: id,
      });
      // erro da RPC é falha (incerto), não "não pronta"
      if (error) throw new Error("tem_horario_prontidao_falhou");
      return data === true;
    },
    daVertical(businessType) {
      return belongsToVertical(CURRENT_VERTICAL, businessType?.trim().toLowerCase());
    },
    async lerServicos(shopId, servico) {
      const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
      const { data, error } = await supabaseAdmin
        .from("public_services")
        .select("id, shop_id, duration_minutes, name")
        .eq("shop_id", shopId)
        .eq("active", true)
        // o nome já vem sem curingas (normalizarServico): casa como texto literal
        .ilike("name", `%${servico}%`)
        .order("duration_minutes", { ascending: true, nullsFirst: false })
        .order("name", { ascending: true })
        .order("id", { ascending: true })
        // um a mais que os conferidos: só diz se há outros serviços com o nome
        .limit(SERVICOS_POR_LOJA + 1);
      if (error) throw new Error("tem_horario_servicos_falhou");
      return (data ?? []) as ServicoLido[];
    },
    async primeiroHorario({ shopId, serviceId, durationMinutes, dateISO, fuso }) {
      const { computeShopAvailability } = await import("@/lib/availability.server");
      const { slots, notes } = await computeShopAvailability({
        shopId,
        dateISO,
        serviceId,
        durationMinutes,
        fusoDaLoja: fuso,
        // o primeiro de cada profissional basta: o cursor anda em ordem de hora
        maxPerProfessional: 1,
      });
      // o motor avisa falha de leitura por nota, sem lançar: vira erro (sem horário, sem cache)
      if (notes?.includes("availability_dependency_error")) {
        throw new Error("tem_horario_motor_falhou");
      }
      let primeiro: { starts_at: string; label: string } | null = null;
      for (const s of slots) {
        if (!primeiro || s.starts_at < primeiro.starts_at) primeiro = s;
      }
      return primeiro?.label ?? null;
    },
    agora: () => Date.now(),
  };
}
