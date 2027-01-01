import { beforeEach, describe, expect, it, vi } from "vitest";

/** 3565: o código só é gasto depois que o banco diz que pode, e a conta antiga fica sabendo. */
const m = vi.hoisted(() => ({
  passos: [] as string[],
  respostas: [] as { data: unknown; error: { code: string } | null }[],
  recusa: null as string | null,
  entrada: { ok: true, access_token: "a", refresh_token: "r", conta: "nova" } as object,
  push: vi.fn(),
  lote: vi.fn(),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/infra/push.server", () => ({
  sendPushToUser: m.push,
  sendPushBatch: m.lote,
}));
vi.mock("@/lib/conta/codigo-do-whatsapp.server", () => ({
  recusaDoCodigo: async (fone: string, codigo: string) => {
    m.passos.push(`codigo:${fone}:${codigo}`);
    return m.recusa;
  },
}));
vi.mock("@/lib/conta/entrada-whatsapp.server", () => ({
  LIMITE_DE_TROCAS: "limite",
  abrirContaDoNumero: async (fone: string) => {
    m.passos.push(`abre:${fone}`);
    return m.entrada;
  },
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (_nome: string, a: { _provado?: string }) => {
      m.passos.push(a._provado ? `troca:${a._provado}` : "confere");
      return m.respostas.shift();
    },
  },
}));
const { comecar, conferirContaNova } = await import("@/lib/conta/conta-nova.server");

const banco = (situacao: string, horarios = "vao", avisar?: object[]) => ({
  data: { situacao, telefone: "5511977770001", horarios, avisar },
  error: null,
});

beforeEach(() => {
  m.passos.length = 0;
  m.recusa = null;
  m.respostas = [banco("pode"), banco("solto")];
  m.entrada = { ok: true, access_token: "a", refresh_token: "r", conta: "nova" };
  m.push.mockReset().mockResolvedValue(undefined);
  m.lote.mockReset().mockResolvedValue(undefined);
});

describe("começar uma conta nova", () => {
  it("confere, gasta o código, troca e abre a conta do número, nesta ordem", async () => {
    await expect(comecar("velha", "s1", "123456")).resolves.toMatchObject({ conta: "nova" });
    expect(m.passos).toEqual([
      "confere",
      "codigo:5511977770001:123456",
      "troca:5511977770001",
      "abre:5511977770001",
    ]);
  });

  it("a conta antiga é avisada, também nos aparelhos que o banco desligou, e a falha do aviso não desfaz a troca", async () => {
    const desligada = {
      id: "i1",
      endpoint: "https://push.exemplo.test/abc",
      p256dh: "p",
      auth: "a",
    };
    m.respostas = [banco("pode"), banco("solto", "ficam", [desligada])];
    await comecar("velha", "s1", "123456");
    const recado = expect.objectContaining({ title: "O seu WhatsApp saiu da conta" });
    expect(m.push.mock.calls).toEqual([["velha", recado]]);
    expect(m.lote.mock.calls).toEqual([[[desligada], recado]]);
    m.respostas = [banco("pode"), banco("solto")];
    m.push.mockRejectedValue(new Error("fora"));
    m.lote.mockRejectedValue(new Error("fora"));
    await expect(comecar("velha", "s1", "123456")).resolves.toMatchObject({ ok: true });
  });

  it("ataque: código errado não tira o número de ninguém", async () => {
    m.recusa = "código inválido";
    await expect(comecar("velha", "s1", "000000")).resolves.toEqual({
      ok: false,
      error: "código inválido",
    });
    expect(m.passos).toEqual(["confere", "codigo:5511977770001:000000"]);
    expect(m.push).not.toHaveBeenCalled();
  });

  it.each([
    [{ data: { situacao: "limite" }, error: null }],
    [{ data: { situacao: "nao_se_aplica" }, error: null }],
    [{ data: null, error: { code: "57014" } }],
  ])("quando o banco não deixa, nem o código é gasto: %j", async (resposta) => {
    m.respostas = [resposta];
    await expect(comecar("velha", "s1", "123456")).resolves.toMatchObject({ ok: false });
    expect(m.passos).toEqual(["confere"]);
    m.respostas = [resposta];
    await expect(conferirContaNova("velha", "s1")).resolves.toMatchObject({ ok: false });
  });

  it("mudou entre conferir e trocar: não abre conta nem avisa", async () => {
    m.respostas = [banco("pode"), { data: { situacao: "nao_se_aplica" }, error: null }];
    await expect(comecar("velha", "s1", "123456")).resolves.toMatchObject({ ok: false });
    expect(m.passos).not.toContain("abre:5511977770001");
    expect(m.push).not.toHaveBeenCalled();
  });

  it("o número saiu e a sessão falhou: manda entrar de novo", async () => {
    m.entrada = { ok: false, error: "falha ao criar sessão" };
    await expect(comecar("velha", "s1", "123456")).resolves.toMatchObject({
      code: "ENTRE_DE_NOVO",
    });
  });
});
