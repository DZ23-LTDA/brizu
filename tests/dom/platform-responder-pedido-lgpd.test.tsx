import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Pedidos LGPD da plataforma: responder no lugar da gestão que não consegue entrar (20261124003480).
const m = vi.hoisted(() => ({
  listar: vi.fn(),
  abrir: vi.fn(),
  responder: vi.fn(),
  sucesso: vi.fn(),
  erro: vi.fn(),
  info: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@tanstack/react-router", () => ({ createFileRoute: () => (o: unknown) => o }));
vi.mock("sonner", () => ({ toast: { success: m.sucesso, error: m.erro, info: m.info } }));
vi.mock("@/lib/lgpd/pedidos.functions", () => ({
  listarPedidosLgpdPlataforma: m.listar,
  PALAVRA_DE_CONFIRMACAO: "ANONIMIZAR",
}));
vi.mock("@/lib/lgpd/plataforma-atende.functions", () => ({
  abrirPedidoLgpdNaPlataforma: m.abrir,
  responderPedidoLgpdNaPlataforma: m.responder,
}));
vi.mock("@/components/platform/avisos-sem-entrega", () => ({ AvisosSemEntrega: () => null }));
vi.mock("@/components/platform/prazos-de-retencao", () => ({ PrazosDeRetencao: () => null }));
vi.mock("@/components/platform/falta-apagar-fora", () => ({ FaltaApagarFora: () => null }));
vi.mock("@/components/platform/apagar-da-newsletter", () => ({ ApagarDaNewsletter: () => null }));

import { Route } from "@/routes/_authenticated/platform.pedidos-lgpd";

const Pagina = (Route as unknown as { component: ComponentType }).component;
const linha = (id: string, sem_gestao: boolean) => ({
  id,
  loja: id,
  situacao: "aberto",
  pedido_em: "2026-12-01T12:00:00Z",
  prazo_em: "2026-12-16T12:00:00Z",
  idade_dias: 16,
  atrasado: false,
  vencido: false,
  origem: "telefone",
  tipo: "exclusao_na_loja",
  ultimo_aviso_em: null,
  sem_gestao,
});
const aberto = {
  situacao: "aberto",
  cliente: "Ana Souza",
  final_do_telefone: "1234",
  origem: "telefone",
  conferencia: null,
  gestao_mudou_depois: false,
  outras_fichas: 1,
  atendidos: 0,
  horarios_sem_nome: 0,
};

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.listar.mockResolvedValue({
    abertos: 2,
    atrasados: 0,
    vencidos: 0,
    pedidos: [linha("Sem gestão", true), linha("Com gestão", false)],
  });
  m.abrir.mockResolvedValue(aberto);
});
afterEach(cleanup);

async function abrirDialogo(botao: string) {
  render(<Pagina />);
  fireEvent.click(await screen.findByRole("button", { name: botao }));
  const dialogo = await screen.findByRole("dialog");
  await within(dialogo).findByText("Ana Souza, telefone com final 1234");
  return within(dialogo);
}
const escrever = (d: ReturnType<typeof within>, rotulo: RegExp, value: string) =>
  fireEvent.change(d.getByLabelText(rotulo), { target: { value } });

describe("responder pela plataforma", () => {
  it("só aparece onde falta gestão, e não abre nada sozinho", async () => {
    render(<Pagina />);
    const com = (await screen.findByText("Com gestão")).closest("li")!;
    const sem = screen.getByText("Sem gestão").closest("li")!;
    expect(within(com).queryByRole("button")).toBeNull();
    expect(within(sem).getByText("Sem ninguém para responder")).toBeTruthy();
    expect(within(sem).getAllByRole("button")).toHaveLength(2);
    expect(m.abrir).not.toHaveBeenCalled();
  });

  it("apagar pedido da página: só com o documento e a palavra", async () => {
    m.responder.mockResolvedValue("anonimizado");
    const d = await abrirDialogo("Apagar os dados");
    expect(d.getByText("Há outra ficha com este número. Ela não é apagada junto.")).toBeTruthy();
    const botao = () => d.getByRole("button", { name: "Apagar os dados" }) as HTMLButtonElement;
    escrever(d, /digite ANONIMIZAR/, "ANONIMIZAR");
    expect(botao().disabled).toBe(true);
    fireEvent.click(d.getByRole("checkbox"));
    expect(botao().disabled).toBe(false);
    fireEvent.click(botao());
    await waitFor(() => expect(m.sucesso).toHaveBeenCalled());
    expect(m.responder).toHaveBeenCalledWith({
      data: {
        pedidoId: "Sem gestão",
        acao: "apagar",
        confirmacao: "ANONIMIZAR",
        conferencia: "documento",
      },
    });
    await waitFor(() => expect(m.listar).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("gestão que mudou depois do pedido: avisa e exige a justificativa", async () => {
    m.abrir.mockResolvedValue({ ...aberto, gestao_mudou_depois: true });
    m.responder.mockResolvedValue("recusado");
    const d = await abrirDialogo("Recusar o pedido");
    expect(d.getByText(/^A gestão mudou ou foi bloqueada depois deste pedido/)).toBeTruthy();
    const botao = d.getByRole("button", { name: "Recusar o pedido" }) as HTMLButtonElement;
    escrever(d, /^Motivo/, "Processo em andamento");
    expect(botao.disabled).toBe(true);
    escrever(d, /^Por que a plataforma/, "Conta invadida");
    expect(botao.disabled).toBe(false);
    fireEvent.click(botao);
    await waitFor(() =>
      expect(m.responder).toHaveBeenCalledWith({
        data: {
          pedidoId: "Sem gestão",
          acao: "recusar",
          motivo: "Processo em andamento",
          justificativa: "Conta invadida",
        },
      }),
    );
  });

  it("a gestão voltou no meio: diz, fecha e lê a lista de novo", async () => {
    m.abrir.mockResolvedValue({ situacao: "gestao_com_acesso" });
    render(<Pagina />);
    fireEvent.click(await screen.findByRole("button", { name: "Apagar os dados" }));
    await waitFor(() =>
      expect(m.info).toHaveBeenCalledWith(
        "Alguém da gestão voltou a ter acesso. Quem responde é o estabelecimento.",
      ),
    );
    await waitFor(() => expect(m.listar).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("falha ao abrir: tenta de novo; falha ao responder: o que foi escrito continua", async () => {
    m.abrir.mockRejectedValueOnce(new Error("x"));
    render(<Pagina />);
    fireEvent.click(await screen.findByRole("button", { name: "Recusar o pedido" }));
    fireEvent.click(await screen.findByRole("button", { name: "Tentar de novo" }));
    const d = within(await screen.findByRole("dialog"));
    await d.findByText(/Ana Souza/);
    m.responder.mockRejectedValue(new Error("x"));
    escrever(d, /^Motivo/, "Processo em andamento");
    fireEvent.click(d.getByRole("button", { name: "Recusar o pedido" }));
    await waitFor(() => expect(m.erro).toHaveBeenCalled());
    expect((d.getByLabelText(/^Motivo/) as HTMLTextAreaElement).value).toBe(
      "Processo em andamento",
    );
    expect(m.listar).toHaveBeenCalledTimes(1);
  });
});
