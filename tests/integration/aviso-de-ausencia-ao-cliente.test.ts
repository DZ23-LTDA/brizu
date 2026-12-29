import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, enviar, conferir, link } = vi.hoisted(() => ({
  rpc: vi.fn(),
  enviar: vi.fn(),
  conferir: vi.fn(async () => new Set<string>()),
  link: vi.fn(async (id: string) => `https://app.test/horario#t=${id}`),
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc } }));
vi.mock("@/lib/horario/horario-a-conferir.server", () => ({ horariosAConferir: conferir }));
vi.mock("@/lib/link-do-horario.server", () => ({ criarLinkDoHorario: link }));
vi.mock("@/lib/avisos/aviso-por-um-canal.server", () => ({
  avisarPorUmCanal: async (_envio: unknown, ler: () => Promise<unknown>) => {
    const recado = (await ler()) as { mensagem: (n: string | null, a: boolean) => string } | null;
    if (!recado) return null;
    enviar(recado.mensagem((recado as unknown as { cliente: string | null }).cliente, true));
    return { desfecho: "enviado", dito: null };
  },
}));

import { entregarAvisoDeAusencia } from "@/lib/avisos/aviso-de-ausencia-ao-cliente.server";

const horario = (id: string, extra: object = {}) => ({
  id,
  cliente: "Ana",
  servico: "Serviço",
  inicio: "2030-01-15T17:00:00Z",
  situacao: "confirmed",
  profissional: "Caio",
  ainda_ausente: false,
  mudou: false,
  telefone: "11999990000",
  ...extra,
});
const banco = (horarios: unknown[]) =>
  rpc.mockResolvedValue({
    data: {
      ausente: "Bia",
      estabelecimento: "Estúdio Sol",
      fuso: "America/Sao_Paulo",
      horarios,
    },
    error: null,
  });
const pedido = (ofertas: string[] = []) => ({
  eventoId: "e",
  lojaId: "loja",
  ausencia: "u",
  horarios: ["a", "b", "c"].map((id) => ({ id, oferta: ofertas.includes(id) })),
});

beforeEach(() => {
  vi.clearAllMocks();
  conferir.mockResolvedValue(new Set<string>());
});

describe("aviso único da ausência", () => {
  it("junta cancelado, passado adiante e a escolher numa mensagem, com os nomes de quem é cada um", async () => {
    banco([
      horario("a", { situacao: "canceled" }),
      horario("b", { mudou: true }),
      horario("c", { cliente: "Lia", ainda_ausente: true }),
    ]);
    await entregarAvisoDeAusencia(pedido(["c"]));
    const texto = enviar.mock.calls[0][0] as string;
    expect(enviar).toHaveBeenCalledTimes(1);
    expect(texto).toContain("Olá, Ana! Bia não poderá atender no horário marcado em Estúdio Sol.");
    expect(texto).toMatch(/Serviço de Ana, .*: cancelado\./);
    expect(texto).toContain("agora com Caio.");
    expect(texto).toMatch(/Serviço de Lia, .*: escolha o melhor para você: https:\/\/app\.test/);
    expect(link).toHaveBeenCalledTimes(1);
  });

  it("ausência desfeita, sem mudança nenhuma, não envia", async () => {
    banco([horario("c")]);
    expect(await entregarAvisoDeAusencia(pedido(["c"]))).toBe("calado");
    expect(enviar).not.toHaveBeenCalled();
  });

  it("número a conferir não recebe nome nem link", async () => {
    conferir.mockResolvedValue(new Set(["c"]));
    banco([horario("c", { ainda_ausente: true })]);
    await entregarAvisoDeAusencia(pedido(["c"]));
    const texto = enviar.mock.calls[0][0] as string;
    expect(texto.startsWith("Olá!")).toBe(true);
    expect(texto).toContain("fale com o estabelecimento para escolher outro horário.");
    expect(link).not.toHaveBeenCalled();
  });

  it("falha na leitura volta para a fila", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "fora" } });
    await expect(entregarAvisoDeAusencia(pedido())).rejects.toThrow("ausencia_read_failed");
  });
});
