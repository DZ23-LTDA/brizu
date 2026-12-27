/**
 * Conferência na Stripe das faltas 'pending' (src/lib/financeiro/cobranca-falta/conferencia.server.ts).
 *
 * Banco em memória com a semântica que importa (filtros, compara-e-troca e o
 * gatilho que põe updated_at = now() a cada UPDATE) e Stripe falsa SEM
 * `create`: a conferência nunca pode cobrar.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Linha = Record<string, unknown>;
type Banco = Record<string, Linha[]>;

let relogio = Date.parse("2026-12-01T12:00:00Z");
function agoraIso() {
  relogio += 1000;
  return new Date(relogio).toISOString();
}

/** padrão LIKE do Postgres (% = qualquer coisa) como expressão regular */
function padrao(v: string, flags: string) {
  const corpo = v
    .split("%")
    .map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${corpo}$`, flags);
}

const falhas = { razao: 0, gravarFalta: 0 };

function criarAdmin(banco: Banco) {
  function consulta(tabela: string) {
    const filtros: Array<(l: Linha) => boolean> = [];
    let acao: "select" | "update" | "insert" = "select";
    let patch: Linha = {};
    let novo: Linha | null = null;
    let devolveLinhas = false;
    let ordem: { col: string; asc: boolean } | null = null;
    let limite: number | null = null;
    let contar = false;
    let faixa: [number, number] | null = null;
    const linhas = () => (banco[tabela] ??= []);
    const executar = () => {
      if (acao === "insert") {
        if (tabela === "finance_entries" && falhas.razao > 0) {
          falhas.razao--;
          return { data: null, error: { message: "razão fora" } };
        }
        const l = { id: `id-${linhas().length + 1}-${tabela}`, ...novo };
        linhas().push(l);
        return { data: devolveLinhas ? l : null, error: null };
      }
      let alvo = linhas().filter((l) => filtros.every((f) => f(l)));
      if (acao === "update") {
        if (tabela === "barber_no_show_events" && falhas.gravarFalta > 0) {
          falhas.gravarFalta--;
          return { data: null, error: { message: "banco fora" } };
        }
        for (const l of alvo) Object.assign(l, patch, { updated_at: agoraIso() });
        return { data: devolveLinhas ? alvo.map((l) => ({ id: l.id })) : null, error: null };
      }
      if (ordem) {
        const { col, asc } = ordem;
        alvo = [...alvo].sort((a, b) =>
          String(a[col]) < String(b[col]) ? (asc ? -1 : 1) : asc ? 1 : -1,
        );
      }
      if (contar) return { data: null, count: alvo.length, error: null };
      if (faixa) alvo = alvo.slice(faixa[0], faixa[1] + 1);
      if (limite !== null) alvo = alvo.slice(0, limite);
      return { data: alvo.map((l) => ({ ...l })), error: null };
    };
    const q: Record<string, unknown> = {
      select: (_c?: string, o?: { count?: string; head?: boolean }) => {
        devolveLinhas = true;
        if (o?.count) contar = true;
        return q;
      },
      range: (a: number, b: number) => {
        faixa = [a, b];
        return q;
      },
      update: (p: Linha) => {
        acao = "update";
        patch = p;
        return q;
      },
      insert: (n: Linha) => {
        acao = "insert";
        novo = n;
        return q;
      },
      upsert: (n: Linha, o: { onConflict: string; ignoreDuplicates?: boolean }) => {
        const cols = o.onConflict.split(",");
        const existe = linhas().some((l) => cols.every((c) => l[c] === n[c]));
        if (existe && o.ignoreDuplicates) {
          acao = "select";
          filtros.push(() => false);
        } else {
          acao = "insert";
          novo = n;
        }
        return q;
      },
      eq: (c: string, v: unknown) => {
        filtros.push((l) => l[c] === v);
        return q;
      },
      lt: (c: string, v: string) => {
        filtros.push((l) => String(l[c]) < v);
        return q;
      },
      gt: (c: string, v: string) => {
        filtros.push((l) => String(l[c]) > v);
        return q;
      },
      // .or("col.is.null,col.not.like.*padrão") do PostgREST (* = %)
      or: (expr: string) => {
        const partes = expr.split(",").map((parte) => {
          const [col, ...resto] = parte.split(".");
          const op = resto.join(".");
          if (op === "is.null") return (l: Linha) => l[col] == null;
          if (op.startsWith("not.like.")) {
            const re = padrao(op.slice("not.like.".length).replace(/\*/g, "%"), "");
            // NOT LIKE do SQL: nulo não passa (por isso o is.null ao lado)
            return (l: Linha) => l[col] != null && !re.test(String(l[col]));
          }
          if (op.startsWith("like.")) {
            const re = padrao(op.slice("like.".length).replace(/\*/g, "%"), "");
            return (l: Linha) => l[col] != null && re.test(String(l[col]));
          }
          throw new Error(`or não simulado: ${parte}`);
        });
        filtros.push((l) => partes.some((f) => f(l)));
        return q;
      },
      is: (c: string, v: unknown) => {
        filtros.push((l) => (l[c] ?? null) === v);
        return q;
      },
      ilike: (c: string, v: string) => {
        const re = padrao(v, "i");
        filtros.push((l) => re.test(String(l[c] ?? "")));
        return q;
      },
      like: (c: string, v: string) => {
        const re = padrao(v, "");
        filtros.push((l) => re.test(String(l[c] ?? "")));
        return q;
      },
      order: (col: string, o: { ascending: boolean }) => {
        ordem = { col, asc: o.ascending };
        return q;
      },
      limit: (n: number) => {
        limite = n;
        return q;
      },
      maybeSingle: async () => {
        const r = executar();
        const d = r.data as Linha[] | Linha | null;
        return { data: Array.isArray(d) ? (d[0] ?? null) : d, error: null };
      },
      single: async () => {
        const r = executar();
        const d = r.data as Linha[] | Linha | null;
        return { data: Array.isArray(d) ? (d[0] ?? null) : d, error: null };
      },
      then: (ok: (v: unknown) => unknown, erro?: (e: unknown) => unknown) =>
        Promise.resolve(executar()).then(ok, erro),
    };
    return q;
  }
  return {
    from: consulta,
    // relógio do BANCO = `relogio` do teste (não o `agora` de quem chama)
    rpc: async (fn: string, args: { _event_id: string; _segundos: number }) => {
      if (fn !== "brizu_falta_parada_ha") throw new Error(`rpc não simulada: ${fn}`);
      const l = (banco.barber_no_show_events ?? []).find((e) => e.id === args._event_id);
      if (!l) return { data: false, error: null };
      return {
        data: Date.parse(String(l.updated_at)) <= relogio - args._segundos * 1000,
        error: null,
      };
    },
  };
}

const EVENTO = "11111111-1111-4111-8111-111111111111";
const LOJA = "22222222-2222-4222-8222-222222222222";
const CLIENTE = "33333333-3333-4333-8333-333333333333";

type PIFalso = {
  id: string;
  status: string;
  amount: number;
  amount_received: number;
  currency: string;
  created: number;
  metadata: Record<string, string>;
  latest_charge?: { id: string; created: number } | null;
  customer?: string | null;
};

function pi(id: string, status: string, extra: Partial<PIFalso> = {}): PIFalso {
  return {
    id,
    status,
    amount: 5000,
    amount_received: status === "succeeded" ? 5000 : 0,
    currency: "brl",
    created: Math.floor(Date.parse("2026-12-01T11:00:00Z") / 1000),
    metadata: { dz23_event_id: EVENTO, dz23_shop_id: LOJA, dz23_client_id: CLIENTE },
    customer: "cus_1",
    ...extra,
  };
}

function criarStripe(
  pis: PIFalso[],
  opcoes: { falhar?: boolean; customerDe?: Record<string, string> } = {},
) {
  const chamadas = { retrieve: 0, list: 0, search: 0 };
  const stripe = {
    customers: {
      retrieve: async (id: string) => ({
        id,
        metadata: opcoes.customerDe ?? { dz23_client_id: CLIENTE, dz23_shop_id: LOJA },
      }),
    },
    paymentIntents: {
      retrieve: async (id: string) => {
        chamadas.retrieve++;
        if (opcoes.falhar) throw new Error("rede");
        // id de propósito para simular a Stripe fora do ar nesta leitura
        if (id === "pi_quebra") throw new Error("rede");
        const achado = pis.find((p) => p.id === id);
        if (!achado) {
          throw Object.assign(new Error("no such payment_intent"), { code: "resource_missing" });
        }
        return achado;
      },
      cancel: async (id: string) => {
        const alvo = pis.find((p) => p.id === id);
        if (!alvo) throw new Error("no such payment_intent");
        alvo.status = "canceled";
        return alvo;
      },
      list: async (p: { customer: string; starting_after?: string }) => {
        chamadas.list++;
        if (opcoes.falhar) throw new Error("rede");
        // a lista da Stripe é por customer
        const doCustomer = pis.filter((x) => (x.customer ?? "cus_1") === p.customer);
        return { data: p.starting_after ? [] : doCustomer, has_more: false };
      },
      search: async (p: { query: string }) => {
        chamadas.search++;
        if (opcoes.falhar) throw new Error("rede");
        const id = /'([^']+)'$/.exec(p.query)?.[1];
        return {
          data: pis.filter((x) => x.metadata.dz23_event_id === id),
          has_more: false,
          next_page: null,
        };
      },
      // de propósito sem create/confirm: se a conferência tentar cobrar, quebra
    },
  };
  return { stripe, chamadas };
}

let banco: Banco;
let conferencia: typeof import("@/lib/financeiro/cobranca-falta/conferencia.server");

function eventoPendente(extra: Linha = {}): Linha {
  return {
    id: EVENTO,
    shop_id: LOJA,
    client_id: CLIENTE,
    charge_amount: 50,
    charge_status: "pending",
    stripe_payment_intent_id: null,
    stripe_error: "cobrança iniciada (chave x); se ficar parada, conferir na Stripe",
    created_at: "2026-12-01T10:00:00.000Z",
    // parada há uma hora: passou da carência
    updated_at: new Date(relogio - 60 * 60 * 1000).toISOString(),
    ...extra,
  };
}

beforeAll(async () => {
  conferencia = await import("@/lib/financeiro/cobranca-falta/conferencia.server");
}, 120_000);

beforeEach(() => {
  relogio = Date.parse("2026-12-01T12:00:00Z");
  falhas.razao = 0;
  falhas.gravarFalta = 0;
  banco = {
    barber_no_show_events: [eventoPendente()],
    clients: [{ id: CLIENTE, shop_id: LOJA, name: "Ana", stripe_customer_id: "cus_1" }],
    finance_categories: [],
    shops: [{ id: LOJA, timezone: "America/Sao_Paulo" }],
    finance_entries: [],
  };
});

const conferir = (stripe: unknown, opcoes: { carenciaMs?: number } = {}) =>
  conferencia.conferirFalta(
    { admin: criarAdmin(banco) as never, stripe: stripe as never },
    EVENTO,
    { agora: new Date(relogio), ...opcoes },
  );

const evento = () => banco.barber_no_show_events[0];

describe("conferência na Stripe da falta 'pending'", () => {
  it("PAGO: PaymentIntent confirmado vira 'paid' e lança a receita uma vez só", async () => {
    const { stripe } = criarStripe([pi("pi_ok", "succeeded")]);
    const r = await conferir(stripe);
    expect(r).toMatchObject({
      desfecho: "pago",
      paymentIntentId: "pi_ok",
      financeiroPendente: false,
    });
    expect(evento()).toMatchObject({
      charge_status: "paid",
      stripe_payment_intent_id: "pi_ok",
      // a marca "receita a lançar" sai depois de a receita entrar no razão
      stripe_error: null,
    });
    expect(banco.finance_entries[0]).toMatchObject({ external_ref: "falta:pi_ok" });
    expect(banco.finance_entries).toHaveLength(1);
    expect(banco.finance_entries[0]).toMatchObject({ amount_cents: 5000, kind: "income" });

    // idempotência: conferir de novo não lança outra receita
    const de_novo = await conferir(stripe);
    expect(de_novo).toMatchObject({ desfecho: "nao_pendente", status: "paid" });
    expect(banco.finance_entries).toHaveLength(1);
  });

  it("PAGO pelo id gravado no evento (gravação depois de cobrar tinha falhado)", async () => {
    banco.barber_no_show_events = [eventoPendente({ stripe_payment_intent_id: "pi_ok" })];
    // cliente com o customer da cobrança (o vínculo é provado pelo customer)
    const { stripe, chamadas } = criarStripe([pi("pi_ok", "succeeded")]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "pago" });
    // o PaymentIntent gravado + a leitura do Charge (data da cobrança)
    expect(chamadas.retrieve).toBe(2);
    expect(banco.finance_entries).toHaveLength(1);
  });

  it("FALHOU: só tentativa recusada de vez, depois da carência, vira 'failed'", async () => {
    const { stripe } = criarStripe([pi("pi_recusado", "requires_payment_method")]);
    const r = await conferir(stripe);
    expect(r).toMatchObject({ desfecho: "falhou" });
    expect(evento().charge_status).toBe("failed");
    expect(String(evento().stripe_error)).toContain("nada cobrado");
    expect(banco.finance_entries).toHaveLength(0);
  });

  it("nada na Stripe e falta parada há mais que a carência: 'failed' (nada cobrado)", async () => {
    const { stripe } = criarStripe([]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "falhou" });
    expect(String(evento().stripe_error)).toContain("nenhuma cobrança encontrada");
  });

  it("nada na Stripe mas a cobrança é recente: fica 'pending' (o pedido pode estar em voo)", async () => {
    banco.barber_no_show_events = [
      eventoPendente({ updated_at: new Date(relogio - 60 * 1000).toISOString() }),
    ];
    const { stripe } = criarStripe([]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "em_andamento" });
    expect(evento().charge_status).toBe("pending");
  });

  it("PROCESSANDO: fica 'pending', grava o PaymentIntent e não lança receita", async () => {
    const { stripe } = criarStripe([pi("pi_proc", "processing")]);
    const r = await conferir(stripe);
    expect(r).toMatchObject({ desfecho: "em_andamento", paymentIntentId: "pi_proc" });
    expect(evento()).toMatchObject({
      charge_status: "pending",
      stripe_payment_intent_id: "pi_proc",
    });
    expect(banco.finance_entries).toHaveLength(0);
  });

  it("recusado antigo + processando atual: segue 'pending' (não libera nova cobrança)", async () => {
    const { stripe } = criarStripe([
      pi("pi_velho", "requires_payment_method"),
      pi("pi_atual", "requires_action"),
    ]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "em_andamento" });
    expect(evento().charge_status).toBe("pending");
  });

  it("mais de uma cobrança confirmada: conferência manual, sem mexer no status", async () => {
    const { stripe } = criarStripe([pi("pi_a", "succeeded"), pi("pi_b", "succeeded")]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(evento().charge_status).toBe("pending");
    expect(String(evento().stripe_error)).toContain("MAIS DE UMA");
    expect(banco.finance_entries).toHaveLength(0);
  });

  it("um confirmado e outro ainda em andamento: conferência manual (pode haver segunda cobrança)", async () => {
    const { stripe } = criarStripe([pi("pi_ok", "succeeded"), pi("pi_vivo", "processing")]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(evento().charge_status).toBe("pending");
    expect(banco.finance_entries).toHaveLength(0);
  });

  it("a receita entra no dia em que a Stripe confirmou, não no dia da conferência", async () => {
    const { stripe } = criarStripe([
      pi("pi_ok", "succeeded", { created: Math.floor(Date.parse("2026-11-10T15:00:00Z") / 1000) }),
    ]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "pago" });
    expect(banco.finance_entries[0]).toMatchObject({ entry_date: "2026-11-10" });
  });

  it("valor cobrado diferente do da falta: conferência manual", async () => {
    const { stripe } = criarStripe([
      pi("pi_ok", "succeeded", { amount: 9000, amount_received: 9000 }),
    ]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(evento().charge_status).toBe("pending");
  });

  it("PaymentIntent gravado inexistente e nada achado: libera e LIMPA o ponteiro órfão", async () => {
    banco.barber_no_show_events = [eventoPendente({ stripe_payment_intent_id: "pi_sumiu" })];
    const { stripe } = criarStripe([]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "falhou" });
    expect(evento()).toMatchObject({ charge_status: "failed", stripe_payment_intent_id: null });
  });

  it("PaymentIntent gravado que não existe na Stripe: segue pela busca e não trava", async () => {
    banco.barber_no_show_events = [eventoPendente({ stripe_payment_intent_id: "pi_sumiu" })];
    const { stripe } = criarStripe([pi("pi_ok", "succeeded")]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "pago", paymentIntentId: "pi_ok" });
  });

  it("3DS parado há mais de 24 h: cancela na Stripe (nunca cobra) e libera", async () => {
    const velho = Math.floor(Date.parse("2026-11-28T12:00:00Z") / 1000);
    const pis = [pi("pi_3ds", "requires_action", { created: velho })];
    const { stripe } = criarStripe(pis);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "falhou" });
    expect(pis[0].status).toBe("canceled");
    expect(evento().charge_status).toBe("failed");
  });

  it("3DS recente: segue em andamento (não cancela)", async () => {
    const pis = [pi("pi_3ds", "requires_action")];
    const { stripe } = criarStripe(pis);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "em_andamento" });
    expect(pis[0].status).toBe("requires_action");
  });

  it("falta 'pending' sem marca nenhuma (stripe_error nulo) entra na fila do cron", async () => {
    banco.barber_no_show_events = [eventoPendente({ stripe_error: null })];
    const { stripe } = criarStripe([pi("pi_ok", "succeeded")]);
    const r = await conferencia.conferirFaltasPendentes(
      { admin: criarAdmin(banco) as never, stripe: stripe as never },
      { agora: new Date(relogio) },
    );
    expect(r.conferidas).toBe(1);
    expect(evento().charge_status).toBe("paid");
  });

  it("cobrança dupla: conferência manual em TODA rodada do cron até alguém resolver", async () => {
    const { stripe } = criarStripe([pi("pi_a", "succeeded"), pi("pi_b", "succeeded")]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(String(evento().stripe_error)).toMatch(/conferir manualmente$/);
    // intervalo REAL do cron (10 min), menor que a carência de 15 min
    for (let rodada = 1; rodada <= 2; rodada++) {
      relogio += 10 * 60 * 1000;
      const r = await conferencia.conferirFaltasPendentes(
        { admin: criarAdmin(banco) as never, stripe: stripe as never },
        { agora: new Date(relogio) },
      );
      expect(r.conferidas, `rodada ${rodada}`).toBe(1);
      expect(r.resultados[0], `rodada ${rodada}`).toMatchObject({ desfecho: "conferencia_manual" });
    }
    expect(evento().charge_status).toBe("pending");
    expect(banco.finance_entries).toHaveLength(0);
  });

  it("PaymentIntent gravado de outra falta grava a marca de conferência manual", async () => {
    banco.barber_no_show_events = [eventoPendente({ stripe_payment_intent_id: "pi_outro" })];
    const { stripe } = criarStripe([
      pi("pi_outro", "succeeded", { metadata: { dz23_event_id: "outra" } }),
    ]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(String(evento().stripe_error)).toMatch(/conferir manualmente$/);
  });

  it("marcada para conferência manual e resolvida na Stripe: o cron reconfere e resolve", async () => {
    banco.barber_no_show_events = [
      eventoPendente({ stripe_error: "conferido em x: pi_a, pi_b ...; conferir manualmente" }),
    ];
    // alguém estornou a sobra: na Stripe sobrou uma cobrança só, com vínculo
    const { stripe } = criarStripe([pi("pi_ok", "succeeded")]);
    const r = await conferencia.conferirFaltasPendentes(
      { admin: criarAdmin(banco) as never, stripe: stripe as never },
      { agora: new Date(relogio) },
    );
    expect(r.conferidas).toBe(1);
    expect(evento().charge_status).toBe("paid");
  });

  it("prazo da rodada esgotado com alerta aberto: rodada incompleta (nunca passa por sucesso)", async () => {
    banco.barber_no_show_events = [
      eventoPendente({ stripe_error: "conferido em x: pi_a, pi_b ...; conferir manualmente" }),
    ];
    const { stripe } = criarStripe([pi("pi_a", "succeeded"), pi("pi_b", "succeeded")]);
    const r = await conferencia.conferirFaltasPendentes(
      { admin: criarAdmin(banco) as never, stripe: stripe as never },
      { agora: new Date(relogio), prazoMs: -1 },
    );
    expect(r.conferidas).toBe(0);
    expect(r.rodadaIncompleta).toBe(true);
  });

  it("mais alertas abertos que o lote: rodadas sucessivas conferem TODOS (rodízio)", async () => {
    const marca = "conferido em x: pi_a, pi_b ...; conferir manualmente";
    const ids = Array.from(
      { length: 25 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    banco.barber_no_show_events = ids.map((id) => eventoPendente({ id, stripe_error: marca }));
    const vistos = new Set<string>();
    const { stripe } = criarStripe([], { falhar: true });
    for (let rodada = 0; rodada < 3; rodada++) {
      const r = await conferencia.conferirFaltasPendentes(
        { admin: criarAdmin(banco) as never, stripe: stripe as never },
        { agora: new Date(relogio + rodada * 10 * 60 * 1000), limite: 10, carenciaMs: 10 ** 12 },
      );
      for (const x of r.resultados) vistos.add(x.eventoId);
    }
    expect([...vistos].sort()).toEqual(ids);
  });

  it("erro da Stripe numa falta com alerta 'acompanhar na Stripe': o alerta continua (não vira marca de erro)", async () => {
    const marca = "conferido em x: pi_p em andamento há mais de 24 h; acompanhar na Stripe";
    banco.barber_no_show_events = [eventoPendente({ stripe_error: marca })];
    const { stripe } = criarStripe([], { falhar: true });
    for (let rodada = 1; rodada <= 2; rodada++) {
      relogio += 10 * 60 * 1000;
      const r = await conferencia.conferirFaltasPendentes(
        { admin: criarAdmin(banco) as never, stripe: stripe as never },
        { agora: new Date(relogio) },
      );
      // segue na fila de alertas de toda rodada (o erro não apagou a marca)
      expect(r.conferidas, `rodada ${rodada}`).toBe(1);
      expect(evento().stripe_error, `rodada ${rodada}`).toBe(marca);
    }
  });

  it("requires_capture há mais de 24 h: conferência manual (não fica em silêncio)", async () => {
    const velho = Math.floor(Date.parse("2026-11-28T12:00:00Z") / 1000);
    const { stripe } = criarStripe([pi("pi_cap", "requires_capture", { created: velho })]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
  });

  it("processando há mais de 24 h: conferência manual", async () => {
    const velho = Math.floor(Date.parse("2026-11-28T12:00:00Z") / 1000);
    const { stripe } = criarStripe([pi("pi_p", "processing", { created: velho })]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(evento().charge_status).toBe("pending");
    // segue na fila do cron (pode se resolver sozinho em dias)
    expect(String(evento().stripe_error)).not.toMatch(/conferir manualmente$/);
    // e na rodada seguinte o alerta continua (não some do monitoramento)
    relogio += 20 * 60 * 1000;
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
  });

  it("PaymentIntent gravado que é de outra falta: conferência manual", async () => {
    banco.barber_no_show_events = [eventoPendente({ stripe_payment_intent_id: "pi_outro" })];
    const { stripe } = criarStripe([
      pi("pi_outro", "succeeded", { metadata: { dz23_event_id: "outra" } }),
    ]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(evento().charge_status).toBe("pending");
  });

  it("PaymentIntents de outras faltas do mesmo cliente são ignorados", async () => {
    const { stripe } = criarStripe([
      pi("pi_outra", "succeeded", { metadata: { dz23_event_id: "x" } }),
    ]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "falhou" });
    expect(banco.finance_entries).toHaveLength(0);
  });

  it("Stripe fora do ar: não decide nada", async () => {
    const { stripe } = criarStripe([], { falhar: true });
    expect(await conferir(stripe)).toMatchObject({ desfecho: "erro" });
    expect(evento()).toMatchObject({ charge_status: "pending" });
  });

  it("falta que não está 'pending' não é tocada", async () => {
    banco.barber_no_show_events = [eventoPendente({ charge_status: "failed" })];
    const { stripe, chamadas } = criarStripe([pi("pi_ok", "succeeded")]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "nao_pendente", status: "failed" });
    expect(chamadas.list + chamadas.retrieve).toBe(0);
  });

  it("duas conferências ao mesmo tempo (cron e botão): uma receita só", async () => {
    const { stripe } = criarStripe([pi("pi_ok", "succeeded")]);
    const [a, b] = await Promise.all([conferir(stripe), conferir(stripe)]);
    const desfechos = [a.desfecho, b.desfecho].sort();
    expect(desfechos).toEqual(["mudou", "pago"]);
    expect(banco.finance_entries).toHaveLength(1);
    expect(evento().charge_status).toBe("paid");
  });

  it("varredura do cron: confere só as paradas além da carência", async () => {
    banco.barber_no_show_events = [
      eventoPendente(),
      eventoPendente({
        id: "44444444-4444-4444-8444-444444444444",
        updated_at: new Date(relogio - 30 * 1000).toISOString(),
      }),
    ];
    const { stripe } = criarStripe([pi("pi_ok", "succeeded")]);
    const r = await conferencia.conferirFaltasPendentes(
      { admin: criarAdmin(banco) as never, stripe: stripe as never },
      { agora: new Date(relogio) },
    );
    expect(r.conferidas).toBe(1);
    expect(r.resultados[0]).toMatchObject({ eventoId: EVENTO, desfecho: "pago" });
    expect(banco.barber_no_show_events[1].charge_status).toBe("pending");
  });
});

describe("receita da falta paga: lançada uma vez, retomada se cair no meio", () => {
  it("razão fora na conferência: fica 'paid' com a marca e o cron lança depois, uma vez", async () => {
    falhas.razao = 1;
    const { stripe } = criarStripe([pi("pi_ok", "succeeded")]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "pago", financeiroPendente: true });
    expect(evento()).toMatchObject({
      charge_status: "paid",
      stripe_error: "receita a lançar no razão (pi_ok)",
    });
    expect(banco.finance_entries).toHaveLength(0);

    const admin = criarAdmin(banco) as never;
    // recém-gravada: a cobrança ainda pode estar lançando, a retomada espera
    expect(await conferencia.lancarReceitasPendentes(admin, { agora: new Date(relogio) })).toEqual({
      lancadas: 0,
      pendentes: 0,
      revisao: 0,
    });
    expect(banco.finance_entries).toHaveLength(0);
    relogio += 20 * 60 * 1000;
    expect(await conferencia.lancarReceitasPendentes(admin, { agora: new Date(relogio) })).toEqual({
      lancadas: 1,
      pendentes: 0,
      revisao: 0,
    });
    expect(banco.finance_entries).toHaveLength(1);
    expect(evento().stripe_error).toBeNull();
    // de novo: nada a lançar
    relogio += 20 * 60 * 1000;
    expect(await conferencia.lancarReceitasPendentes(admin, { agora: new Date(relogio) })).toEqual({
      lancadas: 0,
      pendentes: 0,
      revisao: 0,
    });
    expect(banco.finance_entries).toHaveLength(1);
  });

  it("caiu DEPOIS de lançar e antes de tirar a marca: a retomada não lança de novo", async () => {
    banco.barber_no_show_events = [
      eventoPendente({
        charge_status: "paid",
        stripe_payment_intent_id: "pi_ok",
        stripe_error: "receita a lançar no razão (pi_ok)",
      }),
    ];
    banco.finance_entries = [
      {
        id: "fe1",
        shop_id: LOJA,
        kind: "income",
        amount_cents: 5000,
        description: "Cobrança de falta — Ana (pi_ok)",
        external_ref: "falta:pi_ok",
      },
    ];
    const r = await conferencia.lancarReceitasPendentes(criarAdmin(banco) as never, {
      agora: new Date(relogio),
    });
    expect(r).toEqual({ lancadas: 1, pendentes: 0, revisao: 0 });
    expect(banco.finance_entries).toHaveLength(1);
    expect(evento().stripe_error).toBeNull();
  });

  it("cobrança dupla anexada à marca 'receita a lançar': a retomada lança e PRESERVA a revisão", async () => {
    banco.barber_no_show_events = [
      eventoPendente({
        charge_status: "paid",
        stripe_payment_intent_id: "pi_ok",
        stripe_error:
          "receita a lançar no razão (pi_ok) | revisão manual: segunda cobrança pi_b confirmada além de pi_ok; estornar a sobra e conferir manualmente",
      }),
    ];
    const r = await conferencia.lancarReceitasPendentes(criarAdmin(banco) as never, {
      agora: new Date(relogio),
    });
    expect(r).toEqual({ lancadas: 1, pendentes: 0, revisao: 0 });
    expect(banco.finance_entries).toHaveLength(1);
    expect(evento().stripe_error).toBe(
      "revisão manual: segunda cobrança pi_b confirmada além de pi_ok; estornar a sobra e conferir manualmente",
    );
  });

  it("marca de outro PaymentIntent não lança nada", async () => {
    banco.barber_no_show_events = [
      eventoPendente({
        charge_status: "paid",
        stripe_payment_intent_id: "pi_ok",
        stripe_error: "receita a lançar no razão (pi_forjado)",
      }),
    ];
    const r = await conferencia.lancarReceitasPendentes(criarAdmin(banco) as never, {
      agora: new Date(relogio),
    });
    expect(r).toEqual({ lancadas: 0, pendentes: 0, revisao: 1 });
    expect(banco.finance_entries).toHaveLength(0);
    // sai da fila: a próxima retomada não o vê de novo
    expect(String(evento().stripe_error)).toContain("revisão manual da receita");
  });

  it("varredura: falta com erro ganha marca e não para as outras", async () => {
    banco.barber_no_show_events = [
      eventoPendente(),
      eventoPendente({
        id: "55555555-5555-4555-8555-555555555555",
        client_id: null,
        stripe_payment_intent_id: "pi_quebra",
        updated_at: new Date(relogio - 50 * 60 * 1000).toISOString(),
      }),
    ];
    const { stripe } = criarStripe([pi("pi_ok", "succeeded")]);
    const r = await conferencia.conferirFaltasPendentes(
      { admin: criarAdmin(banco) as never, stripe: stripe as never },
      { agora: new Date(relogio) },
    );
    expect(r.conferidas).toBe(2);
    expect(r.resultados.map((x) => x.desfecho).sort()).toEqual(["erro", "pago"]);
    const quebrada = banco.barber_no_show_events[1];
    expect(quebrada.charge_status).toBe("pending");
    expect(String(quebrada.stripe_error)).toContain("conferência falhou");
  });

  it.each([[new Error("falha com Maria Souza")], ["texto solto"], [undefined]])(
    "varredura: interrupção inesperada (%s) não grava o texto original nem para as outras",
    async (lancado) => {
      banco.barber_no_show_events = [
        eventoPendente(),
        eventoPendente({
          id: "55555555-5555-4555-8555-555555555555",
          updated_at: new Date(relogio - 50 * 60 * 1000).toISOString(),
        }),
      ];
      const { stripe } = criarStripe([]);
      const admin = criarAdmin(banco) as unknown as { from: (tabela: string) => unknown };
      const from = admin.from.bind(admin);
      let interrompeu = false;
      admin.from = (tabela) => {
        if (tabela === "clients" && !interrompeu) {
          interrompeu = true;
          throw lancado;
        }
        return from(tabela);
      };
      const r = await conferencia.conferirFaltasPendentes(
        { admin: admin as never, stripe: stripe as never },
        { agora: new Date(relogio) },
      );
      expect(r.conferidas).toBe(2);
      expect(r.resultados.filter((x) => x.desfecho === "erro")).toHaveLength(1);
      const marcas = banco.barber_no_show_events.map((e) => String(e.stripe_error));
      expect(marcas.join()).toContain("erro inesperado; a próxima tenta de novo");
      expect(marcas.join()).not.toMatch(/Maria|texto solto|undefined/);
    },
  );
});

describe("cobrança que chega à Stripe depois de a conferência liberar a falta", () => {
  it("liberada como 'nada cobrado' e o PaymentIntent aparece depois: reabre, confere e lança uma vez", async () => {
    const pis: PIFalso[] = [];
    const { stripe } = criarStripe(pis);
    // 1) nada na Stripe depois da carência: libera ('failed')
    expect(await conferir(stripe)).toMatchObject({ desfecho: "falhou" });
    expect(evento()).toMatchObject({ charge_status: "failed", stripe_payment_intent_id: null });

    // 2) o pedido antigo finalmente chega à Stripe e é confirmado
    pis.push(pi("pi_tardio", "succeeded"));
    relogio += 10 * 60 * 1000;
    const admin = criarAdmin(banco) as never;
    const r = await conferencia.reconferirLiberadas(
      { admin, stripe: stripe as never },
      { agora: new Date(relogio) },
    );
    expect(r).toEqual({ reabertas: 1, erros: 0, semVinculo: 0 });
    expect(evento()).toMatchObject({
      charge_status: "pending",
      stripe_payment_intent_id: "pi_tardio",
    });

    // 3) a conferência normal resolve para 'paid', com uma receita só
    expect(await conferir(stripe)).toMatchObject({
      desfecho: "pago",
      paymentIntentId: "pi_tardio",
    });
    expect(banco.finance_entries).toHaveLength(1);
  });

  it("liberada com PaymentIntent recusado gravado e cobrança tardia por metadata: reabre", async () => {
    const pis: PIFalso[] = [pi("pi_recusado", "canceled")];
    banco.barber_no_show_events = [eventoPendente({ stripe_payment_intent_id: "pi_recusado" })];
    const { stripe } = criarStripe(pis);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "falhou" });
    expect(evento()).toMatchObject({
      charge_status: "failed",
      stripe_payment_intent_id: "pi_recusado",
    });
    pis.push(pi("pi_tardio", "succeeded"));
    relogio += 10 * 60 * 1000;
    const r = await conferencia.reconferirLiberadas(
      { admin: criarAdmin(banco) as never, stripe: stripe as never },
      { agora: new Date(relogio) },
    );
    expect(r).toEqual({ reabertas: 1, erros: 0, semVinculo: 0 });
    expect(evento()).toMatchObject({
      charge_status: "pending",
      stripe_payment_intent_id: "pi_tardio",
    });
  });

  it("loja de Manaus: a receita entra no dia de lá; sem ler o relógio da loja, não lança", async () => {
    // 03:30 UTC de 10/11: 23:30 de 09/11 em Manaus, 00:30 de 10/11 em Brasília
    const created = Math.floor(Date.parse("2026-11-10T03:30:00Z") / 1000);
    banco.shops = [];
    await conferir(criarStripe([pi("pi_ok", "succeeded", { created })]).stripe);
    expect(banco.finance_entries).toHaveLength(0);
    // a marca da receita fica: a próxima passada lança
    expect(String(evento().stripe_error)).toContain("receita a lançar");

    banco.shops = [{ id: LOJA, timezone: "America/Manaus" }];
    evento().charge_status = "pending";
    await conferir(criarStripe([pi("pi_ok", "succeeded", { created })]).stripe);
    expect(banco.finance_entries).toEqual([expect.objectContaining({ entry_date: "2026-11-09" })]);
  });

  it("processing que virou succeeded dias depois: a receita entra no dia do Charge", async () => {
    const { stripe } = criarStripe([
      pi("pi_ok", "succeeded", {
        created: Math.floor(Date.parse("2026-11-05T15:00:00Z") / 1000),
        latest_charge: {
          id: "ch_1",
          created: Math.floor(Date.parse("2026-11-09T15:00:00Z") / 1000),
        },
      }),
    ]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "pago" });
    expect(banco.finance_entries[0]).toMatchObject({ entry_date: "2026-11-09" });
    expect(evento().charged_at).toBe("2026-11-09T15:00:00.000Z");
  });

  it("relógio da aplicação adiantado não antecipa o 'nada cobrado' (vale o do banco)", async () => {
    banco.barber_no_show_events = [
      eventoPendente({ updated_at: new Date(relogio - 60 * 1000).toISOString() }),
    ];
    const { stripe } = criarStripe([]);
    // a aplicação acha que é 2 horas depois; o banco sabe que passou 1 minuto
    const r = await conferencia.conferirFalta(
      { admin: criarAdmin(banco) as never, stripe: stripe as never },
      EVENTO,
      { agora: new Date(relogio + 2 * 60 * 60 * 1000) },
    );
    expect(r).toMatchObject({ desfecho: "em_andamento" });
    expect(evento().charge_status).toBe("pending");
  });

  it("lançamento com a referência mas valor divergente: revisão manual, marca não some", async () => {
    banco.barber_no_show_events = [
      eventoPendente({
        charge_status: "paid",
        stripe_payment_intent_id: "pi_ok",
        stripe_error: "receita a lançar no razão (pi_ok)",
      }),
    ];
    banco.finance_entries = [
      { id: "fe1", shop_id: LOJA, kind: "income", amount_cents: 1, external_ref: "falta:pi_ok" },
    ];
    const r = await conferencia.lancarReceitasPendentes(criarAdmin(banco) as never, {
      agora: new Date(relogio),
    });
    // divergência é revisão (409), não pendência (500)
    expect(r).toEqual({ lancadas: 0, pendentes: 0, revisao: 1 });
    expect(String(evento().stripe_error)).toContain("revisão manual da receita");
    expect(banco.finance_entries).toHaveLength(1);
  });

  it("liberada e aparece PI tardio de OUTRA loja: não reabre, marca revisão manual", async () => {
    const pis: PIFalso[] = [];
    const { stripe } = criarStripe(pis);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "falhou" });
    pis.push(
      pi("pi_estranho", "succeeded", {
        metadata: { dz23_event_id: EVENTO, dz23_shop_id: "outra-loja", dz23_client_id: CLIENTE },
      }),
    );
    relogio += 10 * 60 * 1000;
    const r = await conferencia.reconferirLiberadas(
      { admin: criarAdmin(banco) as never, stripe: stripe as never },
      { agora: new Date(relogio) },
    );
    expect(r).toEqual({ reabertas: 0, erros: 0, semVinculo: 1 });
    // volta para pending com marca de conferência manual: alerta em toda rodada
    expect(evento().charge_status).toBe("pending");
    expect(String(evento().stripe_error)).toMatch(/sem vínculo provado.*conferir manualmente$/);
  });

  it("rodízio: com mais liberadas que o lote, rodadas sucessivas visitam TODAS", async () => {
    const ids = Array.from({ length: 7 }, (_, i) => `00000000-0000-4000-8000-00000000000${i}`);
    banco.barber_no_show_events = ids.map((id) =>
      eventoPendente({
        id,
        charge_status: "failed",
        stripe_error: "conferido na Stripe em x: nenhuma cobrança encontrada; nada cobrado",
        updated_at: new Date(relogio - 60 * 60 * 1000).toISOString(),
      }),
    );
    const vistos = new Set<string>();
    const { stripe } = criarStripe([]);
    const search = stripe.paymentIntents.search;
    stripe.paymentIntents.search = async (p: { query: string }) => {
      vistos.add(/'([^']+)'$/.exec(p.query)?.[1] ?? "");
      return search(p);
    };
    for (let rodada = 0; rodada < 4; rodada++) {
      await conferencia.reconferirLiberadas(
        { admin: criarAdmin(banco) as never, stripe: stripe as never },
        { agora: new Date(relogio + rodada * 10 * 60 * 1000), limite: 3 },
      );
    }
    expect([...vistos].sort()).toEqual(ids);
  });

  it("liberada e nada apareceu na Stripe: segue 'failed'", async () => {
    const { stripe } = criarStripe([]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "falhou" });
    relogio += 10 * 60 * 1000;
    const r = await conferencia.reconferirLiberadas(
      { admin: criarAdmin(banco) as never, stripe: stripe as never },
      { agora: new Date(relogio) },
    );
    expect(r).toEqual({ reabertas: 0, erros: 0, semVinculo: 0 });
    expect(evento().charge_status).toBe("failed");
  });

  it("tentativasQueContam: só pagas ou vivas (recusadas de vez não contam)", async () => {
    const { stripe } = criarStripe([
      pi("pi_r", "requires_payment_method"),
      pi("pi_c", "canceled"),
      pi("pi_v", "processing"),
    ]);
    const contam = await conferencia.tentativasQueContam(
      stripe as never,
      { id: EVENTO, created_at: "2026-12-01T10:00:00.000Z" },
      ["cus_1"],
    );
    expect(contam.map((x) => x.id)).toEqual(["pi_v"]);
  });
});

describe("identidade da cobrança sem o customer do cliente", () => {
  it("cliente apagado (client_id nulo): acha pela metadata, mas sem vínculo provado não vira 'paid' nem 'failed'", async () => {
    banco.barber_no_show_events = [eventoPendente({ client_id: null })];
    const { stripe, chamadas } = criarStripe([pi("pi_ok", "succeeded")]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(chamadas.list).toBe(0);
    expect(chamadas.search).toBe(1);
    expect(evento().charge_status).toBe("pending");
    expect(String(evento().stripe_error)).toMatch(/sem vínculo provado.*conferir manualmente$/);
    expect(banco.finance_entries).toHaveLength(0);
  });

  it("PaymentIntent com a metadata da falta mas de OUTRA loja: nunca vira 'paid'", async () => {
    const { stripe } = criarStripe([
      pi("pi_forjado", "succeeded", {
        metadata: { dz23_event_id: EVENTO, dz23_shop_id: "outra-loja", dz23_client_id: CLIENTE },
      }),
    ]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(evento().charge_status).toBe("pending");
    expect(banco.finance_entries).toHaveLength(0);
  });

  it("customer inexistente na Stripe (resource_missing): conferência manual, não erro eterno", async () => {
    const { stripe } = criarStripe([pi("pi_ok", "succeeded")]);
    stripe.customers.retrieve = async () => {
      throw Object.assign(new Error("No such customer"), { code: "resource_missing" });
    };
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(String(evento().stripe_error)).toMatch(/conferir manualmente$/);
  });

  it("customer com o mesmo id, mas de OUTRA loja na Stripe: nunca vira 'paid'", async () => {
    const { stripe } = criarStripe([pi("pi_ok", "succeeded")], {
      customerDe: { dz23_client_id: CLIENTE, dz23_shop_id: "outra-loja" },
    });
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(evento().charge_status).toBe("pending");
    expect(banco.finance_entries).toHaveLength(0);
  });

  it("falha ao gravar a marca de 'em andamento': vira erro (a rota não responde 200)", async () => {
    falhas.gravarFalta = 1;
    const { stripe } = criarStripe([pi("pi_proc", "processing")]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "erro" });
  });

  it("customer trocado, mas o antigo está no registro das tentativas: a cobrança nele é reconhecida", async () => {
    banco.brizu_tentativas_cobranca_falta = [
      { id: "t1", event_id: EVENTO, shop_id: LOJA, customer_id: "cus_antigo", chave: "k1" },
    ];
    const { stripe } = criarStripe([pi("pi_ok", "succeeded", { customer: "cus_antigo" })]);
    expect(await conferir(stripe)).toMatchObject({ desfecho: "pago", paymentIntentId: "pi_ok" });
    expect(banco.finance_entries).toHaveLength(1);
  });

  it("lista consistente do customer falha e a busca vem vazia: NÃO libera (segue 'pending')", async () => {
    const { stripe } = criarStripe([]);
    stripe.paymentIntents.list = async () => {
      throw new Error("timeout");
    };
    expect(await conferir(stripe)).toMatchObject({ desfecho: "erro" });
    expect(evento().charge_status).toBe("pending");
  });

  it("customer do cliente trocado: a busca acha, mas sem vínculo provado vai para conferência manual", async () => {
    banco.clients = [{ id: CLIENTE, shop_id: LOJA, name: "Ana", stripe_customer_id: "cus_1" }];
    const { stripe } = criarStripe([]);
    // a cobrança foi feita em outro customer: a lista do cus_1 não traz, a busca traz
    stripe.paymentIntents.list = async () => ({ data: [], has_more: false });
    const outro = pi("pi_ok", "succeeded", { customer: "cus_antigo" });
    stripe.paymentIntents.search = async () => ({
      data: [outro],
      has_more: false,
      next_page: null,
    });
    expect(await conferir(stripe)).toMatchObject({ desfecho: "conferencia_manual" });
    expect(evento().charge_status).toBe("pending");
  });

  it("a busca pela metadata fora do ar: não decide", async () => {
    const { stripe } = criarStripe([]);
    stripe.paymentIntents.search = async () => {
      throw new Error("rede");
    };
    expect(await conferir(stripe)).toMatchObject({ desfecho: "erro" });
    expect(evento().charge_status).toBe("pending");
  });
});

describe("rota do cron /api/public/hooks/faltas-conferencia", () => {
  const varrer = vi.fn(async () => ({
    conferidas: 1,
    resultados: [{ eventoId: EVENTO, desfecho: "pago" }],
    receitas: { lancadas: 0, pendentes: 0, revisao: 0 },
    liberadas: { reabertas: 0, erros: 0, semVinculo: 0 },
  }));
  let handler: (ctx: { request: Request }) => Promise<Response>;

  beforeAll(async () => {
    vi.doMock("@/lib/financeiro/cobranca-falta/conferencia.server", () => ({
      conferirFaltasPendentes: varrer,
    }));
    vi.doMock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
    vi.doMock("@/lib/financeiro/revenue-charges.functions", () => ({
      stripeDoDeploy: async () => ({ ok: true, stripe: {} }),
    }));
    const mod = await import("@/routes/api/public/hooks/faltas-conferencia");
    const rota = mod.Route as unknown as {
      options: { server: { handlers: { POST: typeof handler } } };
    };
    handler = rota.options.server.handlers.POST;
  }, 120_000);

  const chamar = (segredo?: string) =>
    handler({
      request: new Request("http://x/api/public/hooks/faltas-conferencia", {
        method: "POST",
        headers: segredo === undefined ? {} : { "x-cron-secret": segredo },
      }),
    });

  it("segredo do app curto (menos de 32 caracteres): rota fechada mesmo com o segredo certo", async () => {
    vi.stubEnv("CRON_SECRET", "curto");
    expect((await chamar("curto")).status).toBe(401);
    vi.unstubAllEnvs();
  });

  it("recusa sem CRON_SECRET, com segredo errado e quando o app não tem segredo", async () => {
    vi.stubEnv("CRON_SECRET", "s".repeat(40));
    expect((await chamar()).status).toBe(401);
    expect((await chamar("errado")).status).toBe(401);
    expect((await chamar("t".repeat(40))).status).toBe(401);
    vi.stubEnv("CRON_SECRET", "");
    expect((await chamar("")).status).toBe(401);
    expect(varrer).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it("rodada incompleta (prazo esgotado): a rota responde 500", async () => {
    vi.stubEnv("CRON_SECRET", "s".repeat(40));
    varrer.mockResolvedValueOnce({
      conferidas: 0,
      resultados: [],
      rodadaIncompleta: true,
      receitas: { lancadas: 0, pendentes: 0, revisao: 0 },
      liberadas: { reabertas: 0, erros: 0, semVinculo: 0 },
    } as never);
    expect((await chamar("s".repeat(40))).status).toBe(500);
    vi.unstubAllEnvs();
  });

  it("caso novo de conferência manual: a rota responde 409 (não passa por sucesso)", async () => {
    vi.stubEnv("CRON_SECRET", "s".repeat(40));
    varrer.mockResolvedValueOnce({
      conferidas: 1,
      resultados: [{ eventoId: EVENTO, desfecho: "conferencia_manual" }],
      receitas: { lancadas: 0, pendentes: 0, revisao: 0 },
      liberadas: { reabertas: 0, erros: 0, semVinculo: 0 },
    } as never);
    const r = await chamar("s".repeat(40));
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ ok: false, alerta: 1 });
    vi.unstubAllEnvs();
  });

  it("cobrança tardia reabriu uma falta liberada: a rota responde 409, não 200", async () => {
    vi.stubEnv("CRON_SECRET", "s".repeat(40));
    varrer.mockResolvedValueOnce({
      conferidas: 0,
      resultados: [],
      receitas: { lancadas: 0, pendentes: 0, revisao: 0 },
      liberadas: { reabertas: 1, erros: 0, semVinculo: 0 },
    } as never);
    const r = await chamar("s".repeat(40));
    expect(r.status).toBe(409);
    vi.unstubAllEnvs();
  });

  it("com o segredo certo, confere e resume os desfechos", async () => {
    vi.stubEnv("CRON_SECRET", "s".repeat(40));
    const r = await chamar("s".repeat(40));
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, conferidas: 1, pago: 1 });
    // os testes anteriores da rota também chamaram a varredura
    expect(varrer).toHaveBeenCalledTimes(4);
    vi.unstubAllEnvs();
  });
});
