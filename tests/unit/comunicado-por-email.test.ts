/**
 * Comunicado por e-mail (3469): só sai depois de o banco dizer que ainda vale; a mensagem é gravada antes; a repetição manda o
 * MESMO corpo com a mesma chave; limite do provedor para a rodada; quem deixou de ser responsável não recebe.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  fila: [] as unknown[],
  registros: [] as Array<Record<string, unknown>>,
  aindaVale: true,
  email: vi.fn(),
  de: "Brizu <nao-responda@brizu.example.com>" as string | undefined,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "rate_limit_check") return { data: [{ allowed: true }], error: null };
      if (nome === "brizu_comunicados_a_enviar") return { data: estado.fila, error: null };
      estado.registros.push(args);
      return { data: args._resultado !== "tentando" || estado.aindaVale, error: null };
    },
  },
}));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: (...a: unknown[]) => estado.email(...a) }));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (n: string) => (n === "EMAIL_FROM" ? estado.de : undefined),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

const { enviarComunicadosPendentes, montarEmailDoComunicado } =
  await import("@/lib/plataforma/comunicado-por-email.server");

const PARADA = {
  tipo: "parada" as const,
  titulo: "Troca de servidor",
  texto: "O painel fica fora.\n<b>Anote</b> os horários.",
  comeca_em: "2026-12-29T01:00:00Z",
  termina_em: "2026-12-29T02:30:00Z",
};
const item = (extra: Record<string, unknown> = {}) => ({
  ...PARADA,
  id: "e1",
  mensagem: null,
  destino: "dona@exemplo.com",
  fusos: ["America/Sao_Paulo"],
  ...extra,
});
const resultados = () => estado.registros.map((r) => r._resultado);

const rodar = async () => {
  const rodada = enviarComunicadosPendentes();
  // a promessa só é esperada depois de os relógios andarem
  rodada.catch(() => undefined);
  await vi.runAllTimersAsync();
  return rodada;
};

afterEach(() => {
  vi.useRealTimers();
});
beforeEach(() => {
  vi.useFakeTimers();
  estado.fila = [item()];
  estado.registros = [];
  estado.aindaVale = true;
  estado.de = "Brizu <nao-responda@brizu.example.com>";
  estado.email.mockReset().mockResolvedValue({ ok: true });
});

describe("texto do e-mail", () => {
  it("dona de dois relógios lê a hora de cada um, uma vez", () => {
    const { text } = montarEmailDoComunicado(PARADA, [
      "America/Manaus",
      "America/Sao_Paulo",
      "America/Bahia",
    ]);
    expect(text).toContain("28/12/2026, das 21:00 às 22:30 (horário de Manaus).");
    expect(text.match(/horário de Brasília/g)).toHaveLength(1);
  });
  it("o texto entra escapado e com as quebras de linha", () => {
    const { html, subject } = montarEmailDoComunicado(PARADA, ["America/Sao_Paulo"]);
    expect(html).toContain("fora.<br>&lt;b&gt;Anote&lt;/b&gt;");
    expect(subject).toBe("Brizu. Parada: Troca de servidor");
  });
  it("mudança no contrato diz que “Li” não é aceite", () => {
    const { text } = montarEmailDoComunicado({ ...PARADA, tipo: "contrato", termina_em: null }, [
      "America/Sao_Paulo",
      "America/Manaus",
    ]);
    expect(text).toContain("Não é aceite da mudança.");
    expect(text.match(/Vale a partir de/g)).toHaveLength(1);
  });
});

describe("envio", () => {
  it("grava a mensagem, envia com a chave e registra", async () => {
    await expect(rodar()).resolves.toEqual({
      enviados: 1,
      desistidos: 0,
      depois: 0,
    });
    expect(resultados()).toEqual(["tentando", "enviado"]);
    expect(estado.registros[0]!._mensagem).toMatchObject({ to: "dona@exemplo.com" });
    expect(estado.email.mock.calls[0]![0]).toMatchObject({ chaveDeIdempotencia: "comunicado/e1" });
  });
  it("encerrado no meio do caminho: o provedor nem é chamado", async () => {
    estado.aindaVale = false;
    await expect(rodar()).resolves.toMatchObject({ enviados: 0 });
    expect(estado.email).not.toHaveBeenCalled();
  });
  it("repetição manda a mensagem guardada, não uma nova", async () => {
    const guardada = { to: "dona@exemplo.com", from: "x", subject: "antiga", html: "h", text: "t" };
    estado.fila = [item({ mensagem: guardada })];
    await rodar();
    expect(estado.email.mock.calls[0]![0]).toMatchObject(guardada);
  });
  it("sem destino desiste, mesmo com mensagem guardada", async () => {
    estado.fila = [item({ destino: null, mensagem: { to: "antiga@exemplo.com" } })];
    await rodar();
    expect(resultados()).toEqual(["desistido"]);
    expect(estado.email).not.toHaveBeenCalled();
  });
  it("provedor no limite: para a rodada, e nada é dado como enviado ou desistido", async () => {
    estado.fila = [item(), item({ id: "e2" }), item({ id: "e3" })];
    estado.email.mockResolvedValue({ ok: false, status: 429 });
    await expect(rodar()).resolves.toEqual({
      enviados: 0,
      desistidos: 0,
      depois: 3,
    });
    expect(estado.email).toHaveBeenCalledTimes(1);
    expect(resultados()).toEqual(["tentando"]);
  });
  it("recusa definitiva desiste daquele e segue para o próximo", async () => {
    estado.fila = [item(), item({ id: "e2" })];
    estado.email.mockResolvedValueOnce({ ok: false, status: 422 });
    await expect(rodar()).resolves.toEqual({
      enviados: 1,
      desistidos: 1,
      depois: 0,
    });
  });
  it("sem remetente configurado, nada sai e nada se perde", async () => {
    estado.de = undefined;
    await expect(rodar()).resolves.toMatchObject({ depois: 1 });
    expect(estado.registros).toEqual([]);
  });
});
