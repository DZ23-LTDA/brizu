import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CartaoDaMinhaMeta } from "@/components/metas/cartao-da-minha-meta";
import { ListaDeMetas } from "@/components/metas/metas-da-equipe";
import type { LinhaDaEquipe, MetasDaEquipe } from "@/lib/financeiro/metas";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children }: { to: string; children: ReactNode }) => <a href={to}>{children}</a>,
}));

afterEach(cleanup);

const pessoa = (p: Partial<LinhaDaEquipe>): LinhaDaEquipe => ({
  id: "a",
  nome: "Ana",
  ativo: true,
  meta: null,
  realizado: { atendimentos_centavos: 0, sessoes_centavos: 0, atendimentos: 0 },
  devolvido_centavos: 0,
  ausencias: [],
  ...p,
});
const meta = (valor_centavos: number | null, atendimentos: number | null) => ({
  valor_centavos,
  atendimentos,
  alterada: null,
});
function abrir(
  profissionais: LinhaDaEquipe[],
  onSalvar = vi.fn(() => Promise.resolve()),
  outros: Partial<MetasDaEquipe> = {},
) {
  const dados = { mes: "2026-12-01", bloqueio: null, repetiveis: 0, profissionais, ...outros };
  render(<ListaDeMetas dados={dados} onSalvar={onSalvar} />);
  return onSalvar;
}
const pagina = () => (document.body.textContent ?? "").replace(/\u00a0/g, " ");
const digitar = (rotulo: string, value: string) =>
  fireEvent.change(screen.getByLabelText(rotulo), { target: { value } });
const VALOR = "Valor atendido no mês (R$)";
const ATENDIMENTOS = "Atendimentos concluídos no mês";
const salvar = () =>
  act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Salvar meta" }));
  });

describe("metas da equipe", () => {
  it("não é ranking: a ordem é a do nome, mesmo com a última na frente da meta", () => {
    const quase = { atendimentos_centavos: 99_000, sessoes_centavos: 0, atendimentos: 9 };
    abrir([
      pessoa({ id: "z", nome: "Zélia", meta: meta(100_000, null), realizado: quase }),
      pessoa({ id: "b", nome: "Bia", meta: meta(100_000, null) }),
      pessoa({ id: "a", nome: "Ágata" }),
    ]);
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
      "Ágata",
      "Bia",
      "Zélia",
    ]);
    expect(pagina()).not.toMatch(/ranking|1º|lugar|melhor/i);
  });

  it("diz que não é prêmio e que o Financeiro pode ser outro número", () => {
    abrir([pessoa({})]);
    expect(pagina()).toContain("não muda a comissão nem gera pagamento");
    expect(pagina()).toContain("Desconto e devolução não diminuem esse valor.");
  });

  it("devolução aparece ao lado e não sai do valor; sessão de pacote em linha própria", () => {
    abrir([
      pessoa({
        meta: meta(100_000, null),
        realizado: { atendimentos_centavos: 40_000, sessoes_centavos: 10_000, atendimentos: 5 },
        devolvido_centavos: 12_000,
      }),
    ]);
    expect(pagina()).toContain("R$ 500,00 de R$ 1.000,00");
    expect(pagina()).toContain("R$ 120,00 devolvidos neste mês, não descontados.");
    expect(pagina()).toContain("AtendimentosR$ 400,00Sessões de pacoteR$ 100,00");
    expect(screen.getByRole("progressbar", { name: "Valor atendido" })).toHaveAttribute(
      "aria-valuenow",
      "50",
    );
  });

  it("férias ao lado, sem dizer o motivo", () => {
    abrir([
      pessoa({
        ausencias: [
          { de: "2026-12-10", ate: "2026-12-24" },
          { de: "2026-12-31", ate: "2026-12-31" },
        ],
      }),
    ]);
    expect(pagina()).toContain("Fora da agenda: de 10/12 a 24/12, 31/12.");
  });

  it("define a meta na própria linha, só da pessoa escolhida", async () => {
    const onSalvar = abrir([pessoa({}), pessoa({ id: "b", nome: "Bia" })]);
    fireEvent.click(screen.getByRole("button", { name: "Definir meta de Bia" }));
    expect(screen.getByLabelText(VALOR)).toHaveFocus();
    digitar(VALOR, "5.000");
    digitar(ATENDIMENTOS, "80");
    await salvar();
    expect(onSalvar.mock.calls).toEqual([["b", { valor_centavos: 500_000, atendimentos: 80 }]]);
    expect(screen.queryByLabelText(VALOR)).toBeNull();
    expect(screen.getByRole("button", { name: "Definir meta de Bia" })).toHaveFocus();
  });

  it("limpar os dois campos tira a meta, e não grava zero", async () => {
    const onSalvar = abrir([pessoa({ meta: meta(500_000, 80) })]);
    fireEvent.click(screen.getByRole("button", { name: "Alterar meta de Ana" }));
    digitar(VALOR, "");
    digitar(ATENDIMENTOS, "");
    await salvar();
    expect(onSalvar.mock.calls).toEqual([["a", { valor_centavos: null, atendimentos: null }]]);
  });

  it("campo inválido não grava e leva o foco a ele", async () => {
    const onSalvar = abrir([pessoa({ meta: meta(500_000, 80) })]);
    fireEvent.click(screen.getByRole("button", { name: "Alterar meta de Ana" }));
    expect(screen.getByLabelText(VALOR)).toHaveValue("5.000,00");
    digitar(ATENDIMENTOS, "0");
    await salvar();
    expect(onSalvar).not.toHaveBeenCalled();
    expect(screen.getByLabelText(ATENDIMENTOS)).toHaveFocus();
    expect(screen.getByLabelText(ATENDIMENTOS)).toHaveAccessibleDescription(
      "Para não ter meta de atendimentos, deixe o campo vazio.",
    );
  });

  it("falha ao gravar: a linha fica aberta com o que foi digitado", async () => {
    abrir(
      [pessoa({})],
      vi.fn(() => Promise.reject(new Error("Failed to fetch"))),
    );
    fireEvent.click(screen.getByRole("button", { name: "Definir meta de Ana" }));
    digitar(VALOR, "5.000");
    await salvar();
    expect(screen.getByRole("alert").textContent).toContain("Sem conexão com o servidor.");
    expect(screen.getByLabelText(VALOR)).toHaveValue("5.000");
    expect(screen.getByRole("button", { name: "Salvar meta" })).toBeEnabled();
  });

  it("clique duplo grava uma vez", async () => {
    let soltar = () => {};
    const onSalvar = abrir(
      [pessoa({})],
      vi.fn(() => new Promise<void>((ok) => (soltar = ok))),
    );
    fireEvent.click(screen.getByRole("button", { name: "Definir meta de Ana" }));
    digitar(VALOR, "5.000");
    const form = screen.getByLabelText(VALOR).closest("form")!;
    fireEvent.submit(form);
    fireEvent.submit(form);
    expect(onSalvar).toHaveBeenCalledTimes(1);
    await act(async () => soltar());
  });

  it.each(["mes_encerrado", "plano"] as const)("%s: consulta, sem mudar nada", (bloqueio) => {
    abrir([pessoa({ meta: meta(500_000, null) })], undefined, { bloqueio });
    expect(pagina()).toContain("de R$ 5.000,00");
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("quem saiu continua no mês, sem meta nova", () => {
    abrir([pessoa({ ativo: false, meta: meta(null, 10) })]);
    expect(screen.getByText("Inativo")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("ninguém cadastrado: diz o que fazer, só quando dá para fazer", () => {
    abrir([]);
    expect(pagina()).toContain("Se é você quem atende, cadastre-se também.");
    expect(screen.getByRole("link", { name: "Abrir Profissionais" })).toHaveAttribute(
      "href",
      "/admin/profissionais",
    );
    cleanup();
    abrir([], undefined, { bloqueio: "plano" });
    expect(pagina()).toContain("Nenhuma meta nem atendimento neste mês.");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("uma pessoa só: a dona que atende define a própria meta e a vê na mesma tela", async () => {
    const onSalvar = abrir([pessoa({ id: "dona", nome: "Dona" })]);
    fireEvent.click(screen.getByRole("button"));
    digitar(ATENDIMENTOS, "30");
    await salvar();
    expect(onSalvar).toHaveBeenCalledWith("dona", { valor_centavos: null, atendimentos: 30 });
    cleanup();
    abrir([pessoa({ id: "dona", nome: "Dona", meta: meta(null, 30) })]);
    expect(screen.getByRole("heading", { name: "Dona" })).toBeInTheDocument();
    expect(pagina()).toContain("30");
  });
});

describe("a minha meta", () => {
  const realizado = { atendimentos_centavos: 40_000, sessoes_centavos: 0, atendimentos: 5 };

  it("sem meta: nenhum cartão, nenhuma cobrança", () => {
    const { container, rerender } = render(<CartaoDaMinhaMeta minha={null} />);
    expect(container).toBeEmptyDOMElement();
    rerender(
      <CartaoDaMinhaMeta minha={{ mes: "2026-12-01", meta: meta(null, null), realizado }} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("mostra o mês, a mudança com a meta anterior e por que a comissão pode ser de outro mês", () => {
    const { container } = render(
      <CartaoDaMinhaMeta
        minha={{
          mes: "2026-12-01",
          meta: {
            valor_centavos: 80_000,
            atendimentos: null,
            alterada: { dia: "2026-12-12", antes: { valor_centavos: 50_000, atendimentos: 8 } },
          },
          realizado,
        }}
      />,
    );
    const cartao = within(container);
    expect(cartao.getByRole("heading").textContent).toBe("Sua meta de dezembro de 2026");
    const lido = (container.textContent ?? "").replace(/\u00a0/g, " ");
    expect(lido).toContain("Meta alterada em 12/12. Antes: R$ 500,00 e 8 atendimentos.");
    expect(lido).toContain("50%, faltam R$ 400,00");
    expect(lido).toContain("Ela conta o dia do atendimento; a comissão, o dia em que ele foi");
    expect(lido).not.toContain("devolvid");
  });
});
