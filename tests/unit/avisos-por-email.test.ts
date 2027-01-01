/**
 * Avisos de segurança por e-mail (20261124003433): o texto diz quem, quando e quantos, sem dado de cliente; a mensagem é
 * gravada antes de chamar o provedor e repetida igual; recusa definitiva, sem destino ou sem texto encerra.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  fila: [] as unknown[],
  registros: [] as Array<Record<string, unknown>>,
  email: vi.fn(),
  termos: { data: 0, error: null } as { data: number | null; error: { message: string } | null },
  chamadas: [] as string[],
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      estado.chamadas.push(nome);
      if (nome === "brizu_avisar_prazo_dos_termos") return estado.termos;
      if (nome === "brizu_avisos_a_enviar") return { data: estado.fila, error: null };
      estado.registros.push(args);
      return { data: true, error: null };
    },
  },
}));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: (...a: unknown[]) => estado.email(...a) }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

const { enviarAvisosPendentes, montarAviso } = await import("@/lib/avisos/avisos-por-email.server");

const DADOS = {
  estabelecimento: "Estúdio <Lua> www.golpe.example",
  fuso: "America/Sao_Paulo",
  quando: "2026-12-26T02:05:00+00:00",
  quantidade: 2501,
  com_arquivados: true,
  quem: "Bia Sócia",
};
const item = (extra: Record<string, unknown> = {}) => ({
  id: "a1",
  tipo: "clientes.exportados",
  dados: DADOS,
  mensagem: null,
  destino: "dona@exemplo.test",
  ...extra,
});
const resultados = () => estado.registros.map((r) => r._resultado);

beforeEach(() => {
  estado.fila = [item()];
  estado.registros = [];
  estado.chamadas = [];
  estado.termos = { data: 0, error: null };
  estado.email.mockReset().mockResolvedValue({ ok: true, id: "e1" });
});

describe("aviso de lista de clientes exportada", () => {
  it("diz quem, quando no relógio da loja e quantos, sem link de cadastro", () => {
    const texto = montarAviso("clientes.exportados", DADOS)!;
    expect(texto.text).toContain("Bia Sócia baixou a lista de clientes de Estúdio");
    expect(texto.text).toContain("em 25/12/2026 às 23:05: 2.501 clientes, com os arquivados.");
    expect(texto.text).not.toContain("www.golpe.example");
    expect(texto.html).not.toContain("<Lua>");
  });

  it("um cliente só, e pessoa sem nome no perfil", () => {
    const { text } = montarAviso("clientes.exportados", {
      ...DADOS,
      quem: null,
      quantidade: 1,
      com_arquivados: false,
    })!;
    expect(text).toContain("Uma pessoa sem nome no perfil baixou");
    expect(text).toContain(": 1 cliente.");
  });

  it("saiu pela conta da própria dona: diz isso e mostra como tirar os outros aparelhos", () => {
    const { subject, text } = montarAviso("clientes.exportados", { ...DADOS, pela_dona: true })!;
    expect(subject).toBe("A lista de clientes foi baixada pela sua conta");
    expect(text).toContain("Se não foi você");
    expect(text).toContain("todos os outros aparelhos");
    expect(text).not.toContain("Bia Sócia");
  });

  it("tipo desconhecido ou dado incompleto não vira texto", () => {
    expect(montarAviso("outro", DADOS)).toBeNull();
    expect(montarAviso("clientes.exportados", { quantidade: 1 })).toBeNull();
  });
});

describe("aviso de leitura de contato em massa (20261124003661)", () => {
  const MASSA = {
    estabelecimento: "Estúdio <Lua> www.golpe.example",
    fuso: "America/Sao_Paulo",
    quando: "2026-12-26T02:05:00+00:00",
    quantidade: 830,
    quem: "Bia Sócia",
  };
  it("vira texto (não é descartado) e diz quem, quando e quantos contatos", () => {
    const texto = montarAviso("clientes.leitura_em_massa", MASSA)!;
    expect(texto).not.toBeNull();
    expect(texto.text).toContain("Bia Sócia leu muitos contatos de clientes de Estúdio");
    expect(texto.text).toContain("em 25/12/2026 às 23:05: 830 contatos no dia.");
    expect(texto.text).not.toContain("www.golpe.example");
  });
  it("pela conta da própria dona: diz isso e soma busca+lista+exportação", () => {
    const { subject, text } = montarAviso("clientes.leitura_em_massa", {
      ...MASSA,
      pela_dona: true,
    })!;
    expect(subject).toBe("Muitos contatos de clientes foram lidos pela sua conta");
    expect(text).toContain("busca, a lista e a exportação do dia juntas");
  });
  it("dado incompleto não vira texto", () => {
    expect(montarAviso("clientes.leitura_em_massa", { quantidade: 1 })).toBeNull();
  });
});

describe("prazo dos termos (20261124003533)", () => {
  const dados = {
    loja: "l1",
    estabelecimento: "Salão <Lua>",
    fuso: "America/Manaus",
    // já é dia 11 em Brasília, e ainda dia 10 em Manaus
    prazo: "2027-01-11T03:30:00+00:00",
  };

  it("sete dias antes: diz o que para, quando, no relógio do estabelecimento, e o que continua", () => {
    const { subject, text, html } = montarAviso("termos.venda_vai_parar", dados)!;
    expect(subject).toBe("A venda online para em 10/01/2027");
    expect(text).toContain("para em 10/01/2027");
    expect(text).toContain("Só você pode aceitar pelo estabelecimento");
    expect(text).toContain("Se a venda parar: seus clientes continuam marcando horário");
    expect(html).not.toContain("<Lua>");
  });

  it("no dia: diz que parou e como volta", () => {
    const { subject, text } = montarAviso("termos.venda_parou", dados)!;
    expect(subject).toBe("A venda online parou");
    expect(text).toContain("parou em 10/01/2027");
    expect(text).toContain("A venda volta na hora");
    expect(montarAviso("termos.venda_parou", { loja: "l1" })).toBeNull();
  });

  it("a fila dos termos é conferida antes do envio; se falhar, só os avisos dos termos esperam", async () => {
    estado.termos = { data: null, error: { message: "fora do ar" } };
    estado.fila = [item({ id: "t1", tipo: "termos.venda_parou" }), item()];
    expect(await enviarAvisosPendentes()).toEqual({ enviados: 1, desistidos: 0, depois: 1 });
    expect(estado.registros.map((r) => r._id)).toEqual(["a1", "a1"]);
    expect(estado.chamadas.slice(0, 2)).toEqual([
      "brizu_avisar_prazo_dos_termos",
      "brizu_avisos_a_enviar",
    ]);
  });
});

describe("aviso de entrada por aparelho novo", () => {
  const entrada = (navegador: string | null) =>
    montarAviso("conta.entrada_nova", { quando: "2026-12-26T02:05:00+00:00", navegador })!;

  it("diz quando e em que tipo de aparelho, com o caminho para trocar a senha, sem copiar o que o navegador manda", () => {
    const { text } = entrada("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) www.golpe.example");
    expect(text).toContain("em 25/12/2026 às 23:05 (horário de Brasília)");
    expect(text).toContain("O navegador informou: iPhone.");
    expect(text).toContain("“Esqueci minha senha”");
    expect(text).toContain("todos os outros aparelhos");
    expect(text).not.toContain("golpe");
  });

  it("só o quinto do dia diz que os próximos não terão e-mail", () => {
    const quando = "2026-12-26T02:05:00+00:00";
    const frase = "outras entradas podem não ter e-mail";
    expect(montarAviso("conta.entrada_nova", { quando, ultimo_do_dia: true })!.text).toContain(
      frase,
    );
    expect(montarAviso("conta.entrada_nova", { quando, ultimo_do_dia: false })!.text).not.toContain(
      frase,
    );
  });

  it.each(["node", "curl/8", null])("entrada sem navegador (%s): não inventa o aparelho", (n) => {
    expect(entrada(n).text).not.toContain("O navegador informou");
  });
});

describe("envio", () => {
  it("grava a mensagem, envia com a chave do aviso e marca enviado", async () => {
    await expect(enviarAvisosPendentes()).resolves.toEqual({
      enviados: 1,
      desistidos: 0,
      depois: 0,
    });
    expect(resultados()).toEqual(["tentando", "enviado"]);
    expect(estado.email.mock.calls[0]![0]).toMatchObject({
      to: "dona@exemplo.test",
      chaveDeIdempotencia: "aviso/a1",
      semResposta: true,
    });
    expect(estado.registros[0]!._mensagem).toMatchObject({ to: "dona@exemplo.test" });
  });

  it("a repetição manda o corpo gravado, mesmo que o endereço tenha mudado", async () => {
    const mensagem = { to: "a@b.test", subject: "s", html: "h", text: "t" };
    estado.fila = [item({ mensagem, destino: "outro@b.test" })];
    await enviarAvisosPendentes();
    expect(estado.email).toHaveBeenCalledWith(expect.objectContaining(mensagem));
  });

  it.each([undefined, 500, 409, 429, 401])(
    "resposta incerta (%s): fica para repetir",
    async (s) => {
      estado.email.mockResolvedValue({ ok: false, error: "x", status: s });
      await expect(enviarAvisosPendentes()).resolves.toMatchObject({ depois: 1 });
      expect(resultados()).toEqual(["tentando"]);
    },
  );

  it("recusa definitiva: desiste", async () => {
    estado.email.mockResolvedValue({ ok: false, error: "x", status: 422 });
    await enviarAvisosPendentes();
    expect(resultados()).toEqual(["tentando", "desistido"]);
  });

  it.each([
    [{ destino: null }, "sem_destinatario"],
    [{ tipo: "outro" }, "sem_texto"],
  ])("não envia e registra o motivo (%o)", async (mudar, motivo) => {
    estado.fila = [item(mudar)];
    await enviarAvisosPendentes();
    expect(estado.email).not.toHaveBeenCalled();
    expect(estado.registros).toEqual([
      expect.objectContaining({ _resultado: "desistido", _motivo: motivo }),
    ]);
  });

  it("um item malformado não segura os outros", async () => {
    estado.fila = [{ id: 1 }, item()];
    await expect(enviarAvisosPendentes()).resolves.toMatchObject({ enviados: 1, depois: 1 });
  });
});

it("pedido para entrar sem o aplicativo: diz a data, como voltar e como cancelar", () => {
  const aviso = montarAviso("conta.saida_do_fator", {
    passo: "pedida",
    libera_em: "2027-01-04T15:00:00Z",
  })!;
  expect(aviso.text).toContain("às 12:00 (horário de Brasília)");
  expect(aviso.text).toContain("Perdi o aplicativo e os códigos");
  expect(aviso.text).toContain("Cancelar o pedido");
  expect(aviso.text).toContain("a conta não troca de e-mail, senha nem telefone");
  expect(montarAviso("conta.saida_do_fator", {})).toBeNull();
  expect(montarAviso("conta.saida_do_fator", { passo: "pedida" })).toBeNull();
});

it("saída cancelada e concluída: dizem o que mudou e com quem falar", () => {
  const cancelada = montarAviso("conta.saida_do_fator", { passo: "cancelada" })!;
  expect(cancelada.text).toContain("Se não foi você quem cancelou");
  const concluida = montarAviso("conta.saida_do_fator", { passo: "concluida" })!;
  expect(concluida.subject).toContain("aplicativo autenticador saiu");
  for (const a of [cancelada, concluida]) expect(a.text).toContain("/contato");
});
