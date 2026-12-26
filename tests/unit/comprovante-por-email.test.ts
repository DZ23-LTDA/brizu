/**
 * Envio do comprovante por e-mail (R62, 3273): a mensagem é gravada antes de chamar o provedor, com a mesma
 * Idempotency-Key; resposta incerta fica para repetir o MESMO corpo; recusa definitiva desiste; sem destino ou
 * sem EMAIL_FROM não envia; sem oferta nem descadastro.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const estado = vi.hoisted(() => ({
  fila: [] as unknown[],
  registros: [] as Array<Record<string, unknown>>,
  email: vi.fn(),
  de: "Brizu <nao-responda@brizu.example.com>" as string | undefined,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async (nome: string, args: Record<string, unknown>) => {
      if (nome === "brizu_comprovantes_a_enviar") return { data: estado.fila, error: null };
      estado.registros.push(args);
      return { data: true, error: null };
    },
  },
}));
vi.mock("@/lib/email/send.server", () => ({ sendEmail: (...a: unknown[]) => estado.email(...a) }));
vi.mock("@/lib/config/ambiente.server", () => ({
  lerAmbiente: (n: string) => (n === "EMAIL_FROM" ? estado.de : undefined),
}));
vi.mock("@/lib/link-do-horario.server", () => ({ criarLinkDoHorario: vi.fn() }));
vi.mock("@/lib/infra/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));

const { enviarComprovantesPendentes } =
  await import("@/lib/financeiro/comprovante-por-email.server");

const COMPROVANTE = {
  numero: "C0FFEE12",
  pago_em: "2026-12-20T12:00:00Z",
  valor_centavos: 8000,
  estornado_centavos: 0,
  estado: "pago",
  metodo: "PIX",
  moeda: "BRL",
  tipo: "pagamento",
  estabelecimento: "Estúdio <Lua> www.golpe.example",
  horario: "2026-12-30T17:00:00Z",
  fuso: "America/Sao_Paulo",
};
const item = (extra: Record<string, unknown> = {}) => ({
  id: "f1",
  atualizado: false,
  mensagem: null,
  destino: "quem@exemplo.com",
  comprovante: COMPROVANTE,
  ...extra,
});
const resultados = () => estado.registros.map((r) => r._resultado);

beforeEach(() => {
  estado.fila = [item()];
  estado.registros = [];
  estado.de = "Brizu <nao-responda@brizu.example.com>";
  estado.email.mockReset().mockResolvedValue({ ok: true, id: "e1" });
});

describe("comprovante por e-mail", () => {
  it("provedor lento: a rodada para no teto e o resto fica para a próxima", async () => {
    const agora = vi.spyOn(Date, "now");
    agora.mockReturnValueOnce(0).mockReturnValueOnce(0).mockReturnValue(20_000);
    estado.fila = [item(), item({ id: "f2" })];
    await expect(enviarComprovantesPendentes()).resolves.toEqual({
      enviados: 1,
      desistidos: 0,
      depois: 1,
    });
    agora.mockRestore();
  });

  it("grava a mensagem, envia com a chave do item e marca enviado; sem descadastro nem link", async () => {
    await expect(enviarComprovantesPendentes()).resolves.toEqual({
      enviados: 1,
      desistidos: 0,
      depois: 0,
    });
    expect(resultados()).toEqual(["tentando", "enviado"]);
    const [msg] = estado.email.mock.calls[0]! as [Record<string, unknown>];
    expect(msg.chaveDeIdempotencia).toBe("comprovante/f1");
    expect(msg.headers).toBeUndefined();
    expect(msg.subject).toContain("Comprovante C0FFEE12");
    expect(String(msg.text)).toContain("Não é nota fiscal");
    expect(String(msg.text)).not.toContain("www.golpe.example");
    expect(String(msg.html)).not.toContain("<Lua>");
    expect(estado.registros[0]!._mensagem).toMatchObject({ to: "quem@exemplo.com" });
  });

  it("depois de estorno o assunto diz que é o atualizado", async () => {
    estado.fila = [item({ atualizado: true })];
    await enviarComprovantesPendentes();
    expect(estado.email.mock.calls[0]![0].subject).toContain("Comprovante atualizado");
  });

  it("repetição usa o corpo gravado, sem montar de novo", async () => {
    const mensagem = { to: "a@b.co", from: "x <y@z.co>", subject: "s", html: "h", text: "t" };
    estado.fila = [item({ mensagem, comprovante: null, destino: "outro@b.co" })];
    await enviarComprovantesPendentes();
    expect(estado.email).toHaveBeenCalledWith(
      expect.objectContaining({ ...mensagem, chaveDeIdempotencia: "comprovante/f1" }),
    );
  });

  it.each([undefined, 500, 409, 429, 401])(
    "resposta incerta ou passageira (%s): fica para repetir",
    async (status) => {
      estado.email.mockResolvedValue({ ok: false, error: "x", status });
      await expect(enviarComprovantesPendentes()).resolves.toMatchObject({ depois: 1 });
      expect(resultados()).toEqual(["tentando"]);
    },
  );

  it("recusa definitiva (422): desiste", async () => {
    estado.email.mockResolvedValue({ ok: false, error: "x", status: 422 });
    await enviarComprovantesPendentes();
    expect(resultados()).toEqual(["tentando", "desistido"]);
  });

  it("sem destinatário: não envia e registra o motivo", async () => {
    estado.fila = [item({ destino: null })];
    await enviarComprovantesPendentes();
    expect(estado.email).not.toHaveBeenCalled();
    expect(estado.registros).toEqual([
      expect.objectContaining({ _resultado: "desistido", _motivo: "sem_destinatario" }),
    ]);
  });

  it("sem EMAIL_FROM: não envia e não registra tentativa (volta depois)", async () => {
    estado.de = undefined;
    await expect(enviarComprovantesPendentes()).resolves.toMatchObject({ depois: 1 });
    expect(estado.email).not.toHaveBeenCalled();
    expect(estado.registros).toEqual([]);
  });
});
