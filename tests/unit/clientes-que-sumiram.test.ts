import { describe, expect, it, vi } from "vitest";
import {
  TAMANHO_DA_PAGINA_DE_SUMIDOS,
  criterio,
  lerClientesQueSumiram,
  mensagemDeRetorno,
  naoChamarMais,
  ultimoAtendimento,
  type ClienteQueSumiu,
} from "@/lib/clientes/clientes-que-sumiram";
import { buildPublicProfileUrl } from "@/lib/infra/public-url";

function cliente(mudancas: Partial<ClienteQueSumiu> = {}): ClienteQueSumiu {
  return {
    client_id: "c1",
    nome: "  Ana Paula Souza ",
    telefone: "+5561999990000",
    visitas: 3,
    ultima_visita: "2026-10-01",
    dias_desde_ultima: 60,
    dias_desde_primeira: 120,
    ciclo_dias: 30,
    ciclo_proprio: true,
    ultimo_servico: "Barba",
    ultimo_profissional: "Rafa",
    conversa_id: null,
    ...mudancas,
  };
}
const loja = { name: "Barbearia do Zé", slug: "do-ze" };

function banco(resposta: { data: unknown; error: unknown }) {
  const rpc = vi.fn().mockResolvedValue(resposta);
  return { rpc, cliente: { rpc } as never };
}
const linhas = (n: number) =>
  Array.from({ length: n }, (_, i) =>
    cliente({ client_id: `c${i}`, ultima_visita: `2026-09-${String((i % 28) + 1)}` }),
  );

describe("mensagem de retorno", () => {
  it("usa o primeiro nome, a loja, os dias, o último atendimento e o link da loja", () => {
    expect(mensagemDeRetorno(cliente(), loja)).toBe(
      "Oi, Ana! Aqui é a equipe de Barbearia do Zé. Faz 60 dias desde a sua última visita (Barba com Rafa). " +
        `Quer marcar o próximo horário? ${buildPublicProfileUrl("do-ze")}\n\n` +
        "Se preferir não receber mais mensagens, responda SAIR que a gente anota.",
    );
  });

  it("sem serviço ou sem profissional a frase se ajusta, sem sobra", () => {
    const soProf = cliente({ ultimo_servico: null });
    const soServico = cliente({ ultimo_profissional: null });
    const nada = cliente({ ultimo_servico: null, ultimo_profissional: null });
    expect(ultimoAtendimento(soProf)).toBe("com Rafa");
    expect(ultimoAtendimento(soServico)).toBe("Barba");
    expect(mensagemDeRetorno(nada, loja)).toContain("desde a sua última visita. Quer");
    expect(mensagemDeRetorno(nada, loja)).toMatch(/responda SAIR que a gente anota\.$/);
  });
});

describe("número parado (3279)", () => {
  it("a mensagem sai sem o nome e sem o que se sabe das visitas", () => {
    const texto = mensagemDeRetorno(cliente({ sem_nome: true }), loja);
    expect(texto).toBe(
      `Oi! Aqui é da Barbearia do Zé. Quer marcar um horário? ${buildPublicProfileUrl("do-ze")}\n\n` +
        "Se preferir não receber mais mensagens, responda SAIR que a gente anota.",
    );
    expect(texto).not.toMatch(/Ana|Barba com|Rafa|60 dias/);
  });

  const duas = () => [cliente({ client_id: "c1" }), cliente({ client_id: "c2" })];
  it("a leitura marca quem a equipe chama sem o nome", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: duas(), error: null })
      .mockResolvedValueOnce({ data: ["c2"], error: null });
    const { clientes } = await lerClientesQueSumiram("loja", null, { rpc } as never);
    expect(clientes.map((c) => c.sem_nome)).toEqual([false, true]);
  });

  it("sem resposta sobre quem está parado, ninguém é chamado pelo nome", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: duas(), error: null })
      .mockResolvedValueOnce({ data: null, error: { message: "fora" } });
    const { clientes } = await lerClientesQueSumiram("loja", null, { rpc } as never);
    expect(clientes.map((c) => c.sem_nome)).toEqual([true, true]);
  });
});

describe("critério à vista", () => {
  it("ciclo próprio", () => {
    expect(criterio(cliente())).toBe("Costuma voltar a cada 30 dias.");
  });
  it("uma visita mostra a primeira visita e o padrão da loja", () => {
    expect(
      criterio(
        cliente({ visitas: 1, ciclo_proprio: false, ciclo_dias: 25, dias_desde_primeira: 100 }),
      ),
    ).toBe("Primeira visita há 100 dias: vale o padrão do estabelecimento, de 25 dias.");
  });
  it("duas visitas também usam o padrão da loja", () => {
    expect(criterio(cliente({ visitas: 2, ciclo_proprio: false, ciclo_dias: 45 }))).toBe(
      "2 visitas: vale o padrão do estabelecimento, de 45 dias.",
    );
  });
});

describe("não chamar mais", () => {
  it("manda a loja e a ficha; recusa do banco vira erro", async () => {
    const ok = banco({ data: null, error: null });
    await naoChamarMais("loja", "ficha", ok.cliente);
    expect(ok.rpc).toHaveBeenCalledWith("brizu_nao_chamar_mais", {
      _shop_id: "loja",
      _client_id: "ficha",
    });
    const recusa = banco({ data: null, error: { message: "42501" } });
    await expect(naoChamarMais("loja", "ficha", recusa.cliente)).rejects.toThrow(
      "Não foi possível registrar o pedido.",
    );
  });
});

describe("leitura por páginas", () => {
  it("pede uma linha a mais e devolve o cursor da última mostrada", async () => {
    const todas = linhas(TAMANHO_DA_PAGINA_DE_SUMIDOS + 1);
    const { rpc, cliente: db } = banco({ data: todas, error: null });
    const pagina = await lerClientesQueSumiram("loja", null, db);
    expect(rpc).toHaveBeenCalledWith("brizu_clientes_que_sumiram", {
      _shop_id: "loja",
      _limite: TAMANHO_DA_PAGINA_DE_SUMIDOS + 1,
    });
    expect(pagina.clientes).toHaveLength(TAMANHO_DA_PAGINA_DE_SUMIDOS);
    const ultima = todas[TAMANHO_DA_PAGINA_DE_SUMIDOS - 1];
    expect(pagina.proximo).toEqual({ ultima: ultima.ultima_visita, id: ultima.client_id });
  });

  it("manda o cursor e, sem linha sobrando, não há próxima página", async () => {
    const { rpc, cliente: db } = banco({
      data: linhas(TAMANHO_DA_PAGINA_DE_SUMIDOS),
      error: null,
    });
    const pagina = await lerClientesQueSumiram("loja", { ultima: "2026-01-02", id: "x" }, db);
    expect(rpc).toHaveBeenCalledWith("brizu_clientes_que_sumiram", {
      _shop_id: "loja",
      _apos_ultima: "2026-01-02",
      _apos_id: "x",
      _limite: TAMANHO_DA_PAGINA_DE_SUMIDOS + 1,
    });
    expect(pagina.proximo).toBeNull();
  });

  it("recusa do banco vira erro, nunca lista vazia", async () => {
    const { cliente: db } = banco({ data: null, error: { message: "42501" } });
    await expect(lerClientesQueSumiram("loja", null, db)).rejects.toThrow(
      "Não foi possível carregar os clientes que sumiram.",
    );
  });
});
