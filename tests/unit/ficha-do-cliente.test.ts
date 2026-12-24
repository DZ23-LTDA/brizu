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
        versao: "v1",
      }),
    ).toEqual({ nome: "Ana", email: "", dia: "1", mes: "12", ano: "1990", observacoes: "" });
  });
});

/** cliente do Supabase de mentira: guarda a cadeia de chamadas e devolve o resultado combinado */
function bancoFalso(resultado: { data: unknown; error: unknown }) {
  const chamadas: Array<[string, unknown[]]> = [];
  const elo: Record<string, unknown> = {};
  for (const nome of ["from", "select", "update", "eq", "order", "range"]) {
    elo[nome] = (...args: unknown[]) => {
      chamadas.push([nome, args]);
      return elo;
    };
  }
  elo.maybeSingle = () => Promise.resolve(resultado);
  elo.then = (resolver: (v: unknown) => unknown) => Promise.resolve(resultado).then(resolver);
  return { banco: elo as never, chamadas };
}

describe("leitura e gravação da ficha", () => {
  it("lê a ficha DA LOJA e diz se ela tem conta", async () => {
    const { banco, chamadas } = bancoFalso({
      data: {
        id: "f1",
        name: "Ana",
        phone: "61999990000",
        email: "a@b.co",
        birthday: null,
        notes: "obs",
        auth_user_id: "u1",
        user_id: null,
        updated_at: "v1",
      },
      error: null,
    });
    const ficha = await lerFicha(banco, "loja-a", "f1");
    expect(ficha).toMatchObject({ id: "f1", notes: "obs", temConta: true, versao: "v1" });
    expect(ficha).not.toHaveProperty("auth_user_id");
    expect(chamadas).toContainEqual(["eq", ["shop_id", "loja-a"]]);
    expect(chamadas).toContainEqual(["eq", ["id", "f1"]]);
  });

  it("ficha que a pessoa não enxerga volta nula", async () => {
    const { banco } = bancoFalso({ data: null, error: null });
    expect(await lerFicha(banco, "loja-a", "f1")).toBeNull();
  });

  const DADOS = { name: "Ana", email: "nova@exemplo.com", birthday: null, notes: "obs" };

  it("grava nome, e-mail, aniversário e observação, e nada de telefone ou conta", async () => {
    const { banco, chamadas } = bancoFalso({ data: [{ id: "f1" }], error: null });
    await salvarFicha(banco, "loja-a", { id: "f1", temConta: false, versao: "v1" }, DADOS);
    const update = chamadas.find(([n]) => n === "update")?.[1][0] as Record<string, unknown>;
    expect(update).toEqual(DADOS);
    expect(Object.keys(update)).not.toEqual(
      expect.arrayContaining(["phone", "auth_user_id", "user_id", "shop_id"]),
    );
    expect(chamadas).toContainEqual(["eq", ["shop_id", "loja-a"]]);
    expect(chamadas).toContainEqual(["eq", ["updated_at", "v1"]]);
  });

  it("em ficha com conta o e-mail não vai na gravação", async () => {
    const { banco, chamadas } = bancoFalso({ data: [{ id: "f1" }], error: null });
    await salvarFicha(banco, "loja-a", { id: "f1", temConta: true, versao: "v1" }, DADOS);
    const update = chamadas.find(([n]) => n === "update")?.[1][0];
    expect(update).toEqual({ name: "Ana", birthday: null, notes: "obs" });
  });

  it("nenhuma linha gravada em ficha que a pessoa não enxerga vira erro de permissão", async () => {
    const { banco } = bancoFalso({ data: [], error: null });
    (banco as unknown as Record<string, unknown>).maybeSingle = () =>
      Promise.resolve({ data: null, error: null });
    await expect(
      salvarFicha(banco, "loja-a", { id: "f1", temConta: false, versao: "v1" }, DADOS),
    ).rejects.toThrow(ERRO_SEM_PERMISSAO_NA_FICHA);
  });

  it.each([
    ["v2", ERRO_FICHA_MUDOU],
    ["v1", ERRO_SEM_PERMISSAO_NA_FICHA],
  ])("nenhuma linha gravada e a ficha está na versão %s: %s", async (updated_at, erro) => {
    const { banco } = bancoFalso({ data: [], error: null });
    (banco as unknown as Record<string, unknown>).maybeSingle = () =>
      Promise.resolve({
        data: { id: "f1", auth_user_id: null, user_id: null, updated_at },
        error: null,
      });
    await expect(
      salvarFicha(banco, "loja-a", { id: "f1", temConta: false, versao: "v1" }, DADOS),
    ).rejects.toThrow(erro);
  });

  it("erro do banco sobe como veio (a tela traduz)", async () => {
    const erro = { code: "42501", message: "telefone_de_ficha_com_conta_exige_codigo" };
    const { banco } = bancoFalso({ data: null, error: erro });
    await expect(
      salvarFicha(banco, "loja-a", { id: "f1", temConta: false, versao: "v1" }, DADOS),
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
