import { readFileSync } from "node:fs";
import {
  convertToModelMessages,
  generateText,
  stepCountIs,
  tool,
  type ToolSet,
  type UIMessage,
} from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  FERRAMENTAS_COM_DADOS_PESSOAIS,
  REGRAS_DE_PRIVACIDADE_DO_CHAT,
  resolverDestinoDoEnvio,
  visaoDoModelo,
} from "@/lib/sofia/sofia-chat-visao-do-modelo";

/**
 * F27-4D: o chat do painel não manda ao provedor o telefone nem o nome completo
 * de cliente. A tela recebe a saída inteira; o modelo, a visão reduzida.
 */

const TEL = "11988887777";
const NOME = "Maria Aparecida Souza";
const NONCE = "11111111-2222-3333-4444-555555555555";
const PROIBIDO = [TEL, "Aparecida", "Souza", NONCE];

const brutas: Record<string, unknown> = {
  query_clients: [{ id: "c1", name: NOME, phone: TEL, visits: 12 }],
  query_client_context: {
    found: true,
    client: {
      id: "c1",
      name: NOME,
      phone: TEL,
      reliability_score: 90,
      no_shows: 0,
      completed: 12,
      last_visit_at: "2026-12-01T10:00:00Z",
      preferred_professional_id: "p1",
    },
    favorite_professional: { id: "p1", name: "Carlos Barbeiro", n: 5 },
    recent: [
      {
        starts_at: "2026-12-01T10:00:00Z",
        status: "completed",
        price: 50,
        service: "Corte",
        professional: "Carlos Barbeiro",
      },
    ],
    loyalty: { points: 10, cashback_brl: 2 },
  },
  send_whatsapp_message: {
    status: "pending_confirmation",
    preview: { to: `55${TEL}`, text: "Oi Maria, sentimos sua falta" },
    destinatario_nome: NOME,
    confirmation: { nonce: NONCE, expires_at: "2026-12-15T12:00:00Z" },
    note: "Prévia pronta.",
  },
  book_appointment: {
    status: "pending_confirmation",
    acao: "agendar",
    resumo: {
      servico: "Corte",
      profissional: "Carlos Barbeiro",
      cliente: NOME,
      inicio: "2026-12-16T13:00:00Z",
      fim: "2026-12-16T13:30:00Z",
      preco: 50,
    },
    confirmation: { nonce: NONCE, expires_at: "2026-12-15T12:00:00Z" },
    note: "Prévia pronta.",
  },
  cancel_appointment: {
    status: "pending_confirmation",
    acao: "cancelar",
    resumo: {
      servico: "Corte",
      profissional: "Carlos Barbeiro",
      cliente: NOME,
      inicio: "2026-12-16T13:00:00Z",
      situacao: "confirmed",
    },
    confirmation: { nonce: NONCE, expires_at: "2026-12-15T12:00:00Z" },
    note: "Prévia pronta.",
  },
  reschedule_appointment: {
    status: "pending_confirmation",
    acao: "remarcar",
    resumo: {
      servico: "Corte",
      profissional: "Carlos Barbeiro",
      cliente: NOME,
      de: "2026-12-16T13:00:00Z",
      para: "2026-12-17T13:00:00Z",
      fim: "2026-12-17T13:30:00Z",
    },
    confirmation: { nonce: NONCE, expires_at: "2026-12-15T12:00:00Z" },
    note: "Prévia pronta.",
  },
  my_next_appointment: {
    found: true,
    appointment: {
      id: "a1",
      starts_at: "2026-12-16T13:00:00Z",
      ends_at: "2026-12-16T13:30:00Z",
      status: "confirmed",
      price: 50,
      services: { name: "Corte" },
      professionals: { name: "Carlos Barbeiro" },
      clients: { name: NOME },
    },
  },
  my_agenda: {
    count: 1,
    appointments: [
      {
        starts_at: "2026-12-16T13:00:00Z",
        ends_at: "2026-12-16T13:30:00Z",
        status: "confirmed",
        services: { name: "Corte" },
        clients: { name: NOME, phone: TEL },
      },
    ],
  },
};

const visao = (nome: string, output: unknown) => visaoDoModelo(nome)({ output }).value;

describe("visão do modelo: sem telefone, sobrenome nem nonce", () => {
  it("cobre as oito ferramentas que trazem dado de cliente", () => {
    expect([...FERRAMENTAS_COM_DADOS_PESSOAIS].sort()).toEqual(Object.keys(brutas).sort());
  });

  it.each(Object.keys(brutas))("%s: só o primeiro nome, nada do que é pessoal", (nome) => {
    const entrada = structuredClone(brutas[nome]);
    const v = JSON.stringify(visao(nome, entrada));
    for (const proibido of PROIBIDO) expect(v).not.toContain(proibido);
    expect(v).toContain("Maria");
    // a visão não altera a saída que vai à tela
    expect(entrada).toEqual(brutas[nome]);
  });

  it("a referência e os dados úteis seguem", () => {
    const clientes = visao("query_clients", brutas.query_clients) as Array<Record<string, unknown>>;
    expect(clientes[0]).toEqual({ client_id: "c1", first_name: "Maria", visits: 12 });
    const ctx = visao("query_client_context", brutas.query_client_context) as {
      client: Record<string, unknown>;
      recent: unknown[];
    };
    expect(ctx.client).toMatchObject({ client_id: "c1", first_name: "Maria", completed: 12 });
    expect(ctx.recent).toHaveLength(1);
  });

  it("envio: o modelo vê para quem, o texto e o prazo, e não o botão nem o número", () => {
    const v = visao("send_whatsapp_message", brutas.send_whatsapp_message) as Record<
      string,
      unknown
    >;
    expect(v).toMatchObject({
      status: "pending_confirmation",
      destinatario: "Maria",
      expires_at: "2026-12-15T12:00:00Z",
    });
    expect(JSON.stringify(v)).not.toMatch(/nonce|preview|55119|sentimos/);
  });

  it("número que a dona digitou não tem nome na ficha", () => {
    const v = visao("send_whatsapp_message", {
      status: "pending_confirmation",
      preview: { to: `55${TEL}`, text: "Oi" },
      destinatario_nome: null,
      confirmation: { nonce: NONCE, expires_at: "x" },
    }) as { destinatario: string };
    expect(v.destinatario).toBe("número informado");
  });

  it("erro da ferramenta passa só o que explica a falha", () => {
    expect(visao("send_whatsapp_message", { status: "error", error: "client_not_found" })).toEqual({
      status: "error",
      error: "client_not_found",
    });
    expect(visao("book_appointment", { ok: false, error: "client_not_found", phone: TEL })).toEqual(
      { ok: false, error: "client_not_found" },
    );
  });

  it("texto livre de erro não leva número de telefone", () => {
    const v = visao("send_whatsapp_message", {
      status: "error",
      error: `falha ao enviar para +55 (11) 98888-7777 e 5511977776666`,
      message: `ligue ${TEL}`,
    }) as { error: string; message: string };
    expect(`${v.error} ${v.message}`).not.toMatch(/\d{4}/);
    expect(v.error).toContain("[número]");
    // número curto (data, valor) continua legível
    expect(
      (
        visao("book_appointment", { ok: false, error: "reschedule_window_closed 2h" }) as {
          error: string;
        }
      ).error,
    ).toBe("reschedule_window_closed 2h");
  });

  it.each([
    ["query_clients", `texto solto com ${TEL}`],
    ["query_client_context", null],
    ["my_agenda", [{ phone: TEL }]],
    ["my_next_appointment", undefined],
  ])("formato inesperado falha fechado: %s", (nome, saida) => {
    expect(JSON.stringify(visao(nome, saida))).not.toContain(TEL);
  });

  it("ferramenta sem visão é recusada", () => {
    expect(() => visaoDoModelo("query_financial")).toThrow("sofia_chat_visao_inexistente");
  });
});

describe("visão do modelo no SDK: passos do turno e histórico da tela", () => {
  const usage = {
    inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined },
    outputTokens: { total: 1, text: 1, reasoning: undefined },
  };
  const ferramentas = Object.fromEntries(
    FERRAMENTAS_COM_DADOS_PESSOAIS.map((nome) => [
      nome,
      tool({
        description: nome,
        inputSchema: z.object({}).passthrough(),
        execute: async () => brutas[nome],
        toModelOutput: visaoDoModelo(nome),
      }),
    ]),
  ) as ToolSet;

  it.each(Object.keys(brutas))(
    "%s: no passo seguinte do mesmo turno o modelo não recebe o dado pessoal",
    async (nome) => {
      // função com contador próprio: a forma de lista do mock entrega o item seguinte já na primeira chamada
      let chamada = 0;
      const model = new MockLanguageModelV3({
        doGenerate: async () =>
          chamada++ === 0
            ? {
                content: [{ type: "tool-call", toolCallId: "call-1", toolName: nome, input: "{}" }],
                finishReason: { unified: "tool-calls", raw: undefined },
                usage,
                warnings: [],
              }
            : {
                content: [{ type: "text", text: "Pronto" }],
                finishReason: { unified: "stop", raw: undefined },
                usage,
                warnings: [],
              },
      });
      const r = await generateText({
        model,
        tools: ferramentas,
        prompt: "me ajude com os clientes",
        stopWhen: stepCountIs(3),
      });
      const segundoPasso = JSON.stringify(model.doGenerateCalls[1]!.prompt);
      for (const proibido of PROIBIDO) expect(segundoPasso).not.toContain(proibido);
      expect(segundoPasso).toContain("Maria");
      // a tela continua recebendo a saída inteira
      expect(JSON.stringify(r.steps[0]!.toolResults)).toContain(NOME);
    },
  );

  it.each(Object.keys(brutas))(
    "%s: o histórico que a tela reenvia passa pela mesma visão",
    async (nome) => {
      const historico = [
        { id: "u1", role: "user", parts: [{ type: "text", text: "clientes" }] },
        {
          id: "a1",
          role: "assistant",
          parts: [
            {
              type: `tool-${nome}`,
              toolCallId: "t1",
              state: "output-available",
              input: {},
              output: brutas[nome],
            },
            { type: "text", text: "Maria" },
          ],
        },
        { id: "u2", role: "user", parts: [{ type: "text", text: "e agora?" }] },
      ] as UIMessage[];
      const reduzido = JSON.stringify(
        await convertToModelMessages(historico, { tools: ferramentas }),
      );
      for (const proibido of PROIBIDO) expect(reduzido).not.toContain(proibido);
      // sem as ferramentas, o histórico iria cru (prova de que o teste enxerga o vazamento)
      expect(JSON.stringify(await convertToModelMessages(historico))).toContain(NOME);
    },
  );
});

describe("referência do cliente no envio", () => {
  const ficha = { name: NOME, phone: TEL };

  it("o client_id vira o telefone da ficha, no servidor", async () => {
    const buscou: string[] = [];
    const r = await resolverDestinoDoEnvio({ client_id: "c1" }, async (id) => {
      buscou.push(id);
      return ficha;
    });
    expect(r).toEqual({ ok: true, telefone: TEL, nome: NOME });
    expect(buscou).toEqual(["c1"]);
  });

  it("com a referência, o `to` do modelo é ignorado (não troca o destino)", async () => {
    const r = await resolverDestinoDoEnvio(
      { client_id: "c1", to: "5511900000000" },
      async () => ficha,
    );
    expect(r).toMatchObject({ ok: true, telefone: TEL });
  });

  it("referência de outra loja ou inexistente não resolve", async () => {
    expect(await resolverDestinoDoEnvio({ client_id: "outra" }, async () => null)).toEqual({
      ok: false,
      erro: "client_not_found",
    });
    expect(
      await resolverDestinoDoEnvio({ client_id: "c1" }, async () => ({ name: "A", phone: null })),
    ).toEqual({ ok: false, erro: "client_not_found" });
  });

  it("sem referência vale o número que a dona digitou; sem nada, recusa", async () => {
    const nunca = async () => {
      throw new Error("não devia consultar a ficha");
    };
    expect(await resolverDestinoDoEnvio({ to: " 5511977776666 " }, nunca)).toEqual({
      ok: true,
      telefone: "5511977776666",
      nome: null,
    });
    expect(await resolverDestinoDoEnvio({ to: "  " }, nunca)).toEqual({
      ok: false,
      erro: "destino_obrigatorio",
    });
    expect(await resolverDestinoDoEnvio({}, nunca)).toEqual({
      ok: false,
      erro: "destino_obrigatorio",
    });
  });
});

describe("a rota do chat usa a visão (guarda de fonte)", () => {
  const fonte = readFileSync("src/routes/api/sofia/chat.ts", "utf8");

  it.each(FERRAMENTAS_COM_DADOS_PESSOAIS)("%s declara toModelOutput", (nome) => {
    expect(fonte).toContain(`toModelOutput: visaoDoModelo("${nome}")`);
  });

  it("o histórico da tela passa pelas mesmas ferramentas", () => {
    expect(fonte).toMatch(
      /convertToModelMessages\(messages,\s*\{\s*tools:\s*allTools as ToolSet\s*\}\)/,
    );
  });

  it("a regra de privacidade vai no prompt", () => {
    expect(fonte).toContain("REGRAS_DE_PRIVACIDADE_DO_CHAT");
    expect(REGRAS_DE_PRIVACIDADE_DO_CHAT).toMatch(/client_id/);
  });

  it("o envio não pede mais o telefone ao modelo", () => {
    expect(fonte).not.toMatch(/to:\s*z\.string\(\)\.min\(8\)\.describe\("Telefone/);
    expect(fonte).toContain("resolverDestinoDoEnvio");
  });

  it("ferramenta nova que lê cliente sem visão reduzida é pega", () => {
    const inicios = [...fonte.matchAll(/^ {10}(\w+): tool\(\{/gm)];
    expect(inicios.length).toBeGreaterThan(10);
    const sem: string[] = [];
    inicios.forEach((m, i) => {
      const bloco = fonte.slice(m.index, inicios[i + 1]?.index ?? fonte.length);
      const nome = m[1]!;
      if (
        /\bphone\b|telefone|celular|clients\(/i.test(bloco) &&
        !FERRAMENTAS_COM_DADOS_PESSOAIS.includes(nome)
      ) {
        sem.push(nome);
      }
    });
    expect(sem).toEqual([]);
  });
});
