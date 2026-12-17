/**
 * Reserva da Sofia com marcador por mensagem (src/lib/sofia/sofia-reserva.server.ts).
 * A regra do marcador (trava da mensagem, casamento pelo conteúdo, ordinal,
 * execução, atomicidade com a reserva) é do banco e está provada em
 * tests/sql/sofia-reserva-por-mensagem-comportamento.sql; aqui, o que o app faz
 * com cada resposta da RPC sofia_reservar_por_mensagem, pelo mock único.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { makeSupabaseMock } from "../setup/supabase-mock";
import { reservarPelaSofia, type PedidoDaSofia } from "@/lib/sofia/sofia-reserva.server";

type Linha = Record<string, unknown>;
let resposta: unknown;
let sb: ReturnType<typeof makeSupabaseMock>;

const linha = (extra: Linha) => [
  {
    ok: true,
    reserva_id: "ag-1",
    profissional_id: "prof-1",
    erro: null,
    situacao: "nova",
    status_reserva: "confirmed",
    pacote_consumido: false,
    sessoes_restantes: null,
    pacote_erro: null,
    atendidos: null,
    ...extra,
  },
];

const pedido: PedidoDaSofia = {
  mensagemId: "msg-1",
  execucao: "exec-1",
  shopId: "loja-1",
  professionalId: null,
  serviceId: "serv-1",
  clientId: "cli-1",
  startsAt: "2026-12-05T13:00:00.000Z",
  endsAt: "2026-12-05T13:30:00.000Z",
  price: 50,
  notes: "Agendado via Sofia (WhatsApp, qualquer profissional)",
};

beforeEach(() => {
  resposta = linha({});
  sb = makeSupabaseMock({}, { rpc: { sofia_reservar_por_mensagem: () => resposta } });
});

const reservar = () =>
  reservarPelaSofia(sb as unknown as Parameters<typeof reservarPelaSofia>[0], pedido);

describe("reserva da Sofia por mensagem", () => {
  it("envia à RPC a mensagem, a execução e o pedido (sem profissional = qualquer)", async () => {
    await reservar();
    expect(sb.chamadasRpc).toEqual([
      {
        nome: "sofia_reservar_por_mensagem",
        args: {
          _message_id: "msg-1",
          _execucao: "exec-1",
          _shop_id: "loja-1",
          _professional_id: null,
          _service_id: "serv-1",
          _client_id: "cli-1",
          _starts_at: "2026-12-05T13:00:00.000Z",
          _ends_at: "2026-12-05T13:30:00.000Z",
          _price: 50,
          _notes: "Agendado via Sofia (WhatsApp, qualquer profissional)",
          _pessoa: null,
          _so_consultar: false,
        },
      },
    ]);
  });

  it.each([
    ["  Filho ", "Filho"],
    ["   ", null],
    [null, null],
  ])("outra pessoa %j chega à RPC como %j", async (outraPessoa, esperado) => {
    await reservarPelaSofia(sb as unknown as Parameters<typeof reservarPelaSofia>[0], {
      ...pedido,
      outraPessoa,
    });
    expect(sb.chamadasRpc[0].args).toMatchObject({ _pessoa: esperado });
  });

  it("nova: a reserva feita agora, com o profissional escolhido", async () => {
    expect(await reservar()).toEqual({
      situacao: "nova",
      appointmentId: "ag-1",
      professionalId: "prof-1",
      pacote: { consumido: false, sessoesRestantes: null, erro: null },
    });
  });

  it("já processada e viva: a mesma reserva, marcada como viva", async () => {
    resposta = linha({ situacao: "ja_processada", status_reserva: "pending" });
    expect(await reservar()).toEqual({
      situacao: "ja_processada",
      appointmentId: "ag-1",
      professionalId: "prof-1",
      viva: true,
      repeticao: false,
      status: "pending",
      pacote: { consumido: false, sessoesRestantes: null, erro: null },
    });
  });

  it.each(["canceled", "no_show", null])(
    "já processada com reserva %s (null = apagada): não está viva",
    async (status) => {
      resposta = linha({ situacao: "ja_processada", status_reserva: status });
      const r = await reservar();
      expect(r).toMatchObject({ situacao: "ja_processada", appointmentId: "ag-1", viva: false });
      expect((r as { status: string }).status).toBe(status ?? "apagada");
    },
  );

  it("consulta: pede à RPC só o marcador e traz 'sem_marcador' quando não há", async () => {
    resposta = linha({
      ok: false,
      reserva_id: null,
      situacao: "sem_marcador",
      status_reserva: null,
    });
    expect(
      await reservarPelaSofia(sb as unknown as Parameters<typeof reservarPelaSofia>[0], {
        ...pedido,
        clientId: null,
        soConsultar: true,
      }),
    ).toEqual({ situacao: "sem_marcador" });
    expect(sb.chamadasRpc[0].args).toMatchObject({ _so_consultar: true, _client_id: null });
  });

  it("repetição na mesma execução: a reserva já feita, sinalizada como repetição", async () => {
    resposta = linha({ situacao: "ja_processada", erro: "repeticao" });
    expect(await reservar()).toMatchObject({
      situacao: "ja_processada",
      appointmentId: "ag-1",
      viva: true,
      repeticao: true,
    });
  });

  it("pedido diferente: não reserva e traz o que já foi atendido nesta mensagem", async () => {
    resposta = linha({
      ok: false,
      reserva_id: null,
      profissional_id: null,
      erro: "mensagem_ja_atendida",
      situacao: "pedido_diferente",
      status_reserva: null,
      atendidos: [
        {
          service_id: "serv-1",
          starts_at: "2026-12-05T13:00:00+00:00",
          professional_id: "prof-1",
          appointment_id: "ag-1",
          status: "canceled",
        },
      ],
    });
    expect(await reservar()).toEqual({
      situacao: "pedido_diferente",
      atendidos: [
        {
          serviceId: "serv-1",
          startsAt: "2026-12-05T13:00:00+00:00",
          professionalId: "prof-1",
          appointmentId: "ag-1",
          status: "canceled",
        },
      ],
    });
  });

  it.each(["nova", "ja_processada"])(
    "%s: o resultado do pacote (debitado na transação da reserva) chega a quem chama",
    async (situacao) => {
      resposta = linha({
        situacao,
        pacote_consumido: true,
        sessoes_restantes: 2,
        pacote_erro: null,
      });
      expect(await reservar()).toMatchObject({
        situacao,
        pacote: { consumido: true, sessoesRestantes: 2, erro: null },
      });
    },
  );

  it("pacote não aplicado: o erro do pacote chega a quem chama", async () => {
    resposta = linha({ pacote_consumido: false, pacote_erro: "depleted" });
    expect(await reservar()).toMatchObject({
      situacao: "nova",
      pacote: { consumido: false, erro: "depleted" },
    });
  });

  it("recusa da reserva (slot_taken) chega como recusa, no formato das RPCs de reserva", async () => {
    resposta = linha({
      ok: false,
      reserva_id: null,
      profissional_id: null,
      erro: "slot_taken",
      status_reserva: null,
    });
    expect(await reservar()).toEqual({
      situacao: "falhou",
      outcome: expect.objectContaining({ ok: false, error: "slot_taken" }),
    });
  });

  it.each(["nova", "ja_processada"])(
    "linha '%s' sem reserva não é tratada como sucesso",
    async (situacao) => {
      resposta = linha({ situacao, reserva_id: null });
      expect(await reservar()).toMatchObject({ situacao: "falhou" });
    },
  );

  it("erro do banco (rede) é falha temporária, sem reserva", async () => {
    sb = makeSupabaseMock(
      {},
      {
        rpc: {
          sofia_reservar_por_mensagem: () => ({
            data: null,
            error: { message: "connection reset", code: "08006" },
          }),
        },
      },
    );
    const r = await reservar();
    expect(r).toEqual({
      situacao: "falhou",
      outcome: expect.objectContaining({ ok: false, error: "book_failed", temporario: true }),
    });
  });

  it("resposta vazia é falha temporária", async () => {
    resposta = [];
    expect(await reservar()).toEqual({
      situacao: "falhou",
      outcome: expect.objectContaining({ ok: false, temporario: true }),
    });
  });
});
