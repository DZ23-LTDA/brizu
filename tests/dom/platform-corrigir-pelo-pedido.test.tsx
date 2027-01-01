import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A plataforma corrige pelo pedido, sem gestão com acesso (20261124003740): vê só o marcado e não digita valor.
const m = vi.hoisted(() => ({
  abrir: vi.fn(),
  corrigir: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("sonner", () => ({ toast: { success: m.sucesso, error: m.erro, info: m.info } }));
vi.mock("@/lib/lgpd/plataforma-atende.functions", () => ({
  abrirCorrecaoNaPlataforma: m.abrir,
  corrigirNaPlataforma: m.corrigir,
}));

import { CorrigirPelaPlataforma } from "@/components/platform/corrigir-pela-plataforma";

const aberto = {
  situacao: "aberto",
  cliente: "Ana Souza",
  final_do_telefone: "1234",
  falta_conferir: true,
  gestao_mudou_depois: false,
  avisada_que_segue_aberto: false,
  campos: [
    { campo: "nome", situacao: "pode", hoje: "Ana", pedido: "Ana Souza" },
    { campo: "email", situacao: "pode", hoje: "velho@exemplo.com", pedido: null },
    { campo: "outro", situacao: "da_gestao", hoje: null, pedido: null },
  ],
};
const onRespondido = vi.fn();
const montar = () =>
  render(<CorrigirPelaPlataforma pedidoId="p1" onFechar={() => {}} onRespondido={onRespondido} />);
const botao = (nome: string) => screen.getByRole("button", { name: nome }) as HTMLButtonElement;

beforeEach(() => {
  for (const f of [...Object.values(m), onRespondido]) f.mockReset();
  m.abrir.mockResolvedValue(aberto);
});
afterEach(cleanup);

describe("CorrigirPelaPlataforma", () => {
  it("mostra o valor de hoje e o pedido; só corrige depois de conferir o documento", async () => {
    m.corrigir.mockResolvedValue({ situacao: "corrigido" });
    montar();
    expect(await screen.findByText("Hoje: Ana. A pessoa pediu: Ana Souza.")).toBeTruthy();
    expect(
      screen.getByText(
        "Este pedido fala de dados que só o estabelecimento pode ver. Ele continua aberto.",
      ),
    ).toBeTruthy();
    expect(botao("Corrigir este dado: Nome").disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(botao("Corrigir este dado: Nome"));
    await waitFor(() =>
      expect(m.corrigir).toHaveBeenCalledWith({
        data: { pedidoId: "p1", campo: "nome", conferencia: "documento" },
      }),
    );
    // o pedido continua aberto: a lista do que falta é lida de novo
    await waitFor(() => expect(m.abrir).toHaveBeenCalledTimes(2));
    expect(onRespondido).not.toHaveBeenCalled();
  });

  it("gestão que mudou depois exige a justificativa, e o último campo fecha o pedido", async () => {
    m.abrir.mockResolvedValue({ ...aberto, falta_conferir: false, gestao_mudou_depois: true });
    m.corrigir.mockResolvedValue({ situacao: "atendido" });
    montar();
    await screen.findByText(/Por que a plataforma está corrigindo/);
    expect(botao("Corrigir este dado: E-mail").disabled).toBe(true);
    fireEvent.change(screen.getByLabelText(/Por que a plataforma está corrigindo/), {
      target: { value: "Conferi o documento da pessoa" },
    });
    fireEvent.click(botao("Corrigir este dado: E-mail"));
    await waitFor(() => expect(onRespondido).toHaveBeenCalled());
    expect(m.corrigir).toHaveBeenCalledWith({
      data: { pedidoId: "p1", campo: "email", justificativa: "Conferi o documento da pessoa" },
    });
  });

  it("o que ela não pode tratar fica aberto, com o contato do estabelecimento", async () => {
    m.corrigir.mockResolvedValue({
      situacao: "aberto",
      contato: { nome: "Salão da Ana", whatsapp: "11988887777", telefone: null },
    });
    montar();
    fireEvent.click(
      await screen.findByRole("button", { name: "Pedir contato ao estabelecimento" }),
    );
    expect(await screen.findByText(/Contato de Salão da Ana: 11988887777\./)).toBeTruthy();
    expect(m.corrigir).toHaveBeenCalledWith({ data: { pedidoId: "p1" } });
  });

  it.each(["gestao_com_acesso", "ja_respondido"])(
    "%s: nada é feito e a lista é lida de novo",
    async (s) => {
      m.abrir.mockResolvedValue({ situacao: s });
      montar();
      await waitFor(() => expect(onRespondido).toHaveBeenCalled());
      expect(m.info).toHaveBeenCalled();
    },
  );

  it("falha ao abrir tem como tentar de novo", async () => {
    m.abrir.mockRejectedValueOnce(new Error("x")).mockResolvedValue(aberto);
    montar();
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText(/Ana Souza, telefone com final 1234/)).toBeTruthy();
  });
});
