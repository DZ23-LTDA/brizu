import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Renovação dos canais de aviso do Google Agenda (vencem em até 7 dias).
 * Banco, token e Google são simulados; confere-se a fila (reserva e espera),
 * a troca segura do canal, o cancelamento do antigo e a releitura.
 */
type Conexao = { canal: string | null; recurso: string | null };
const estado = {
  conexoes: {} as Record<string, Conexao>,
  lotes: [] as { professional_id: string; precisa_canal: boolean }[][],
  reservas: [] as Record<string, unknown>[],
  liberacoes: [] as Record<string, unknown>[],
  filtrosGravacao: [] as string[],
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
};

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "brizu_reservar_renovacao_google") {
        estado.reservas.push(args);
        if (estado.reservaErro) return { data: null, error: { message: "fora" } };
        const lote = (estado.lotes.shift() ?? []).map((l) => ({
          ...l,
          reserva: `r-${l.professional_id}`,
        }));
        return { data: lote, error: null };
      }
      if (nome === "brizu_iniciar_releitura_google") return { data: estado.trava, error: null };
      if (nome === "brizu_manter_releitura_google") return { data: estado.manter, error: null };
      if (nome === "brizu_aplicar_bloqueio_google") {
        estado.escritas++;
        return { data: args._id, error: null };
      }
      if (nome === "brizu_remover_bloqueios_google") {
        estado.escritas++;
        return { data: args._ids, error: null };
      }
      if (nome === "brizu_gravar_canal_google") {
        estado.gravacoesCanal.push(args);
        return { data: estado.perdeCorrida ? null : args._professional_id, error: null };
      }
      if (nome === "brizu_terminar_releitura_google") {
        estado.terminos.push(args);
        return { data: estado.pedidos.shift() ?? false, error: null };
      }
      if (nome === "brizu_liberar_renovacao_google") {
        estado.liberacoes.push(args);
        return { data: null, error: null };
      }
      return { data: null, error: null };
    },
    from: () => {
      let atualizando = false;
      const q: Record<string, unknown> = {
        select: () => q,
        update: () => {
          atualizando = true;
          return q;
        },
        eq: (c: string, v: unknown) => {
          if (atualizando) estado.filtrosGravacao.push(`${c}=${String(v)}`);
          return q;
        },
        is: (c: string, v: unknown) => {
          if (atualizando) estado.filtrosGravacao.push(`${c} is ${String(v)}`);
          return q;
        },
        // leituras da releitura (profissional, bloqueios, agendamentos)
        like: () => q,
        abortSignal: () => q,
        gt: () => q,
        lt: () => q,
        neq: () => q,
        in: () => q,
        order: () => q,
        range: () => q,
        limit: () => q,
        single: async () => {
          if (estado.leituraLentaMs)
            await new Promise((ok) => setTimeout(ok, estado.leituraLentaMs));
          return { data: { shop_id: "s1" }, error: null };
        },
        upsert: () => {
          estado.escritas++;
          return q;
        },
        delete: () => {
          estado.escritas++;
          return q;
        },
        then: (ok: (v: unknown) => void) => ok({ data: [], error: null }),
        maybeSingle: async () => ({
          data: atualizando && !estado.perdeCorrida ? { professional_id: estado.ultimoProf } : null,
          error: null,
        }),
      };
      return q;
    },
  },
}));

vi.mock("@/lib/google-calendar-channel-token.server", () => ({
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
  estado.conexoes = {};
  estado.lotes = [];
  estado.reservas = [];
  estado.liberacoes = [];
  estado.filtrosGravacao = [];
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
  opcoes?: Parameters<typeof import("@/lib/google-calendar.server").renovarCanaisDoGoogle>[0],
) => (await import("@/lib/google-calendar.server")).renovarCanaisDoGoogle(opcoes);

const paradas = () => estado.chamadas.filter((c) => c.url.endsWith("/channels/stop"));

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
    expect(r).toMatchObject({ processados: 1, renovados: 1, falhas: 0 });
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
    const { reconcileCalendarEvents } = await import("@/lib/google-calendar.server");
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
    const { reconcileCalendarEvents } = await import("@/lib/google-calendar.server");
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
    const { reconcileCalendarEvents } = await import("@/lib/google-calendar.server");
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
    const { reconcileCalendarEvents } = await import("@/lib/google-calendar.server");
    // prazo = agora + 15 s (janela de gravação) + 200 ms de leitura permitida
    const r = await reconcileCalendarEvents("p1", { prazo: Date.now() + 15_200 });
    expect(r.ok).toBe(false);
    expect(estado.escritas).toBe(0);
  });

  it("a releitura respeita o prazo: passou dele, desiste sem ler nem gravar", async () => {
    const { reconcileCalendarEvents } = await import("@/lib/google-calendar.server");
    const r = await reconcileCalendarEvents("p1", { prazo: Date.now() - 1 });
    expect(r.ok).toBe(false);
    expect(estado.chamadas).toHaveLength(0);
  });

  it("erro do banco ao reservar lança (a rota responde 503)", async () => {
    estado.reservaErro = true;
    await expect(renovar()).rejects.toThrow();
  });
});

describe("fila e agendamento no banco", () => {
  const sql = readFileSync(
    "supabase/migrations/20261124001330_brizu_google_renovar_canais.sql",
    "utf8",
  );
  it("reserva com FOR UPDATE SKIP LOCKED e prazo; falha espera 6 h", () => {
    expect(sql).toContain("FOR UPDATE SKIP LOCKED");
    expect(sql).toContain("now() + interval '15 minutes'");
    // só quem reservou solta; a pendência de releitura nasce na reserva
    expect(sql).toContain("AND gcal_renovacao_reserva = _reserva;");
    expect(sql).toContain("gcal_reler_pendente = t.gcal_reler_pendente");
    expect(sql).toContain("THEN now() + make_interval(secs => least(_espera_s, 86400)) END");
    expect(sql).toContain("OR (t.gcal_reler_pendente AND NOT coalesce(_so_canal, false))");
    // canal vencendo antes das releituras pendentes
    expect(sql).toContain(
      "ORDER BY (t.gcal_expiration IS NULL OR t.gcal_expiration < _vence_antes_de) DESC,",
    );
    expect(sql.indexOf("_vence_antes_de) DESC,")).toBeLessThan(
      sql.indexOf("t.gcal_reler_pendente DESC"),
    );
  });
  it("roda de hora em hora chamando a rota com o segredo do Vault", () => {
    expect(sql).toContain("'brizu-renovar-canais-google'");
    expect(sql).toContain("'15 * * * *'");
    expect(sql).toContain("/api/public/hooks/google-agenda-renovar");
    expect(sql).toContain("WHERE name = 'CRON_SECRET'");
  });
  it("só o serviço chama as funções", () => {
    for (const f of [
      "brizu_agendar_renovacao_google\\(\\)",
      "brizu_reservar_renovacao_google\\(timestamptz, integer, boolean\\)",
      "brizu_liberar_renovacao_google\\(uuid, uuid, integer, boolean\\)",
    ]) {
      expect(sql).toMatch(
        new RegExp(`REVOKE ALL ON FUNCTION public\\.${f} FROM PUBLIC, anon, authenticated`),
      );
    }
  });
  it("a verificação de deploy exige a rotina", () => {
    const v = readFileSync("supabase/verificacoes/deploy-rotinas-agendadas.sql", "utf8");
    expect(v).toContain("jobname = 'brizu-renovar-canais-google'");
    expect(v).toContain("schedule = '15 * * * *'");
  });
  it("a rota fecha sem segredo e exige o Bearer", () => {
    const rota = readFileSync("src/routes/api/public/hooks/google-agenda-renovar.ts", "utf8");
    expect(rota).toContain('if (!esperado) return new Response("Cron secret not configured"');
    expect(rota).toContain("timingSafeEqualStr(bearer, esperado)");
  });
});
