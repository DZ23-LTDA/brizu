/**
 * Rotas do Google Agenda do profissional (calendar.ts e sync.ts) por
 * COMPORTAMENTO (correção 11): auth-api.server.ts REAL inteiro (sessão,
 * assertPodeConectarGoogleDoProfissional, withApiError, withIdempotency). Simulados só a
 * borda: o createClient do Supabase (token → usuário; profissionais e vínculo
 * com a loja no mock único), a tabela idempotency_keys (mock único estrito) e a
 * integração com o Google.
 *
 * Foco: os 409 de "Google não conectado" e "token expirado" são TRANSITÓRIOS —
 * depois de conectar/reconectar, repetir a MESMA chave executa (antes o 409
 * ficava gravado e a chave repetia o erro para sempre; lote E503).
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";

const estado = vi.hoisted(() => ({
  sb: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  usuario: null as null | ReturnType<typeof import("../setup/supabase-mock").makeSupabaseMock>,
  tokens: {} as Record<string, string>,
  conectado: false,
  // refresh_token_enc da conexão lida pela rota (a linha do banco pode ter mudado)
  tokenLido: null as null | string,
  // state da conexão lida pela rota no início
  estadoLido: "CONNECTED" as string,
  expirado: false,
  calendarios: [{ id: "cal-trabalho", name: "Trabalho" }],
  falhaLista: null as null | Error,
  reconciliar: vi.fn(),
  vigiar: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (options: unknown) => ({ options }),
}));
vi.mock("@/lib/infra/logger", () => ({
  logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  get supabaseAdmin() {
    return estado.sb;
  },
}));
vi.mock("@/lib/quest/google-calendar-api.server", () => ({
  getCalendarTokenRow: async () =>
    estado.conectado
      ? {
          gcal_channel_id: null,
          gcal_expiration: null,
          refresh_token_enc: estado.tokenLido,
          state: estado.estadoLido,
        }
      : null,
  listGoogleCalendars: async () => {
    if (estado.falhaLista) throw estado.falhaLista;
    return estado.calendarios;
  },
  getGoogleCalendarStatus: async () => ({ state: "CONNECTED" }),
}));
vi.mock("@/lib/google/google-calendar.server", () => ({
  reconcileCalendarEvents: (...a: unknown[]) => estado.reconciliar(...a),
  watchProfessionalCalendar: (...a: unknown[]) => estado.vigiar(...a),
}));
vi.mock("@supabase/supabase-js", async (importOriginal) => {
  const real = await importOriginal<typeof import("@supabase/supabase-js")>();
  return {
    ...real,
    createClient: () => ({
      auth: {
        getClaims: async (token: string) =>
          estado.tokens[token]
            ? { data: { claims: { sub: estado.tokens[token] } }, error: null }
            : { data: null, error: { message: "invalid JWT" } },
      },
      from: (t: string) => estado.usuario!.from(t),
      rpc: (n: string, a?: unknown) => estado.usuario!.rpc(n, a),
    }),
  };
});

const PROF = "5c2d1e0f-9a8b-4c7d-8e6f-1a2b3c4d5e6f";
const LOJA = "3a674076-695b-4c1c-8350-96920ad25824";

type Handler = (a: { request: Request; params: { professionalId: string } }) => Promise<Response>;
let pedido = 0;
async function chamar(
  rota: "calendar" | "sync",
  o: { token?: string | null; chave?: string | null; corpo?: unknown } = {},
) {
  const token = o.token === undefined ? "h.p.token-prof" : o.token;
  const chave = o.chave === undefined ? `pedido-${++pedido}` : o.chave;
  const mod =
    rota === "calendar"
      ? await import("@/routes/api/professionals/$professionalId/google-calendar/calendar")
      : await import("@/routes/api/professionals/$professionalId/google-calendar/sync");
  const handlers = (
    mod.Route as unknown as {
      options: { server: { handlers: Record<string, Handler> } };
    }
  ).options.server.handlers;
  const metodo = rota === "calendar" ? "PATCH" : "POST";
  // chave null = pedido sem o cabeçalho Idempotency-Key
  const headers: Record<string, string> = chave === null ? {} : { "idempotency-key": chave };
  if (token) headers.authorization = `Bearer ${token}`;
  return handlers[metodo]!({
    request: new Request(`https://brizu.test/api/professionals/${PROF}/google-calendar/${rota}`, {
      method: metodo,
      headers,
      body:
        rota === "calendar" ? JSON.stringify(o.corpo ?? { calendarId: "cal-trabalho" }) : undefined,
    }),
    params: { professionalId: PROF },
  });
}

// a 1ª importação das rotas (zod, auth-api) é lenta sob carga: aquecida fora
// dos testes, para nenhum estourar o tempo e vazar trabalho para o seguinte
beforeAll(async () => {
  await import("@/routes/api/professionals/$professionalId/google-calendar/calendar");
  await import("@/routes/api/professionals/$professionalId/google-calendar/sync");
  await import("@/lib/quest/google-calendar-api.server");
}, 60_000);

beforeEach(() => {
  vi.stubEnv("SUPABASE_URL", "https://supabase.test");
  vi.stubEnv("SUPABASE_PUBLISHABLE_KEY", "chave-publica-de-teste");
  estado.tokens = { "h.p.token-prof": "prof-user", "h.p.token-estranho": "estranho" };
  estado.conectado = false;
  estado.tokenLido = null;
  estado.estadoLido = "CONNECTED";
  estado.falhaLista = null;
  estado.reconciliar.mockReset().mockResolvedValue({ ok: true });
  estado.vigiar.mockReset().mockResolvedValue({ ok: true });
  // sessão do usuário (RLS): o profissional e o vínculo com a loja
  estado.usuario = makeSupabaseMock(
    { professionals: [{ id: PROF, shop_id: LOJA, user_id: "prof-user" }] },
    { rpc: { is_shop_member: () => false, is_shop_owner: () => false } },
  );
  estado.sb = makeSupabaseMock(
    {
      idempotency_keys: [],
      professional_calendar_tokens: [
        { professional_id: PROF, provider: "google", state: "CONNECTED", refresh_token_enc: null },
      ],
    },
    { gravar: true, unicas: { idempotency_keys: ["key"] } },
  );
});
afterEach(() => vi.unstubAllEnvs());

const resposta = () =>
  (estado.sb!.tabelas.idempotency_keys ?? []).map((l) => [l.key, l.response_status]);

describe.each(["calendar", "sync"] as const)("%s: Google não conectado é transitório", (rota) => {
  it("409 NOT_CONFIGURED não fica gravado: conectar e repetir a mesma chave executa", async () => {
    const r = await chamar(rota, { chave: "conecta-depois" });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: { code: "NOT_CONFIGURED" } });
    // nenhuma resposta final gravada na chave
    expect(resposta().filter(([, s]) => s != null)).toEqual([]);
    estado.conectado = true;
    const retry = await chamar(rota, { chave: "conecta-depois" });
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({ ok: true, data: { state: "CONNECTED" } });
  });

  it("sucesso fica gravado: repetir a mesma chave devolve a resposta sem refazer", async () => {
    estado.conectado = true;
    expect((await chamar(rota, { chave: "uma-vez" })).status).toBe(200);
    expect((await chamar(rota, { chave: "uma-vez" })).status).toBe(200);
    if (rota === "sync") expect(estado.reconciliar).toHaveBeenCalledTimes(1);
    expect(resposta()).toEqual([[`gcal:${rota}:${PROF}:prof-user:uma-vez`, 200]]);
  });

  it("sem sessão: 401; usuário sem vínculo com o profissional/loja: 403", async () => {
    estado.conectado = true;
    expect((await chamar(rota, { token: null })).status).toBe(401);
    expect((await chamar(rota, { token: "h.p.token-estranho" })).status).toBe(403);
    expect(estado.reconciliar).not.toHaveBeenCalled();
    expect(resposta()).toEqual([]);
  });

  // a chave é exigida e validada pelo helper REAL (withIdempotency): sem ela,
  // nada roda e nada é gravado em idempotency_keys
  it.each([
    ["sem o cabeçalho", null],
    ["vazia", "   "],
    ["com mais de 200 caracteres", "a".repeat(201)],
    ["com caractere fora do permitido", "chave com espaço/barra"],
  ] as const)("chave de idempotência %s: 400 e nada executado", async (_n, chave) => {
    estado.conectado = true;
    const r = await chamar(rota, { chave });
    expect(r.status).toBe(400);
    expect(JSON.stringify(await r.json())).toContain("idempotency_key_required");
    expect(estado.reconciliar).not.toHaveBeenCalled();
    expect(estado.vigiar).not.toHaveBeenCalled();
    expect(estado.sb!.chamadas.filter((c) => c.operacao !== "select")).toEqual([]);
  });
});

describe("sync: limites do withIdempotency real", () => {
  it("resposta final não gravada (falha no banco): a repetição da mesma chave executa de novo", async () => {
    // comportamento documentado em storeIdempotentResponse: não dá para desfazer
    // a sincronização já feita, então a falha só é registrada
    estado.conectado = true;
    estado.sb = makeSupabaseMock(
      {
        idempotency_keys: [],
        professional_calendar_tokens: [
          {
            professional_id: PROF,
            provider: "google",
            state: "CONNECTED",
            refresh_token_enc: null,
          },
        ],
      },
      {
        gravar: true,
        unicas: { idempotency_keys: ["key"] },
        erros: { "idempotency_keys.update": { message: "falha ao gravar" } },
      },
    );
    expect((await chamar("sync", { chave: "nao-gravou" })).status).toBe(200);
    expect((await chamar("sync", { chave: "nao-gravou" })).status).toBe(200);
    expect(estado.reconciliar).toHaveBeenCalledTimes(2);
  });

  // duas chamadas simultâneas com a MESMA chave; a reconciliação espera numa
  // barreira até as duas terem entrado na rota
  async function corrida() {
    estado.conectado = true;
    let liberar!: () => void;
    const barreira = new Promise<void>((r) => (liberar = r));
    estado.reconciliar.mockImplementation(async () => {
      await barreira;
      return { ok: true };
    });
    const a = chamar("sync", { chave: "corrida" });
    const b = chamar("sync", { chave: "corrida" });
    await vi.waitFor(() => expect(estado.reconciliar.mock.calls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    liberar();
    return Promise.all([a, b]);
  }

  it("corrida com a mesma chave: as duas chamadas terminam (o cenário roda)", async () => {
    const [ra, rb] = await corrida();
    // uma executa; a outra encontra a reserva e recebe "em andamento"
    expect([ra.status, rb.status].sort()).toEqual([200, 409]);
    const perdedora = ra.status === 409 ? ra : rb;
    expect(perdedora.headers.get("retry-after")).toBe("2");
    expect(await perdedora.json()).toMatchObject({ error: { code: "IDEMPOTENCY_IN_PROGRESS" } });
  });

  // Antes era `it.fails`: requireIdempotencyKey fazia select e depois insert, e
  // quem perdia o insert executava mesmo assim — duas chamadas simultâneas com
  // a mesma chave sincronizavam com o Google DUAS vezes. Corrigido com a
  // reserva atômica (o insert na chave primária decide quem executa).
  it("corrida com a mesma chave: a sincronização roda UMA vez só", async () => {
    await corrida();
    expect(estado.reconciliar).toHaveBeenCalledTimes(1);
  });
});

describe("sync: token expirado é transitório", () => {
  it("409 TOKEN_EXPIRED não fica gravado: reconectar e repetir a mesma chave sincroniza", async () => {
    estado.conectado = true;
    estado.reconciliar.mockRejectedValueOnce(new Error("TOKEN_EXPIRED"));
    const r = await chamar("sync", { chave: "reconecta" });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: { code: "TOKEN_EXPIRED" } });
    expect(resposta().filter(([, s]) => s != null)).toEqual([]);
    const retry = await chamar("sync", { chave: "reconecta" });
    expect(retry.status).toBe(200);
    expect(estado.reconciliar).toHaveBeenCalledTimes(2);
  });

  // Achado por este teste e corrigido no sync.ts: o recibo final só vale para
  // a conexão lida no início (e não DISCONNECTING); se o profissional reconecta
  // durante a releitura, nada é confirmado (503 SYNC_STATE_UNCONFIRMED).
  it("reconexão durante a sincronização: a conexão nova não recebe o recibo da velha", async () => {
    estado.conectado = true;
    estado.tokenLido = "conexao-velha";
    estado.sb!.tabelas.professional_calendar_tokens![0]!.refresh_token_enc = "conexao-velha";
    estado.reconciliar.mockImplementation(async () => {
      // durante a releitura, o profissional reconectou
      estado.sb!.tabelas.professional_calendar_tokens![0]!.refresh_token_enc = "conexao-nova";
      return { ok: true };
    });
    const r = await chamar("sync", { chave: "reconectou-no-meio" });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: "SYNC_STATE_UNCONFIRMED" } });
    expect(resposta().filter(([, s]) => s != null)).toEqual([]);
    expect(estado.sb!.tabelas.professional_calendar_tokens![0]).not.toHaveProperty(
      "last_synced_at",
    );
  });

  // Achado por este teste e corrigido no src (1e21138): conexão já em DISCONNECTING não sincroniza.
  it("conexão lida já em DISCONNECTING não fala com o Google", async () => {
    estado.conectado = true;
    estado.estadoLido = "DISCONNECTING";
    estado.sb!.tabelas.professional_calendar_tokens![0]!.state = "DISCONNECTING";
    const r = await chamar("sync", { chave: "lida-desconectando" });
    expect(r.status).toBe(409);
    expect(await r.json()).toMatchObject({ error: { code: "DISCONNECTING" } });
    expect(resposta().filter(([, s]) => s != null)).toEqual([]);
    expect(estado.vigiar).not.toHaveBeenCalled();
    expect(estado.reconciliar).not.toHaveBeenCalled();
  });

  it("conexão sendo removida (DISCONNECTING): o recibo não a ressuscita como CONNECTED", async () => {
    estado.conectado = true;
    estado.sb!.tabelas.professional_calendar_tokens![0]!.state = "DISCONNECTING";
    const r = await chamar("sync", { chave: "desconectando" });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: "SYNC_STATE_UNCONFIRMED" } });
    expect(estado.sb!.tabelas.professional_calendar_tokens![0]).toMatchObject({
      state: "DISCONNECTING",
    });
    expect(estado.sb!.tabelas.professional_calendar_tokens![0]).not.toHaveProperty(
      "last_synced_at",
    );
  });

  it.each([
    [
      "erro ao gravar o recibo",
      { erros: { "professional_calendar_tokens.update": { message: "x" } } },
    ],
    ["ACK vazio do recibo", { vazios: ["professional_calendar_tokens.update"] }],
  ] as const)(
    "%s: 503 SYNC_STATE_UNCONFIRMED, nada gravado na chave; o retry confirma",
    async (_n, falha) => {
      estado.conectado = true;
      const montar = (comFalha: boolean) =>
        makeSupabaseMock(
          {
            idempotency_keys: estado.sb?.tabelas.idempotency_keys ?? [],
            professional_calendar_tokens: [
              {
                professional_id: PROF,
                provider: "google",
                state: "CONNECTED",
                refresh_token_enc: null,
              },
            ],
          },
          { gravar: true, unicas: { idempotency_keys: ["key"] }, ...(comFalha ? falha : {}) },
        );
      estado.sb = montar(true);
      const r = await chamar("sync", { chave: "recibo-falhou" });
      expect(r.status).toBe(503);
      expect(await r.json()).toMatchObject({ error: { code: "SYNC_STATE_UNCONFIRMED" } });
      expect(resposta().filter(([, s]) => s != null)).toEqual([]);
      estado.sb = montar(false);
      const retry = await chamar("sync", { chave: "recibo-falhou" });
      expect(retry.status).toBe(200);
      expect(estado.sb.tabelas.professional_calendar_tokens![0]).toHaveProperty("last_synced_at");
    },
  );

  it("sincronização em andamento (adiada/pendente) também é transitória", async () => {
    estado.conectado = true;
    for (const [nome, parcial] of [
      ["adiada", { ok: true, adiada: true }],
      ["pendente", { ok: true, pendente: true }],
    ] as const) {
      estado.reconciliar.mockResolvedValueOnce(parcial);
      const chave = `andamento-${nome}`;
      const r = await chamar("sync", { chave });
      expect(r.status).toBe(409);
      expect(await r.json()).toMatchObject({ error: { code: "SYNC_IN_PROGRESS" } });
      expect((await chamar("sync", { chave })).status).toBe(200);
    }
  });
});

describe("calendar: escolha do calendário", () => {
  it("calendário que não é do profissional: 400 e nada gravado", async () => {
    estado.conectado = true;
    const r = await chamar("calendar", { corpo: { calendarId: "cal-de-outra-pessoa" } });
    expect(r.status).toBe(400);
    expect(await r.json()).toMatchObject({ error: { code: "INVALID_CALENDAR" } });
    expect(estado.sb!.tabelas.professional_calendar_tokens![0]).not.toHaveProperty("calendar_id");
  });

  it("calendário do profissional: gravado com o nome", async () => {
    estado.conectado = true;
    expect((await chamar("calendar")).status).toBe(200);
    expect(estado.sb!.tabelas.professional_calendar_tokens![0]).toMatchObject({
      calendar_id: "cal-trabalho",
      calendar_name: "Trabalho",
    });
  });

  // Achado por este teste e corrigido no src: a escolha só é dada como salva
  // com a linha confirmada; sem confirmação, 503 transitório (nada gravado na
  // chave) e repetir a mesma chave tenta de novo.
  it.each([
    ["erro na gravação", { erros: { "professional_calendar_tokens.update": { message: "rls" } } }],
    ["ACK vazio (RLS barrou)", { vazios: ["professional_calendar_tokens.update"] }],
  ] as const)(
    "%s: 503 CALENDAR_NOT_SAVED, nada gravado na chave; o retry salva",
    async (_n, falha) => {
      estado.conectado = true;
      const montar = (comFalha: boolean) =>
        makeSupabaseMock(
          {
            idempotency_keys: estado.sb?.tabelas.idempotency_keys ?? [],
            professional_calendar_tokens: [
              {
                professional_id: PROF,
                provider: "google",
                state: "CONNECTED",
                refresh_token_enc: null,
              },
            ],
          },
          { gravar: true, unicas: { idempotency_keys: ["key"] }, ...(comFalha ? falha : {}) },
        );
      estado.sb = montar(true);
      const r = await chamar("calendar", { chave: "grava-falha" });
      expect(r.status).toBe(503);
      expect(await r.json()).toMatchObject({ error: { code: "CALENDAR_NOT_SAVED" } });
      expect(resposta().filter(([, s]) => s != null)).toEqual([]);
      // a gravação volta a funcionar: a mesma chave executa e salva
      estado.sb = montar(false);
      const retry = await chamar("calendar", { chave: "grava-falha" });
      expect(retry.status).toBe(200);
      expect(estado.sb.tabelas.professional_calendar_tokens![0]).toMatchObject({
        calendar_id: "cal-trabalho",
      });
    },
  );

  it("reconexão no meio (a conexão gravada mudou desde a leitura): 503 CALENDAR_NOT_SAVED, nada gravado", async () => {
    estado.conectado = true;
    // a rota leu a conexão "velha"; antes do UPDATE o profissional reconectou
    estado.tokenLido = "conexao-velha";
    estado.sb!.tabelas.professional_calendar_tokens![0]!.refresh_token_enc = "conexao-nova";
    const r = await chamar("calendar", { chave: "reconectou" });
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: "CALENDAR_NOT_SAVED" } });
    expect(estado.sb!.tabelas.professional_calendar_tokens![0]).not.toHaveProperty("calendar_id");
    expect(resposta().filter(([, s]) => s != null)).toEqual([]);
  });

  it("desconectando: a escolha não é gravada sobre uma conexão sendo removida", async () => {
    estado.conectado = true;
    estado.sb!.tabelas.professional_calendar_tokens![0]!.state = "DISCONNECTING";
    const r = await chamar("calendar", { chave: "desconectando" });
    expect(r.status).toBe(503);
    expect(estado.sb!.tabelas.professional_calendar_tokens![0]).not.toHaveProperty("calendar_id");
  });

  it.each([
    ["rede fora", "fetch failed", 503, "GOOGLE_UNAVAILABLE"],
    ["token expirado (pede reconexão)", "TOKEN_EXPIRED", 409, "TOKEN_EXPIRED"],
  ] as const)(
    "listagem do Google falhando (%s): erro transitório, nada gravado; o retry executa",
    async (_n, mensagem, status, codigo) => {
      estado.conectado = true;
      estado.falhaLista = new Error(mensagem);
      const r = await chamar("calendar", { chave: "google-fora" });
      expect(r.status).toBe(status);
      expect(await r.json()).toMatchObject({ error: { code: codigo } });
      expect(resposta().filter(([, s]) => s != null)).toEqual([]);
      expect(estado.sb!.tabelas.professional_calendar_tokens![0]).not.toHaveProperty("calendar_id");
      estado.falhaLista = null;
      const retry = await chamar("calendar", { chave: "google-fora" });
      expect(retry.status).toBe(200);
    },
  );

  it("401 do Google com a conexão já trocada (reconectou no meio): 503, não pede reconexão, nada gravado", async () => {
    estado.conectado = true;
    estado.falhaLista = new Error("TOKEN_EXPIRED");
    // a 1ª leitura vê a conexão velha; ao reler depois do 401, já é outra
    let leituras = 0;
    const gcal = await import("@/lib/quest/google-calendar-api.server");
    const original = gcal.getCalendarTokenRow;
    vi.spyOn(gcal, "getCalendarTokenRow").mockImplementation(async (...a) => {
      leituras++;
      estado.tokenLido = leituras === 1 ? "conexao-velha" : "conexao-nova";
      return original(...a);
    });
    const r = await chamar("calendar", { chave: "trocou" });
    expect(leituras).toBeGreaterThanOrEqual(2);
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: { code: "GOOGLE_UNAVAILABLE" } });
    expect(estado.sb!.tabelas.professional_calendar_tokens![0]).not.toHaveProperty("calendar_id");
    expect(resposta().filter(([, s]) => s != null)).toEqual([]);
    vi.restoreAllMocks();
  });

  it("corpo sem calendarId: 400 antes de qualquer consulta ao Google", async () => {
    estado.conectado = true;
    expect((await chamar("calendar", { corpo: {} })).status).toBe(400);
    expect(resposta()).toEqual([]);
  });
});
