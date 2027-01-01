import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { makeSupabaseMock } from "../setup/supabase-mock";

/*
 * Renovação dos canais de aviso do Google Agenda (vencem em até 7 dias).
 * Token e Google são simulados; o banco é o mock único em modo estrito
 * (correção 11): profissionais, bloqueios e agendamentos são tabelas de
 * verdade (com OUTRO profissional e OUTRA loja); as funções da fila e da
 * trava respondem como o servidor espera (o comportamento delas no banco é
 * provado em tests/sql/google-renovacao-prioridade-comportamento.sql e em
 * supabase/verificacoes/google-renovacao-fila.sql). Confere-se a fila
 * (reserva e espera), a troca segura do canal, o cancelamento do antigo e a
 * releitura.
 */
type Conexao = { canal: string | null; recurso: string | null };
const estado = {
  conexoes: {} as Record<string, Conexao>,
  lotes: [] as { professional_id: string; precisa_canal: boolean }[][],
  reservas: [] as Record<string, unknown>[],
  liberacoes: [] as Record<string, unknown>[],
  chamadas: [] as { url: string; corpo: Record<string, unknown> | null }[],
  watchStatus: 200,
  perdeCorrida: false,
  segredo: true,
  reservaErro: false,
  ultimoProf: "",
  escritas: 0,
  gravacoesCanal: [] as Record<string, unknown>[],
  sincronizados: [] as string[],
  trava: "t-1",
  manter: true,
  pedidos: [] as boolean[],
  terminos: [] as Record<string, unknown>[],
  leituraLentaMs: 0,
  sb: null as null | ReturnType<typeof makeSupabaseMock>,
};
type Linha = Record<string, unknown>;

/** funções do banco: respondem como as migrações (a fila e as travas) */
const rpcs: Record<string, (a: unknown) => unknown> = {
  brizu_reservar_renovacao_google: (a) => {
    estado.reservas.push(a as Linha);
    if (estado.reservaErro) return { data: null, error: { message: "fora" } };
    return (estado.lotes.shift() ?? []).map((l) => ({ ...l, reserva: `r-${l.professional_id}` }));
  },
  brizu_iniciar_releitura_google: () => estado.trava,
  brizu_manter_releitura_google: () => estado.manter,
  brizu_aplicar_bloqueio_google: (a) => {
    estado.escritas++;
    return (a as Linha)._id;
  },
  brizu_remover_bloqueios_google: (a) => {
    estado.escritas++;
    return (a as Linha)._ids;
  },
  brizu_gravar_canal_google: (a) => {
    estado.gravacoesCanal.push(a as Linha);
    return estado.perdeCorrida ? null : (a as Linha)._professional_id;
  },
  brizu_terminar_releitura_google: (a) => {
    estado.terminos.push(a as Linha);
    return estado.pedidos.shift() ?? false;
  },
  brizu_liberar_renovacao_google: (a) => {
    estado.liberacoes.push(a as Linha);
    return null;
  },
};

/**
 * p1 e p2 são da loja s1; s2 é OUTRA loja. A releitura só pode enxergar os
 * bloqueios e os agendamentos do profissional E da loja dele.
 */
function montar(o: { blocos?: Linha[]; agendamentos?: Linha[] } = {}) {
  estado.sb = makeSupabaseMock(
    {
      professionals: [
        { id: "p1", shop_id: "s1" },
        { id: "p2", shop_id: "s1" },
      ],
      barber_schedule_blocks: o.blocos ?? [],
      appointments: o.agendamentos ?? [],
    },
    { gravar: true, rpc: rpcs },
  );
  // leitura lenta do banco (a do profissional): come a janela de gravação
  const sb = estado.sb;
  const from = sb.from.bind(sb);
  sb.from = ((t: string) => {
    const b = from(t) as unknown as Record<string, (...a: unknown[]) => unknown>;
    if (t !== "professionals") return b;
    const single = b.single!.bind(b);
    b.single = async (...a: unknown[]) => {
      if (estado.leituraLentaMs) await new Promise((ok) => setTimeout(ok, estado.leituraLentaMs));
      return single(...a);
    };
    return b;
  }) as typeof sb.from;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));

// a rota confere o segredo pelo auxiliar único (o real, espionado); o tempo
// constante dele é provado em tests/unit/assinatura-tempo-constante.test.ts
const comparacao = vi.hoisted(() => ({
  chamadas: [] as Array<[string, string | undefined, string]>,
}));
vi.mock("@/lib/seguranca/assinatura.server", async (importar) => {
  const real = await importar<typeof import("@/lib/seguranca/assinatura.server")>();
  return {
    ...real,
    conferirSegredoDoPedido: (...args: Parameters<typeof real.conferirSegredoDoPedido>) => {
      const resultado = real.conferirSegredoDoPedido(...args);
      comparacao.chamadas.push([args[1], args[2], resultado]);
      return resultado;
    },
  };
});

vi.mock("@/lib/infra/rate-limit.server", () => ({
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
  getClientIp: () => "ip-de-teste",
  tooManyRequests: () => new Response(null, { status: 429 }),
}));

vi.mock("@/lib/google/google-calendar-channel-token.server", () => ({
  channelTokenFor: (id: string) => (estado.segredo ? `tk-${id}` : null),
}));

vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  getCalendarTokenRow: async (id: string) => {
    estado.ultimoProf = id;
    const c = estado.conexoes[id] ?? { canal: null, recurso: null };
    return {
      refresh_token_enc: "cifra",
      calendar_id: "primary",
      gcal_channel_id: c.canal,
      gcal_resource_id: c.recurso,
    };
  },
  getValidAccessToken: async () => "acesso",
  markGoogleCalendarSynced: async (id: string) => {
    estado.sincronizados.push(id);
  },
  iniciarEnvioGoogle: async () => ({ id: "envio" }),
  terminarEnvioGoogle: async () => undefined,
}));

beforeEach(() => {
  // nada de um teste vaza para o próximo (mesmo se ele falhar no meio)
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  comparacao.chamadas.length = 0;
  montar();
  estado.conexoes = {};
  estado.lotes = [];
  estado.reservas = [];
  estado.liberacoes = [];
  estado.chamadas = [];
  estado.watchStatus = 200;
  estado.perdeCorrida = false;
  estado.segredo = true;
  estado.reservaErro = false;
  estado.escritas = 0;
  estado.gravacoesCanal = [];
  estado.sincronizados = [];
  estado.trava = "t-1";
  estado.manter = true;
  estado.pedidos = [];
  estado.terminos = [];
  estado.leituraLentaMs = 0;
  vi.stubGlobal("fetch", async (url: string, init?: { body?: string }) => {
    const corpo = init?.body ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    estado.chamadas.push({ url, corpo });
    if (url.endsWith("/events/watch")) {
      if (estado.watchStatus !== 200) return new Response("{}", { status: estado.watchStatus });
      return Response.json({
        id: corpo?.id,
        resourceId: "rec-novo",
        expiration: String(Date.now() + 7 * 86400_000),
      });
    }
    if (url.endsWith("/channels/stop")) return new Response(null, { status: 204 });
    // leitura da agenda (releitura): falha controlada
    return new Response("{}", { status: 500 });
  });
});

const renovar = async (
  opcoes?: Parameters<
    typeof import("@/lib/google/google-calendar.server").renovarCanaisDoGoogle
  >[0],
) => (await import("@/lib/google/google-calendar.server")).renovarCanaisDoGoogle(opcoes);

const paradas = () => estado.chamadas.filter((c) => c.url.endsWith("/channels/stop"));

// Aquecimento: a primeira carga do módulo real (e de tudo que ele puxa) custa vários segundos e, dentro do
// primeiro caso, estourava o limite de 5 s com a máquina disputada. Pagar aqui deixa cada caso medindo só a regra.
await import("@/lib/google/google-calendar.server");
await import("@/routes/api/public/hooks/google-agenda-renovar");

describe("renovação dos canais do Google Agenda", () => {
  it("reserva no banco quem vence em 48 h, em lotes, até a fila esvaziar", async () => {
    const agora = Date.parse("2026-11-25T12:00:00Z");
    await renovar({ agora: () => agora });
    expect(estado.reservas[0]).toEqual({
      _vence_antes_de: new Date(agora + 48 * 3600_000).toISOString(),
      _limite: 10,
      _so_canal: false,
    });
  });

  it("troca o canal só se o registrado ainda é o lido e cancela o antigo", async () => {
    estado.conexoes.p1 = { canal: "dz23-antigo", recurso: "rec-antigo" };
    estado.lotes = [[{ professional_id: "p1", precisa_canal: true }]];
    const r = await renovar();
    // esta prova não serve a lista de eventos: o canal troca, e a releitura que falha conta
    expect(r).toMatchObject({ processados: 1, renovados: 1, falhas: 1 });
    expect(estado.gravacoesCanal[0]).toMatchObject({
      _professional_id: "p1",
      _conexao: "cifra",
      _canal_anterior: "dz23-antigo",
      _recurso: "rec-novo",
    });
    expect(paradas().map((p) => p.corpo)).toEqual([
      { id: "dz23-antigo", resourceId: "rec-antigo" },
    ]);
  });

  it("releitura OK: solta com espera curta (não volta na mesma execução)", async () => {
    estado.lotes = [[{ professional_id: "p1", precisa_canal: false }]];
    vi.stubGlobal("fetch", async (url: string) => {
      estado.chamadas.push({ url, corpo: null });
      return Response.json({
        kind: "calendar#events",
        etag: "e",
        timeZone: "America/Sao_Paulo",
        items: [],
        nextSyncToken: "s",
      });
    });
    const r = await renovar();
    expect(r.relidos).toBe(1);
    expect(estado.liberacoes).toEqual([
      { _professional_id: "p1", _reserva: "r-p1", _espera_s: 600, _reler_pendente: null },
    ]);
    // releitura final: a agenda fica marcada como sincronizada
    expect(estado.sincronizados).toEqual(["p1"]);
    // quem consome a pendência é a trava da releitura (no banco)
    expect(estado.terminos).toEqual([{ _professional_id: "p1", _id: "t-1", _ok: true }]);
  });

  it("perdeu a trava no meio da gravação: para de gravar e a releitura não vale", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        kind: "calendar#events",
        etag: "e",
        timeZone: "America/Sao_Paulo",
        nextSyncToken: "s",
        items: [
          {
            id: "ev1",
            start: { dateTime: new Date(Date.now() + 86400_000).toISOString() },
            end: { dateTime: new Date(Date.now() + 90000_000).toISOString() },
          },
        ],
      }),
    );
    estado.manter = false;
    const { reconcileCalendarEvents } = await import("@/lib/google/google-calendar.server");
    const r = await reconcileCalendarEvents("p1");
    expect(r.ok).toBe(false);
    expect(estado.escritas).toBe(0);
    expect(estado.terminos).toEqual([{ _professional_id: "p1", _id: "t-1", _ok: false }]);
  });

  it("sem folga: os lotes seguintes só trazem quem precisa de canal", async () => {
    let t = 0;
    estado.lotes = [[{ professional_id: "p1", precisa_canal: false }], []];
    await renovar({ agora: () => (t += 10_000), orcamentoMs: 60_000 });
    expect(estado.reservas.map((x) => x._so_canal)).toEqual([false, true]);
  });

  it("perdeu a corrida (outro já trocou): cancela o SEU canal novo, não o antigo", async () => {
    estado.perdeCorrida = true;
    estado.conexoes.p1 = { canal: "dz23-antigo", recurso: "rec-antigo" };
    estado.lotes = [[{ professional_id: "p1", precisa_canal: true }]];
    const r = await renovar();
    expect(r.falhas).toBe(1);
    const ids = paradas().map((p) => p.corpo?.id);
    expect(ids).toHaveLength(1);
    expect(ids[0]).not.toBe("dz23-antigo");
    expect(String(ids[0])).toMatch(/^dz23-/);
  });

  it("sempre relê depois de trocar; falhou a releitura: fica pendente e tenta em 2 h", async () => {
    estado.lotes = [[{ professional_id: "p1", precisa_canal: true }]];
    const r = await renovar();
    expect(r.relidos).toBe(0);
    expect(r.falhas).toBe(1);
    expect(estado.liberacoes).toEqual([
      { _professional_id: "p1", _reserva: "r-p1", _espera_s: 7200, _reler_pendente: true },
    ]);
  });

  it("só releitura pendente (canal em dia): não cria canal novo", async () => {
    estado.lotes = [[{ professional_id: "p1", precisa_canal: false }]];
    const r = await renovar();
    expect(r.renovados).toBe(0);
    expect(estado.chamadas.some((c) => c.url.endsWith("/events/watch"))).toBe(false);
    expect(estado.chamadas.length).toBeGreaterThan(0);
  });

  it("falha do Google: a conexão espera e as outras seguem (sem travar a fila)", async () => {
    estado.watchStatus = 403;
    estado.lotes = [
      [
        { professional_id: "p1", precisa_canal: true },
        { professional_id: "p2", precisa_canal: true },
      ],
    ];
    const r = await renovar();
    expect(r).toMatchObject({ processados: 2, renovados: 0, falhas: 2 });
    expect(estado.liberacoes).toEqual([
      { _professional_id: "p1", _reserva: "r-p1", _espera_s: 21600, _reler_pendente: null },
      { _professional_id: "p2", _reserva: "r-p2", _espera_s: 21600, _reler_pendente: null },
    ]);
  });

  it("sem o segredo do webhook: para e devolve as reservas sem espera", async () => {
    estado.segredo = false;
    estado.lotes = [
      [
        { professional_id: "p1", precisa_canal: true },
        { professional_id: "p2", precisa_canal: true },
      ],
    ];
    const r = await renovar();
    expect(r.semSegredo).toBe(true);
    expect(estado.chamadas).toHaveLength(0);
    expect(estado.liberacoes.map((l) => l._espera_s)).toEqual([0, 0]);
  });

  it("acabou o tempo: devolve o que reservou e não processou", async () => {
    let t = 0;
    estado.lotes = [
      [
        { professional_id: "p1", precisa_canal: false },
        { professional_id: "p2", precisa_canal: false },
      ],
    ];
    const r = await renovar({ agora: () => (t += 50_000), orcamentoMs: 170_000 });
    expect(r.tempoEsgotado).toBe(true);
    expect(r.processados).toBe(1);
    expect(estado.liberacoes.at(-1)).toEqual({
      _professional_id: "p2",
      _reserva: "r-p2",
      _espera_s: 0,
      _reler_pendente: null,
    });
  });

  it("sem folga para reler: deixa pendente, espera 10 min e segue com as outras", async () => {
    let t = 0;
    estado.lotes = [
      [
        { professional_id: "p1", precisa_canal: false },
        { professional_id: "p2", precisa_canal: false },
      ],
    ];
    // prazo = 10 s + 60 s; na hora de reler sobram menos de 45 s

    const r = await renovar({ agora: () => (t += 10_000), orcamentoMs: 60_000 });
    expect(r.relidos).toBe(0);
    expect(r.tempoEsgotado).toBe(true);
    expect(estado.chamadas).toHaveLength(0);
    expect(estado.reservas).toHaveLength(1);
    expect(estado.liberacoes).toEqual([
      { _professional_id: "p1", _reserva: "r-p1", _espera_s: 600, _reler_pendente: true },
      { _professional_id: "p2", _reserva: "r-p2", _espera_s: 600, _reler_pendente: true },
    ]);
  });

  it("outra releitura em andamento: não relê junto e mantém a pendência", async () => {
    estado.trava = "ocupada";
    estado.lotes = [[{ professional_id: "p1", precisa_canal: false }]];
    const r = await renovar();
    expect(estado.chamadas).toHaveLength(0);
    expect(r.relidos).toBe(0);
    expect(estado.liberacoes).toEqual([
      { _professional_id: "p1", _reserva: "r-p1", _espera_s: 600, _reler_pendente: null },
    ]);
  });

  it("pedido no meio e outra releitura pega a trava antes da repetição: resultado não é final", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      estado.chamadas.push({ url, corpo: null });
      // depois da 1ª leitura, outra execução pega a trava
      estado.trava = "ocupada";
      return Response.json({
        kind: "calendar#events",
        etag: "e",
        timeZone: "America/Sao_Paulo",
        items: [],
        nextSyncToken: "s",
      });
    });
    estado.pedidos = [true];
    const { reconcileCalendarEvents } = await import("@/lib/google/google-calendar.server");
    const r = await reconcileCalendarEvents("p1");
    expect(r.ok).toBe(true);
    expect(r.pendente).toBe(true);
    expect(estado.chamadas).toHaveLength(1);
  });

  it("pedido chegou durante a releitura: relê de novo antes de soltar", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      estado.chamadas.push({ url, corpo: null });
      return Response.json({
        kind: "calendar#events",
        etag: "e",
        timeZone: "America/Sao_Paulo",
        items: [],
        nextSyncToken: "s",
      });
    });
    estado.pedidos = [true, false];
    const { reconcileCalendarEvents } = await import("@/lib/google/google-calendar.server");
    const r = await reconcileCalendarEvents("p1");
    expect(r.ok).toBe(true);
    expect(estado.chamadas).toHaveLength(2);
    expect(estado.terminos.map((x) => x._ok)).toEqual([true, true]);
  });

  it("leitura lenta do banco come a janela de gravação: desiste sem gravar nada", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        kind: "calendar#events",
        etag: "e",
        timeZone: "America/Sao_Paulo",
        nextSyncToken: "s",
        items: [
          {
            id: "ev1",
            start: { dateTime: new Date(Date.now() + 86400_000).toISOString() },
            end: { dateTime: new Date(Date.now() + 90000_000).toISOString() },
          },
        ],
      }),
    );
    estado.leituraLentaMs = 400;
    const { reconcileCalendarEvents } = await import("@/lib/google/google-calendar.server");
    // prazo = agora + 15 s (janela de gravação) + 200 ms de leitura permitida
    const r = await reconcileCalendarEvents("p1", { prazo: Date.now() + 15_200 });
    expect(r.ok).toBe(false);
    expect(estado.escritas).toBe(0);
  });

  it("a releitura respeita o prazo: passou dele, desiste sem ler nem gravar", async () => {
    const { reconcileCalendarEvents } = await import("@/lib/google/google-calendar.server");
    const r = await reconcileCalendarEvents("p1", { prazo: Date.now() - 1 });
    expect(r.ok).toBe(false);
    expect(estado.chamadas).toHaveLength(0);
  });

  it("releitura remove só os bloqueios do Google DESTE profissional e desta loja", async () => {
    montar({
      blocos: [
        // do p1 na s1: o evento sumiu da agenda, então sai
        {
          id: "b-p1",
          shop_id: "s1",
          professional_id: "p1",
          reason: "gcal:ev-velho",
          starts_at: new Date(Date.now() + 3600_000).toISOString(),
          ends_at: new Date(Date.now() + 7200_000).toISOString(),
        },
        // mesmo evento, OUTRO profissional da loja: fica
        {
          id: "b-p2",
          shop_id: "s1",
          professional_id: "p2",
          reason: "gcal:ev-velho",
          starts_at: new Date(Date.now() + 3600_000).toISOString(),
          ends_at: new Date(Date.now() + 7200_000).toISOString(),
        },
        // p1 numa OUTRA loja (dado inconsistente): fica
        {
          id: "b-s2",
          shop_id: "s2",
          professional_id: "p1",
          reason: "gcal:ev-velho",
          starts_at: new Date(Date.now() + 3600_000).toISOString(),
          ends_at: new Date(Date.now() + 7200_000).toISOString(),
        },
        // bloqueio manual do p1 (sem o prefixo do Google): fica
        {
          id: "b-manual",
          shop_id: "s1",
          professional_id: "p1",
          reason: "almoço",
          starts_at: new Date(Date.now() + 3600_000).toISOString(),
          ends_at: new Date(Date.now() + 7200_000).toISOString(),
        },
        // do p1, e o evento CONTINUA na agenda: fica (é regravado no mesmo id)
        {
          id: "b-fica",
          shop_id: "s1",
          professional_id: "p1",
          reason: "gcal:ev-fica",
          starts_at: new Date(Date.now() + 3600_000).toISOString(),
          ends_at: new Date(Date.now() + 7200_000).toISOString(),
        },
      ],
    });
    vi.stubGlobal("fetch", async () =>
      Response.json({
        kind: "calendar#events",
        etag: "e",
        timeZone: "America/Sao_Paulo",
        nextSyncToken: "s",
        items: [
          {
            id: "ev-fica",
            start: { dateTime: new Date(Date.now() + 3600_000).toISOString() },
            end: { dateTime: new Date(Date.now() + 7200_000).toISOString() },
          },
        ],
      }),
    );
    const { reconcileCalendarEvents } = await import("@/lib/google/google-calendar.server");
    const r = await reconcileCalendarEvents("p1");
    expect(r.ok).toBe(true);
    const remover = estado.sb!.chamadasRpc.filter(
      (c) => c.nome === "brizu_remover_bloqueios_google",
    );
    expect(remover).toEqual([
      {
        nome: "brizu_remover_bloqueios_google",
        args: expect.objectContaining({ _shop_id: "s1", _ids: ["b-p1"] }),
      },
    ]);
    // o evento que continua é regravado no bloqueio que já existia
    const aplicar = estado.sb!.chamadasRpc.filter(
      (c) => c.nome === "brizu_aplicar_bloqueio_google",
    );
    expect(aplicar).toEqual([
      {
        nome: "brizu_aplicar_bloqueio_google",
        args: expect.objectContaining({ _id: "b-fica", _existente: true, _reason: "gcal:ev-fica" }),
      },
    ]);
  });

  it("evento que é um agendamento DESTE profissional e loja não vira bloqueio, nem o cancelado com o mesmo horário; o de outra loja, de outro profissional ou o cancelado que mudou de horário vira", async () => {
    const inicio = new Date(Date.now() + 86400_000).toISOString();
    const fim = new Date(Date.now() + 90000_000).toISOString();
    montar({
      agendamentos: [
        { shop_id: "s1", professional_id: "p1", status: "confirmed", google_event_id: "ev-meu" },
        {
          shop_id: "s2",
          professional_id: "p1",
          status: "confirmed",
          google_event_id: "ev-outra-loja",
        },
        {
          shop_id: "s1",
          professional_id: "p2",
          status: "confirmed",
          google_event_id: "ev-outro-prof",
        },
        {
          shop_id: "s1",
          professional_id: "p1",
          status: "canceled",
          google_event_id: "ev-cancelado",
          starts_at: inicio,
          ends_at: fim,
        },
        {
          shop_id: "s1",
          professional_id: "p1",
          status: "canceled",
          google_event_id: "ev-mudou-no-google",
          starts_at: fim,
          ends_at: new Date(Date.parse(fim) + 3600_000).toISOString(),
        },
      ],
    });
    const evento = (id: string) => ({ id, start: { dateTime: inicio }, end: { dateTime: fim } });
    vi.stubGlobal("fetch", async () =>
      Response.json({
        kind: "calendar#events",
        etag: "e",
        timeZone: "America/Sao_Paulo",
        nextSyncToken: "s",
        items: [
          "ev-meu",
          "ev-outra-loja",
          "ev-outro-prof",
          "ev-cancelado",
          "ev-mudou-no-google",
        ].map(evento),
      }),
    );
    const { reconcileCalendarEvents } = await import("@/lib/google/google-calendar.server");
    expect((await reconcileCalendarEvents("p1")).ok).toBe(true);
    const bloqueados = estado
      .sb!.chamadasRpc.filter((c) => c.nome === "brizu_aplicar_bloqueio_google")
      .map((c) => (c.args as Linha)._reason)
      .sort();
    expect(bloqueados).toEqual([
      "gcal:ev-mudou-no-google",
      "gcal:ev-outra-loja",
      "gcal:ev-outro-prof",
    ]);
  });

  it("erro do banco ao reservar lança (a rota responde 503)", async () => {
    estado.reservaErro = true;
    await expect(renovar()).rejects.toThrow();
  });
});

describe("rota da renovação (chamada pelo pg_cron)", () => {
  const chamar = async (auth?: string) => {
    const { Route } = await import("@/routes/api/public/hooks/google-agenda-renovar");
    const post = (
      Route.options.server as { handlers: { POST: (c: { request: Request }) => Promise<Response> } }
    ).handlers.POST;
    return post({
      request: new Request("https://qa.example.invalid/api/public/hooks/google-agenda-renovar", {
        method: "POST",
        headers: auth ? { authorization: auth } : {},
      }),
    });
  };

  it("sem o segredo configurado: fecha (503) sem reservar nada", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const r = await chamar("Bearer qualquer");
    expect(r.status).toBe(503);
    expect(estado.reservas).toHaveLength(0);
    vi.unstubAllEnvs();
  });

  it.each([undefined, "Bearer errado", "Basic segredo-de-teste-cron"])(
    "sem o Bearer certo (%s): 401 sem reservar nada",
    async (auth) => {
      vi.stubEnv("CRON_SECRET", "segredo-de-teste-cron");
      const r = await chamar(auth);
      expect(r.status).toBe(401);
      expect(estado.reservas).toHaveLength(0);
      // o Bearer errado também passou pelo auxiliar, e foi recusado por ele
      if (auth === "Bearer errado")
        expect(comparacao.chamadas).toEqual([
          ["authorization", "segredo-de-teste-cron", "recusado"],
        ]);
      vi.unstubAllEnvs();
    },
  );

  // o contrato da rota é "Bearer CRON_SECRET": o segredo puro não basta
  it("o segredo certo sem o esquema Bearer também é recusado (401)", async () => {
    vi.stubEnv("CRON_SECRET", "segredo-de-teste-cron");
    const r = await chamar("segredo-de-teste-cron");
    expect(r.status).toBe(401);
    expect(estado.reservas).toHaveLength(0);
    vi.unstubAllEnvs();
  });

  it("com o Bearer certo: renova e responde o resumo", async () => {
    vi.stubEnv("CRON_SECRET", "segredo-de-teste-cron");
    comparacao.chamadas.length = 0;
    const r = await chamar("Bearer segredo-de-teste-cron");
    // conferiu o Bearer recebido com o segredo pelo auxiliar único
    expect(comparacao.chamadas).toEqual([["authorization", "segredo-de-teste-cron", "ok"]]);
    expect(r.status).toBe(200);
    expect(await r.json()).toMatchObject({ ok: true, processados: 0 });
    expect(estado.reservas).toHaveLength(1);
    vi.unstubAllEnvs();
  });

  it("sem o segredo do webhook do Google: 503 com ok falso (nada pode funcionar)", async () => {
    vi.stubEnv("CRON_SECRET", "segredo-de-teste-cron");
    estado.segredo = false;
    estado.lotes = [[{ professional_id: "p1", precisa_canal: true }]];
    const r = await chamar("Bearer segredo-de-teste-cron");
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ ok: false, semSegredo: true });
    // a reserva volta já para a fila (sem espera) e nada é escrito
    expect(estado.liberacoes).toEqual([
      { _professional_id: "p1", _reserva: "r-p1", _espera_s: 0, _reler_pendente: null },
    ]);
    expect(estado.escritas).toBe(0);
    expect(estado.gravacoesCanal).toEqual([]);
    expect(estado.chamadas).toEqual([]);
    // nenhuma gravação direta em tabela, de nenhum tipo
    expect(estado.sb!.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
    vi.unstubAllEnvs();
  });

  it("erro do banco na fila: 503 (a rotina tenta na próxima hora)", async () => {
    vi.stubEnv("CRON_SECRET", "segredo-de-teste-cron");
    estado.reservaErro = true;
    const r = await chamar("Bearer segredo-de-teste-cron");
    expect(r.status).toBe(503);
    vi.unstubAllEnvs();
  });
});

describe("roteiro de deploy", () => {
  // o roteiro confere o banco de PRODUÇÃO (fora do test:db-local); aqui só se
  // garante que ele continua exigindo a rotina. O agendamento em si é provado
  // em tests/sql/google-renovacao-prioridade-comportamento.sql.
  it("a verificação de deploy exige a rotina de renovação às :15", () => {
    const v = readFileSync("supabase/verificacoes/deploy-rotinas-agendadas.sql", "utf8");
    expect(v).toContain("jobname = 'brizu-renovar-canais-google'");
    expect(v).toContain("schedule = '15 * * * *'");
  });
});
