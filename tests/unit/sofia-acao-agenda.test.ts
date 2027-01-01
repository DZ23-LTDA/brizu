/**
 * Agendar, cancelar e remarcar pela Sofia com botão (migração 20261124001990):
 * a prévia normaliza o pedido no servidor (preço e duração do serviço
 * cadastrado; cliente da própria conta no contexto de cliente) e o clique só
 * executa depois de consumir o nonce, pela função de agenda certa para o
 * contexto, com o ator da SESSÃO. Recusa do banco, erro ou plano sem agenda:
 * nada é executado.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const st = vi.hoisted(() => ({
  rpc: vi.fn(),
  tabelas: {} as Record<string, unknown>,
}));

function consultaDe(tabela: string) {
  const q = {
    select: () => q,
    eq: () => q,
    in: () => q,
    limit: () => q,
    maybeSingle: async () => ({ data: st.tabelas[tabela] ?? null, error: null }),
  };
  return q;
}

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: st.rpc, from: (t: string) => consultaDe(t) },
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/google/google-calendar.server", () => ({
  upsertEventForAppointment: vi.fn(),
  deleteEventForAppointment: vi.fn(),
}));

import {
  ESPERA_REGISTRO_MS,
  executarAcaoSofia,
  PreviaRecusada,
  prepararAgendar,
  prepararRemarcar,
} from "@/lib/sofia/sofia-acao-agenda.server";

const escopo = {
  shopId: "11111111-1111-4111-8111-111111111111",
  userId: "22222222-2222-4222-8222-222222222222",
  threadId: "33333333-3333-4333-8333-333333333333",
};
const NONCE = "44444444-4444-4444-8444-444444444444";
// o tipo do cliente da pessoa é o do supabase-js; aqui basta o rpc simulado
const executar = (nonce: string, p: unknown) => executarAcaoSofia(escopo, nonce, p as never);
const pessoa = () => ({
  rpc: vi.fn(async () => ({ data: [{ ok: true, error: null }], error: null })),
});

const consumo = (contexto: string, acao: string, pedido: Record<string, unknown>) => ({
  data: [{ ok: true, motivo: null, contexto, acao, pedido }],
  error: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  st.rpc.mockReset();
  // resposta padrão (ex.: o registro do desfecho)
  st.rpc.mockResolvedValue({ data: true, error: null });
  // a conversa é da pessoa e da loja; o serviço segue como na prévia
  st.tabelas = {
    sofia_threads: { id: escopo.threadId },
    services: { name: "Corte", price: 90, duration_minutes: 45 },
  };
});

describe("prévia (normalizada no servidor)", () => {
  it("agendar: preço e duração do serviço cadastrado; o fim é calculado", async () => {
    st.tabelas = {
      services: { name: "Corte", price: 90, duration_minutes: 45 },
      professionals: { name: "Ana" },
      clients: { name: "Bia" },
    };
    const r = await prepararAgendar(
      escopo,
      "owner",
      {
        professional_id: "p1",
        service_id: "s1",
        starts_at: "2026-12-10T15:00:00-03:00",
        client_id: "c1",
      },
      null,
    );
    expect(r.pedido).toEqual({
      professional_id: "p1",
      service_id: "s1",
      client_id: "c1",
      starts_at: "2026-12-10T18:00:00.000Z",
      ends_at: "2026-12-10T18:45:00.000Z",
      price: 90,
      notes: null,
    });
  });

  it("agendar: o preço e a duração próprios do profissional valem no lugar dos do serviço", async () => {
    st.tabelas = {
      services: {
        name: "Corte",
        price: 90,
        duration_minutes: 45,
        professional_services: [{ price: 120, duration_minutes: 60 }],
      },
      professionals: { name: "Ana" },
      clients: { name: "Bia" },
    };
    const r = await prepararAgendar(
      escopo,
      "owner",
      {
        professional_id: "p1",
        service_id: "s1",
        starts_at: "2026-12-10T15:00:00-03:00",
        client_id: "c1",
      },
      null,
    );
    expect(r.pedido).toMatchObject({ price: 120, ends_at: "2026-12-10T19:00:00.000Z" });
  });

  it("agendar como cliente: sempre a própria conta, nunca o client_id do modelo", async () => {
    st.tabelas = {
      services: { name: "Corte", price: 90, duration_minutes: 30 },
      professionals: { name: "Ana" },
      clients: { name: "Eu" },
    };
    const r = await prepararAgendar(
      escopo,
      "customer",
      {
        professional_id: "p1",
        service_id: "s1",
        starts_at: "2026-12-10T15:00:00Z",
        client_id: "outro",
      },
      "minha-conta",
    );
    expect(r.pedido.client_id).toBe("minha-conta");
    await expect(
      prepararAgendar(
        escopo,
        "customer",
        { professional_id: "p1", service_id: "s1", starts_at: "2026-12-10T15:00:00Z" },
        null,
      ),
    ).rejects.toBeInstanceOf(PreviaRecusada);
  });

  it("serviço de outra loja (não achado) ou data inválida: recusa", async () => {
    st.tabelas = {};
    await expect(
      prepararAgendar(
        escopo,
        "owner",
        {
          professional_id: "p1",
          service_id: "s1",
          starts_at: "2026-12-10T15:00:00Z",
          client_id: "c1",
        },
        null,
      ),
    ).rejects.toMatchObject({ motivo: "service_not_found" });
    await expect(
      prepararAgendar(
        escopo,
        "owner",
        { professional_id: "p1", service_id: "s1", starts_at: "amanhã", client_id: "c1" },
        null,
      ),
    ).rejects.toMatchObject({ motivo: "invalid_date" });
  });

  it("remarcar: prepara com o profissional do atendimento (o banco mantém a duração)", async () => {
    st.tabelas = {
      appointments: {
        id: "a1",
        client_id: "c1",
        service_id: "s1",
        professional_id: "p1",
        starts_at: "2026-12-10T18:00:00Z",
        ends_at: "2026-12-10T18:30:00Z",
        status: "confirmed",
        services: { name: "Corte" },
        professionals: { name: "Ana" },
        clients: { name: "Bia" },
      },
    };
    const r = await prepararRemarcar(
      escopo,
      "reception",
      { appointment_id: "a1", starts_at: "2026-12-11T13:00:00Z" },
      null,
    );
    expect(r.pedido).toEqual({
      appointment_id: "a1",
      professional_id: "p1",
      starts_at: "2026-12-11T13:00:00.000Z",
      // o estado que a prévia mostrou: o clique só move se ainda for este
      esperado: {
        professional_id: "p1",
        starts_at: "2026-12-10T18:00:00.000Z",
        ends_at: "2026-12-10T18:30:00.000Z",
        status: "confirmed",
      },
    });
    expect(r.resumo.fim).toBe("2026-12-11T13:30:00.000Z");
  });
});

describe("execução pelo clique", () => {
  const pedidoAgendar = {
    professional_id: "p1",
    service_id: "s1",
    client_id: "c1",
    starts_at: "2026-12-10T18:00:00.000Z",
    ends_at: "2026-12-10T18:45:00.000Z",
    price: 90,
    notes: null,
  };

  it("conversa que não é da pessoa e da loja: nem o plano é consultado", async () => {
    st.tabelas = {};
    const p = pessoa();
    await expect(executar(NONCE, p)).resolves.toEqual({
      status: "not_done",
      motivo: "nao_encontrada",
    });
    expect(st.rpc).not.toHaveBeenCalled();
  });

  it("serviço mudou de preço depois da prévia: nada é agendado", async () => {
    st.tabelas.services = { name: "Corte", price: 120, duration_minutes: 45 };
    st.rpc
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce(consumo("owner", "agendar", pedidoAgendar));
    await expect(executar(NONCE, pessoa())).resolves.toMatchObject({
      status: "done",
      ok: false,
      error: "servico_mudou",
    });
    expect(st.rpc.mock.calls.map((c) => c[0])).not.toContain("book_appointment_admin_authorized");
  });

  it("plano sem agenda: nem consome o nonce, nada é executado", async () => {
    st.rpc.mockResolvedValueOnce({ data: false, error: null });
    const p = pessoa();
    await expect(executar(NONCE, p)).resolves.toEqual({
      status: "not_done",
      motivo: "plano_sem_agenda",
    });
    expect(st.rpc).toHaveBeenCalledOnce();
    expect(p.rpc).not.toHaveBeenCalled();
  });

  it("agendar pela equipe: book_appointment_admin_authorized com o ator da SESSÃO", async () => {
    st.rpc
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce(consumo("reception", "agendar", pedidoAgendar))
      .mockResolvedValueOnce({
        data: [{ ok: true, appointment_id: "a9", error: null }],
        error: null,
      });
    const p = pessoa();
    await expect(executar(NONCE.toUpperCase(), p)).resolves.toMatchObject({
      status: "done",
      acao: "agendar",
      ok: true,
      appointment_id: "a9",
    });
    expect(st.rpc).toHaveBeenNthCalledWith(2, "brizu_sofia_consumir_confirmacao_acao", {
      _nonce: NONCE,
      _shop_id: escopo.shopId,
      _user_id: escopo.userId,
      _thread_id: escopo.threadId,
    });
    expect(st.rpc).toHaveBeenNthCalledWith(3, "book_appointment_admin_authorized", {
      _actor_id: escopo.userId,
      _shop_id: escopo.shopId,
      _professional_id: "p1",
      _service_id: "s1",
      _client_id: "c1",
      _starts_at: pedidoAgendar.starts_at,
      _ends_at: pedidoAgendar.ends_at,
      _notes: undefined,
      _price: 90,
    });
    expect(p.rpc).not.toHaveBeenCalled();
  });

  it("agendar pelo cliente: book_appointment_customer com o token dele e a chave do nonce", async () => {
    st.rpc
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce(consumo("customer", "agendar", pedidoAgendar));
    const p = pessoa();
    await executar(NONCE, p);
    expect(p.rpc).toHaveBeenCalledWith(
      "book_appointment_customer",
      expect.objectContaining({ _client_id: "c1", _idempotency_key: `sofia-acao:${NONCE}` }),
    );
    // plano, consumo e o registro do desfecho; nenhum service_role para agendar
    expect(st.rpc.mock.calls.map((c) => c[0])).toEqual([
      "brizu_recurso_liberado",
      "brizu_sofia_consumir_confirmacao_acao",
      "brizu_sofia_registrar_resultado_acao",
    ]);
  });

  it("cancelar: com o token da própria pessoa; o desfecho fica gravado", async () => {
    st.rpc
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce(
        consumo("owner", "cancelar", { appointment_id: "a1", reason: "pediu" }),
      );
    const p = pessoa();
    await executar(NONCE, p);
    expect(p.rpc).toHaveBeenCalledWith("cancel_appointment", {
      _appointment_id: "a1",
      _reason: "pediu",
    });
    expect(st.rpc).toHaveBeenLastCalledWith("brizu_sofia_registrar_resultado_acao", {
      _nonce: NONCE,
      _shop_id: escopo.shopId,
      _user_id: escopo.userId,
      _thread_id: escopo.threadId,
      _resultado: { ok: true, error: null, appointment_id: null },
    });
  });

  // o atendimento como a prévia mostrou (e como está no banco, salvo nos testes de mudança)
  const ESPERADO = {
    professional_id: "p1",
    starts_at: "2026-12-10T18:00:00.000Z",
    ends_at: "2026-12-10T18:30:00.000Z",
    status: "confirmed",
  };
  const comAtendimento = (atual: Record<string, unknown> = ESPERADO) => {
    // o banco devolve timestamptz com +00:00: a comparação normaliza
    st.tabelas.appointments = { ...atual, starts_at: "2026-12-10T18:00:00+00:00" };
    if (atual !== ESPERADO) st.tabelas.appointments = atual;
  };

  it("remarcar pela equipe: brizu_mover_atendimento com o token da pessoa; códigos traduzidos", async () => {
    comAtendimento();
    const pedido = {
      appointment_id: "a1",
      professional_id: "p1",
      starts_at: "2026-12-11T13:00:00.000Z",
      esperado: ESPERADO,
    };
    st.rpc
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce(consumo("reception", "remarcar", pedido));
    const p = {
      rpc: vi.fn(async () => ({ data: { ok: false, code: "HORARIO_OCUPADO" }, error: null })),
    };
    await expect(executar(NONCE, p)).resolves.toMatchObject({
      status: "done",
      acao: "remarcar",
      ok: false,
      error: "slot_taken",
    });
    expect(p.rpc).toHaveBeenCalledWith("brizu_mover_atendimento", {
      _appointment_id: "a1",
      _professional_id: "p1",
      _starts_at: pedido.starts_at,
      _profissional_visto: ESPERADO.professional_id,
      _inicio_visto: ESPERADO.starts_at,
    });
  });

  it.each([
    [{ code: "CONFLITO_GOOGLE" }, "conflito_google"],
    [{ code: "FORA_DO_EXPEDIENTE" }, "fora_do_expediente"],
    [
      { code: "INTERVALO_SESSOES", sessao: "2026-12-05", primeira_data: "2026-12-15" },
      "intervalo_sessoes:2026-12-15",
    ],
  ])(
    "remarcar pela equipe: %o vira %s e a Sofia nunca confirma o aviso (20261124002320/2370)",
    async (recusa, erro) => {
      comAtendimento();
      const pedido = {
        appointment_id: "a1",
        professional_id: "p1",
        starts_at: "2026-12-11T13:00:00.000Z",
        esperado: ESPERADO,
      };
      st.rpc
        .mockResolvedValueOnce({ data: true, error: null })
        .mockResolvedValueOnce(consumo("reception", "remarcar", pedido));
      const p = {
        rpc: vi.fn(async () => ({ data: { ok: false, ...recusa }, error: null })),
      };
      await expect(executar(NONCE, p)).resolves.toMatchObject({ ok: false, error: erro });
      // igualdade exata: nenhum _confirmar_* vai ao banco
      expect(p.rpc).toHaveBeenCalledWith("brizu_mover_atendimento", {
        _appointment_id: "a1",
        _professional_id: "p1",
        _starts_at: pedido.starts_at,
        _profissional_visto: ESPERADO.professional_id,
        _inicio_visto: ESPERADO.starts_at,
      });
    },
  );

  it("remarcar pelo cliente: reschedule_appointment_authorized com o token dele (002000)", async () => {
    comAtendimento();
    st.rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce(
      consumo("customer", "remarcar", {
        appointment_id: "a1",
        professional_id: "p1",
        starts_at: "x",
        esperado: ESPERADO,
      }),
    );
    const p = {
      rpc: vi.fn(async () => ({
        data: [{ ok: false, error: "reschedule_window_closed" }],
        error: null,
      })),
    };
    await expect(executar(NONCE, p)).resolves.toMatchObject({
      ok: false,
      error: "reschedule_window_closed",
    });
    expect(p.rpc).toHaveBeenCalledWith("reschedule_appointment_authorized", {
      _appointment_id: "a1",
      _starts_at: "x",
    });
    expect(p.rpc).not.toHaveBeenCalledWith("brizu_mover_atendimento", expect.anything());
  });

  it.each([
    ["outro profissional", { ...ESPERADO, professional_id: "p2" }],
    ["outro horário", { ...ESPERADO, starts_at: "2026-12-10T19:00:00.000Z" }],
    ["outra duração", { ...ESPERADO, ends_at: "2026-12-10T18:45:00.000Z" }],
    ["já cancelado", { ...ESPERADO, status: "cancelled" }],
  ])(
    "remarcar com o atendimento mudado depois da prévia (%s): nada é movido",
    async (_caso, atual) => {
      comAtendimento(atual);
      st.rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce(
        consumo("owner", "remarcar", {
          appointment_id: "a1",
          professional_id: "p1",
          starts_at: "2026-12-11T13:00:00.000Z",
          esperado: ESPERADO,
        }),
      );
      const p = pessoa();
      await expect(executar(NONCE, p)).resolves.toMatchObject({
        status: "done",
        ok: false,
        error: "pedido_desatualizado",
      });
      expect(p.rpc).not.toHaveBeenCalled();
      // o desfecho fica gravado (o clique seguinte mostra o mesmo)
      expect(st.rpc).toHaveBeenLastCalledWith(
        "brizu_sofia_registrar_resultado_acao",
        expect.objectContaining({
          _resultado: { ok: false, error: "pedido_desatualizado", appointment_id: null },
        }),
      );
    },
  );

  it("remarcar sem o estado esperado (prévia antiga) ou atendimento sumido: nada é movido", async () => {
    for (const [pedidoExtra, atual] of [
      [{}, ESPERADO],
      [{ esperado: ESPERADO }, null],
    ] as const) {
      st.tabelas.appointments = atual;
      st.rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce(
        consumo("owner", "remarcar", {
          appointment_id: "a1",
          professional_id: "p1",
          starts_at: "x",
          ...pedidoExtra,
        }),
      );
      const p = pessoa();
      await expect(executar(NONCE, p)).resolves.toMatchObject({ error: "pedido_desatualizado" });
      expect(p.rpc).not.toHaveBeenCalled();
    }
  });

  it("clique repetido num nonce já executado: mostra o desfecho gravado, nada é refeito", async () => {
    st.rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce({
      data: [
        {
          ok: false,
          motivo: "ja_usada",
          acao: "agendar",
          resultado: { ok: true, error: null, appointment_id: "a9" },
        },
      ],
      error: null,
    });
    const p = pessoa();
    await expect(executar(NONCE, p)).resolves.toMatchObject({
      status: "done",
      ok: true,
      appointment_id: "a9",
      repetido: true,
    });
    expect(p.rpc).not.toHaveBeenCalled();
  });

  it.each(["em_andamento", "resultado_desconhecido"])(
    "consumido sem desfecho (%s): nunca executa de novo",
    async (motivo) => {
      st.rpc
        .mockResolvedValueOnce({ data: true, error: null })
        .mockResolvedValueOnce({ data: [{ ok: false, motivo, acao: "agendar" }], error: null });
      const p = pessoa();
      await expect(executar(NONCE, p)).resolves.toEqual({ status: "not_done", motivo });
      expect(p.rpc).not.toHaveBeenCalled();
      expect(st.rpc.mock.calls.map((c) => c[0])).not.toContain("book_appointment_admin_authorized");
    },
  );

  it.each([
    [
      "exceção (resposta perdida)",
      async () => {
        throw new Error("timeout");
      },
    ],
    ["erro da agenda", async () => ({ data: null, error: { message: "boom", code: "XX000" } })],
    ["resposta sem ok", async () => ({ data: [{}], error: null })],
  ])(
    "agenda sem desfecho claro (%s): resultado_incerto GRAVADO; o clique seguinte mostra o mesmo",
    async (_caso, resposta) => {
      st.rpc
        .mockResolvedValueOnce({ data: true, error: null })
        .mockResolvedValueOnce(
          consumo("owner", "cancelar", { appointment_id: "a1", reason: null }),
        );
      const p = { rpc: vi.fn(resposta) };
      await expect(executar(NONCE, p)).resolves.toEqual({
        status: "error",
        motivo: "resultado_incerto",
      });
      expect(p.rpc).toHaveBeenCalledTimes(1);
      expect(st.rpc).toHaveBeenLastCalledWith(
        "brizu_sofia_registrar_resultado_acao",
        expect.objectContaining({
          _resultado: { ok: false, error: "resultado_incerto", appointment_id: null },
        }),
      );
    },
  );

  it("remarcar da equipe com resposta inválida do mover: resultado_incerto gravado", async () => {
    comAtendimento();
    st.rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce(
      consumo("owner", "remarcar", {
        appointment_id: "a1",
        professional_id: "p1",
        starts_at: "x",
        esperado: ESPERADO,
      }),
    );
    const p = { rpc: vi.fn(async () => ({ data: { code: "?" }, error: null })) };
    await expect(executar(NONCE, p)).resolves.toEqual({
      status: "error",
      motivo: "resultado_incerto",
    });
    expect(st.rpc).toHaveBeenLastCalledWith(
      "brizu_sofia_registrar_resultado_acao",
      expect.objectContaining({
        _resultado: expect.objectContaining({ error: "resultado_incerto" }),
      }),
    );
  });

  describe("gravação do desfecho (parte do uso único)", () => {
    const pausas = [...ESPERA_REGISTRO_MS];
    beforeEach(() => ESPERA_REGISTRO_MS.fill(0));
    afterEach(() => ESPERA_REGISTRO_MS.splice(0, ESPERA_REGISTRO_MS.length, ...pausas));
    const registros = () =>
      st.rpc.mock.calls.filter((c) => c[0] === "brizu_sofia_registrar_resultado_acao").length;

    it("falha passageira: tenta de novo e grava; nada de aviso", async () => {
      st.rpc
        .mockResolvedValueOnce({ data: true, error: null })
        .mockResolvedValueOnce(consumo("owner", "cancelar", { appointment_id: "a1", reason: null }))
        .mockResolvedValueOnce({ data: null, error: { message: "timeout" } })
        .mockResolvedValueOnce({ data: true, error: null });
      const r = await executar(NONCE, pessoa());
      expect(r).toMatchObject({ status: "done", ok: true });
      expect(r).not.toHaveProperty("registro_falhou");
      expect(registros()).toBe(2);
    });

    it("3 falhas: a ação aconteceu, a resposta diz que foi feita e que não se peça de novo", async () => {
      st.rpc
        .mockResolvedValueOnce({ data: true, error: null })
        .mockResolvedValueOnce(consumo("owner", "cancelar", { appointment_id: "a1", reason: null }))
        .mockResolvedValueOnce({ data: null, error: { message: "timeout" } })
        .mockRejectedValueOnce(new Error("rede"))
        .mockResolvedValueOnce({ data: null, error: { message: "timeout" } });
      const p = pessoa();
      await expect(executar(NONCE, p)).resolves.toMatchObject({
        status: "done",
        ok: true,
        registro_falhou: true,
      });
      expect(registros()).toBe(3);
      // executou uma vez só
      expect(p.rpc).toHaveBeenCalledTimes(1);
    });
  });

  it("cancelar com contexto de cliente: recusado no clique, sem cancel_appointment", async () => {
    st.rpc
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce(
        consumo("customer", "cancelar", { appointment_id: "a1", reason: null }),
      );
    const p = pessoa();
    await expect(executar(NONCE, p)).resolves.toMatchObject({
      status: "done",
      ok: false,
      error: "cancelamento_pelo_cliente_indisponivel",
    });
    expect(p.rpc).not.toHaveBeenCalled();
  });

  it("remarcar pela equipe: aceita a resposta do mover também em forma de linha", async () => {
    comAtendimento();
    st.rpc.mockResolvedValueOnce({ data: true, error: null }).mockResolvedValueOnce(
      consumo("owner", "remarcar", {
        appointment_id: "a1",
        professional_id: "p1",
        starts_at: "x",
        esperado: ESPERADO,
      }),
    );
    const p = { rpc: vi.fn(async () => ({ data: [{ ok: true }], error: null })) };
    await expect(executar(NONCE, p)).resolves.toMatchObject({ status: "done", ok: true });
  });

  it.each(["ja_usada", "vencida", "nao_encontrada", "sem_permissao", "pedido_alterado"])(
    "banco recusa (%s): nada é executado",
    async (motivo) => {
      st.rpc
        .mockResolvedValueOnce({ data: true, error: null })
        .mockResolvedValueOnce({ data: [{ ok: false, motivo }], error: null });
      const p = pessoa();
      await expect(executar(NONCE, p)).resolves.toEqual({
        status: "not_done",
        motivo,
      });
      expect(p.rpc).not.toHaveBeenCalled();
      expect(st.rpc).toHaveBeenCalledTimes(2);
    },
  );

  it("erro do banco no consumo: falha fechada", async () => {
    st.rpc
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "rede" } });
    const p = pessoa();
    await expect(executar(NONCE, p)).resolves.toEqual({
      status: "error",
      motivo: "confirmacao_indisponivel",
    });
    expect(p.rpc).not.toHaveBeenCalled();
  });

  it("fora do escopo do ator (42501): not_authorized", async () => {
    st.rpc
      .mockResolvedValueOnce({ data: true, error: null })
      .mockResolvedValueOnce(consumo("owner", "agendar", pedidoAgendar))
      .mockResolvedValueOnce({ data: null, error: { message: "not_authorized", code: "42501" } });
    await expect(executar(NONCE, pessoa())).resolves.toMatchObject({
      status: "done",
      ok: false,
      error: "not_authorized",
    });
  });
});
