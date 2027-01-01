import { describe, expect, it } from "vitest";

import {
  ANO_NAO_INFORMADO,
  ERRO_ANO,
  ERRO_DATA_INEXISTENTE,
  ERRO_DIA_E_MES,
  ERRO_EMAIL_INVALIDO,
  ERRO_NOME_VAZIO,
  ERRO_FICHA_MUDOU,
  ERRO_SEM_PERMISSAO_NA_FICHA,
  LIMITE_DAS_OBSERVACOES,
  formularioDaFicha,
  juntarHistorico,
  lerAniversario,
  lerFicha,
  lerHistorico,
  montarAniversario,
  salvarFicha,
  validarFicha,
} from "@/lib/clientes/ficha-do-cliente";

const FORM = { nome: "Ana Lima", email: "", dia: "", mes: "", ano: "", observacoes: "" };

describe("aniversário da ficha", () => {
  it("dia e mês sem ano gravam o ano 'não informado' e voltam com o ano em branco", () => {
    const gravado = montarAniversario({ dia: "5", mes: "3", ano: "" }, 2026);
    expect(gravado).toEqual({ ok: true, valor: `${ANO_NAO_INFORMADO}-03-05` });
    expect(lerAniversario(`${ANO_NAO_INFORMADO}-03-05`)).toEqual({ dia: "5", mes: "3", ano: "" });
  });

  it("com ano, grava e lê o ano informado", () => {
    expect(montarAniversario({ dia: "29", mes: "2", ano: "1992" }, 2026)).toEqual({
      ok: true,
      valor: "1992-02-29",
    });
    expect(lerAniversario("1992-02-29")).toEqual({ dia: "29", mes: "2", ano: "1992" });
  });

  it("29 de fevereiro sem ano é aceito (quem nasceu em ano bissexto)", () => {
    expect(montarAniversario({ dia: "29", mes: "2", ano: "" }, 2026)).toEqual({
      ok: true,
      valor: `${ANO_NAO_INFORMADO}-02-29`,
    });
  });

  it("tudo em branco limpa o aniversário", () => {
    expect(montarAniversario({ dia: " ", mes: "", ano: "" }, 2026)).toEqual({
      ok: true,
      valor: null,
    });
    expect(lerAniversario(null)).toEqual({ dia: "", mes: "", ano: "" });
  });

  it.each([
    [{ dia: "5", mes: "", ano: "" }, ERRO_DIA_E_MES],
    [{ dia: "", mes: "3", ano: "" }, ERRO_DIA_E_MES],
    [{ dia: "", mes: "", ano: "1990" }, ERRO_DIA_E_MES],
    [{ dia: "31", mes: "4", ano: "" }, ERRO_DATA_INEXISTENTE],
    [{ dia: "29", mes: "2", ano: "1991" }, ERRO_DATA_INEXISTENTE],
    [{ dia: "0", mes: "1", ano: "" }, ERRO_DATA_INEXISTENTE],
    [{ dia: "1", mes: "13", ano: "" }, ERRO_DATA_INEXISTENTE],
    [{ dia: "1x", mes: "1", ano: "" }, ERRO_DATA_INEXISTENTE],
    [{ dia: "1", mes: "1", ano: "92" }, ERRO_ANO],
    [{ dia: "1", mes: "1", ano: "2027" }, ERRO_ANO],
    [{ dia: "1", mes: "1", ano: "1899" }, ERRO_ANO],
  ])("recusa %o", (campos, erro) => {
    expect(montarAniversario(campos, 2026)).toEqual({ ok: false, erro });
  });
});

describe("validação da ficha", () => {
  it("arruma nome, e-mail e observação e devolve o que gravar", () => {
    const r = validarFicha(
      {
        nome: "  Ana   Lima ",
        email: " Ana@Exemplo.COM ",
        dia: "5",
        mes: "3",
        ano: "",
        observacoes: "  alergia a esmalte  ",
      },
      2026,
      false,
    );
    expect(r).toEqual({
      ok: true,
      dados: {
        name: "Ana Lima",
        email: "ana@exemplo.com",
        birthday: `${ANO_NAO_INFORMADO}-03-05`,
        notes: "alergia a esmalte",
      },
    });
  });

  it("e-mail e observação em branco viram nulo (não texto vazio)", () => {
    const r = validarFicha({ ...FORM, email: "  ", observacoes: "  " }, 2026, false);
    expect(r.ok && r.dados).toEqual({ name: "Ana Lima", email: null, birthday: null, notes: null });
  });

  it("junta os erros de todos os campos de uma vez", () => {
    const r = validarFicha(
      { ...FORM, nome: "  ", email: "ana@", dia: "31", mes: "2" },
      2026,
      false,
    );
    expect(r).toEqual({
      ok: false,
      erros: {
        nome: ERRO_NOME_VAZIO,
        email: ERRO_EMAIL_INVALIDO,
        aniversario: ERRO_DATA_INEXISTENTE,
      },
    });
  });

  it.each(["ana", "ana@exemplo", "ana @exemplo.com", "@exemplo.com"])("recusa o e-mail %s", (e) => {
    const r = validarFicha({ ...FORM, email: e }, 2026, false);
    expect(r.ok).toBe(false);
  });

  it("ficha com conta: e-mail antigo fora do formato não impede salvar o resto", () => {
    const form = { ...FORM, email: "ana@exemplo", observacoes: "obs" };
    expect(validarFicha(form, 2026, true).ok).toBe(true);
    expect(validarFicha(form, 2026, false).ok).toBe(false);
  });

  it("corta a observação no limite", () => {
    const r = validarFicha(
      { ...FORM, observacoes: "a".repeat(LIMITE_DAS_OBSERVACOES + 50) },
      2026,
      false,
    );
    expect(r.ok && r.dados.notes?.length).toBe(LIMITE_DAS_OBSERVACOES);
  });

  it("o formulário nasce da ficha lida", () => {
    expect(
      formularioDaFicha({
        id: "f1",
        name: "Ana",
        phone: "61999990000",
        email: null,
        birthday: "1990-12-01",
        notes: null,
        temConta: false,
        contatoNaoLido: false,
        versao: "v1",
      }),
    ).toEqual({ nome: "Ana", email: "", dia: "1", mes: "12", ano: "1990", observacoes: "" });
  });
});

/**
 * cliente do Supabase de mentira: guarda a cadeia de chamadas e devolve o resultado combinado.
 * 3661: o contato (telefone/e-mail/aniversário) da ficha vem por `brizu_contatos_das_fichas`
 * (array), separado da leitura direta; `contatos` alimenta essa função (vazio por padrão).
 */
function bancoFalso(
  resultado: { data: unknown; error: unknown },
  contatos: Array<{
    id: string;
    phone: string;
    email: string | null;
    birthday: string | null;
  }> = [],
  erroContato: { message: string } | null = null,
) {
  const chamadas: Array<[string, unknown[]]> = [];
  const elo: Record<string, unknown> = {};
  for (const nome of ["from", "select", "eq", "order", "range"]) {
    elo[nome] = (...args: unknown[]) => {
      chamadas.push([nome, args]);
      return elo;
    };
  }
  // rpc das funções de contato devolve array (ou erro, quando a função/teto recusa); as demais
  // (ex. brizu_salvar_ficha) devolvem o resultado
  elo.rpc = (nome: string, ...args: unknown[]) => {
    chamadas.push(["rpc", [nome, ...args]]);
    const r =
      nome === "brizu_contatos_das_fichas"
        ? erroContato
          ? { data: null, error: erroContato }
          : { data: contatos, error: null }
        : resultado;
    return { then: (resolver: (v: unknown) => unknown) => Promise.resolve(r).then(resolver) };
  };
  elo.maybeSingle = () => Promise.resolve(resultado);
  elo.then = (resolver: (v: unknown) => unknown) => Promise.resolve(resultado).then(resolver);
  return { banco: elo as never, chamadas };
}

describe("leitura e gravação da ficha", () => {
  it("contato NÃO lido (a função de contato falhou/teto): marca contatoNaoLido, sem devolver contato", async () => {
    const { banco } = bancoFalso(
      {
        data: {
          id: "f1",
          name: "Ana",
          auth_user_id: null,
          user_id: null,
          updated_at: "v1",
          observacao: { texto: "obs" },
        },
        error: null,
      },
      [],
      { message: "teto de leitura" },
    );
    const ficha = await lerFicha(banco, "loja-a", "f1");
    // a ficha abre (nome/observação), mas contato vem vazio E marcado como não lido: a tela barra o salvar
    expect(ficha).toMatchObject({
      id: "f1",
      name: "Ana",
      notes: "obs",
      phone: "",
      email: null,
      birthday: null,
      contatoNaoLido: true,
    });
  });

  const FICHA_BASE = {
    id: "f1",
    name: "Ana",
    auth_user_id: null,
    user_id: null,
    updated_at: "v1",
    observacao: { texto: "obs" },
  };

  it.each([
    ["lista vazia", [] as never],
    ["só outra ficha", [{ id: "f2", phone: "x", email: null, birthday: null }] as never],
    ["resposta nula", null as never],
  ])(
    "contato ausente (%s), sem erro: marca contatoNaoLido (a linha DEVERIA existir)",
    async (_nome, contatos) => {
      const { banco } = bancoFalso({ data: FICHA_BASE, error: null }, contatos);
      const ficha = await lerFicha(banco, "loja-a", "f1");
      expect(ficha).toMatchObject({
        id: "f1",
        phone: "",
        email: null,
        birthday: null,
        contatoNaoLido: true,
      });
    },
  );

  it("linha PRESENTE com e-mail/aniversário nulos é 'sem contato' (grava normal): contatoNaoLido false", async () => {
    const { banco } = bancoFalso({ data: FICHA_BASE, error: null }, [
      { id: "f1", phone: "61999990000", email: null, birthday: null },
    ]);
    const ficha = await lerFicha(banco, "loja-a", "f1");
    expect(ficha).toMatchObject({
      id: "f1",
      phone: "61999990000",
      email: null,
      birthday: null,
      contatoNaoLido: false,
    });
  });

  it("lê a ficha DA LOJA e diz se ela tem conta", async () => {
    const { banco, chamadas } = bancoFalso(
      {
        data: {
          id: "f1",
          name: "Ana",
          phone: "61999990000",
          email: "a@b.co",
          birthday: null,
          observacao: { texto: "obs" },
          auth_user_id: "u1",
          user_id: null,
          updated_at: "v1",
        },
        error: null,
      },
      [{ id: "f1", phone: "61999990000", email: "a@b.co", birthday: null }],
    );
    const ficha = await lerFicha(banco, "loja-a", "f1");
    expect(ficha).toMatchObject({
      id: "f1",
      phone: "61999990000",
      email: "a@b.co",
      notes: "obs",
      temConta: true,
      versao: "v1",
    });
    expect(ficha).not.toHaveProperty("auth_user_id");
    expect(chamadas).toContainEqual(["eq", ["shop_id", "loja-a"]]);
    expect(chamadas).toContainEqual(["eq", ["id", "f1"]]);
  });

  it("a observação vem da tabela da equipe; a coluna antiga da ficha não é lida", async () => {
    const linha = { id: "f1", auth_user_id: null, user_id: null, updated_at: "v1" };
    const { banco, chamadas } = bancoFalso({ data: { ...linha, observacao: null }, error: null });
    expect((await lerFicha(banco, "loja-a", "f1"))?.notes).toBeNull();
    const pedido = String(chamadas.find(([n]) => n === "select")?.[1][0]);
    expect(pedido).toContain("observacao:brizu_observacoes_da_ficha(texto)");
    expect(pedido).not.toContain("notes");
  });

  it("ficha que a pessoa não enxerga volta nula", async () => {
    const { banco } = bancoFalso({ data: null, error: null });
    expect(await lerFicha(banco, "loja-a", "f1")).toBeNull();
  });

  const DADOS = { name: "Ana", email: "nova@exemplo.com", birthday: null, notes: "obs" };

  it("grava ficha e observação juntas, sobre a versão lida, sem telefone nem conta", async () => {
    const { banco, chamadas } = bancoFalso({ data: "ok", error: null });
    await salvarFicha(banco, { id: "f1", temConta: false, versao: "v1" }, DADOS);
    expect(chamadas).toEqual([
      [
        "rpc",
        [
          "brizu_salvar_ficha",
          {
            _ficha_id: "f1",
            _versao: "v1",
            _nome: "Ana",
            _email: "nova@exemplo.com",
            _aniversario: undefined,
            _observacao: "obs",
          },
        ],
      ],
    ]);
  });

  it("em ficha com conta o e-mail não vai na gravação", async () => {
    const { banco, chamadas } = bancoFalso({ data: "ok", error: null });
    await salvarFicha(banco, { id: "f1", temConta: true, versao: "v1" }, DADOS);
    expect(chamadas[0]?.[1][1]).toMatchObject({ _nome: "Ana", _email: undefined });
  });

  it.each([
    ["mudou", ERRO_FICHA_MUDOU],
    ["sem_permissao", ERRO_SEM_PERMISSAO_NA_FICHA],
  ])("resposta %s do banco: %s", async (resposta, erro) => {
    const { banco } = bancoFalso({ data: resposta, error: null });
    await expect(
      salvarFicha(banco, { id: "f1", temConta: false, versao: "v1" }, DADOS),
    ).rejects.toThrow(erro);
  });

  it("erro do banco sobe como veio (a tela traduz)", async () => {
    const erro = { code: "42501", message: "dz23_write_gate_update" };
    const { banco } = bancoFalso({ data: null, error: erro });
    await expect(
      salvarFicha(banco, { id: "f1", temConta: false, versao: "v1" }, DADOS),
    ).rejects.toBe(erro);
  });
});

describe("histórico da ficha", () => {
  const linha = (i: number) => ({
    id: `a${i}`,
    starts_at: `2026-01-${String(i + 1).padStart(2, "0")}T12:00:00Z`,
    status: "completed",
    checked_in_at: null,
    service: { name: "Serviço" },
    professional: null,
  });

  it("página cheia devolve 20 e a posição da próxima", async () => {
    const { banco, chamadas } = bancoFalso({
      data: Array.from({ length: 21 }, (_, i) => linha(i)),
      error: null,
    });
    const pagina = await lerHistorico(banco, "loja-a", "f1", 20);
    expect(pagina.atendimentos).toHaveLength(20);
    expect(pagina.proximo).toBe(40);
    expect(pagina.atendimentos[0]).toMatchObject({ servico: "Serviço", profissional: null });
    expect(chamadas).toContainEqual(["range", [20, 40]]);
    expect(chamadas).toContainEqual(["eq", ["client_id", "f1"]]);
    expect(chamadas).toContainEqual(["eq", ["shop_id", "loja-a"]]);
  });

  it("atendimento repetido entre páginas aparece uma vez só", () => {
    const a = (id: string) => ({ id }) as never;
    const juntos = juntarHistorico([
      { atendimentos: [a("a1"), a("a2")], proximo: 20 },
      { atendimentos: [a("a2"), a("a3")], proximo: null },
    ]);
    expect(juntos.map((x) => x.id)).toEqual(["a1", "a2", "a3"]);
  });

  it("última página não promete mais", async () => {
    const { banco } = bancoFalso({ data: [linha(0)], error: null });
    expect((await lerHistorico(banco, "loja-a", "f1", 0)).proximo).toBeNull();
  });

  it("falha de leitura sobe (a tela não mostra 'nenhum atendimento' por engano)", async () => {
    const { banco } = bancoFalso({ data: null, error: new Error("falhou") });
    await expect(lerHistorico(banco, "loja-a", "f1", 0)).rejects.toThrow("falhou");
  });
});
