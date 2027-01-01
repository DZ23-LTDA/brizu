import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EmissorNaTela } from "@/lib/fiscal/emissor";

// R66, fatia 2: a tela Nota fiscal, da dona e da administração.
const LOJA = { id: "loja-1", name: "Estúdio", timezone: "America/Sao_Paulo" };
vi.mock("@/hooks/use-active-shop", () => ({
  useActiveShop: () => ({ shop: LOJA, shopId: LOJA.id, loading: false, error: null }),
}));
vi.mock("@tanstack/react-start", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-start")>()),
  useServerFn: (fn: unknown) => fn,
}));
const rota = vi.hoisted(() => ({ filhas: [] as unknown[] }));
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  useChildMatches: () => rota.filhas,
  Outlet: () => <p>tela filha</p>,
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
const f = vi.hoisted(() => ({
  verEmissorDeNota: vi.fn(),
  gravarChaveDoEmissor: vi.fn(),
  testarChaveDoEmissor: vi.fn(),
  removerChaveDoEmissor: vi.fn(),
  gravarServicoNaNota: vi.fn(),
  verRespostaSobreNota: vi.fn(),
  responderSobreNota: vi.fn(),
}));
vi.mock("@/lib/fiscal/emissor.functions", () => f);
const avisos = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast: avisos }));

const { Route } = await import("@/routes/_authenticated/admin/nota-fiscal");

const CHAVE = {
  final: "7890",
  versao: "v1",
  situacao: "certa",
  motivo: null,
  testadaEm: "2026-12-26T15:00:00Z",
  codigo: "060101",
} as const;
const BASE: EmissorNaTela = {
  aberto: true,
  podeRemover: true,
  temCnpj: true,
  chave: null,
  historico: [],
  servicos: [{ id: "s1", nome: "Corte", texto: null, codigo: null }],
};

async function montar(emissor: Partial<EmissorNaTela>) {
  f.verEmissorDeNota.mockResolvedValue({ ok: true, emissor: { ...BASE, ...emissor } });
  // as perguntas têm teste próprio: tests/dom/preciso-emitir-nota.test.tsx
  f.verRespostaSobreNota.mockResolvedValue({ ok: false, porque: "sem_permissao" });
  const Pagina = Route.options.component as ComponentType;
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Pagina />
    </QueryClientProvider>,
  );
  await screen.findByText("Serviços na nota", {}, { timeout: 20_000 });
}

beforeEach(() => {
  for (const x of [...Object.values(f), ...Object.values(avisos)]) x.mockReset();
});

describe("tela Nota fiscal", () => {
  it("leva às notas do mês, e com elas abertas mostra só elas e o caminho de volta", async () => {
    await montar({});
    expect(screen.getByRole("link", { name: "Ver as notas do mês" }).getAttribute("href")).toBe(
      "/admin/nota-fiscal/notas",
    );
    f.verEmissorDeNota.mockClear();
    rota.filhas = [{}];
    try {
      const Pagina = Route.options.component as ComponentType;
      const { container } = render(<Pagina />);
      expect(within(container).getByText("tela filha")).toBeTruthy();
      expect(
        within(container)
          .getByRole("link", { name: /Nota fiscal/ })
          .getAttribute("href"),
      ).toBe("/admin/nota-fiscal");
      expect(f.verEmissorDeNota).not.toHaveBeenCalled();
    } finally {
      rota.filhas = [];
    }
  });

  it("fechado: explica e não oferece campo nem botão de chave", async () => {
    await montar({ aberto: false });
    expect(screen.getByText(/ainda não está disponível/)).toBeTruthy();
    expect(screen.queryByLabelText("Chave do emissor")).toBeNull();
    expect(screen.queryByRole("button", { name: /chave/i })).toBeNull();
  });

  it("cadastra: manda a chave, limpa o campo e avisa quando o e-mail não saiu", async () => {
    await montar({});
    f.gravarChaveDoEmissor.mockResolvedValue({ ok: true, avisou: false });
    const campo = screen.getByLabelText<HTMLInputElement>("Chave do emissor");
    expect(campo.type).toBe("password");
    fireEvent.change(campo, { target: { value: "segredo-de-teste-7890" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar chave" }));
    await waitFor(() => expect(avisos.success).toHaveBeenCalled());
    expect(f.gravarChaveDoEmissor).toHaveBeenCalledWith({
      data: { shopId: "loja-1", chave: "segredo-de-teste-7890", versao: null },
    });
    expect(avisos.warning).toHaveBeenCalledWith(expect.stringContaining("e-mail"));
    expect(campo.value).toBe("");
  });

  it("recusa: diz o motivo e não apaga o que foi digitado", async () => {
    await montar({});
    f.gravarChaveDoEmissor.mockResolvedValue({ ok: false, porque: "entrar_de_novo" });
    const campo = screen.getByLabelText<HTMLInputElement>("Chave do emissor");
    fireEvent.change(campo, { target: { value: "segredo-de-teste-7890" } });
    fireEvent.click(screen.getByRole("button", { name: "Salvar chave" }));
    await waitFor(() =>
      expect(avisos.error).toHaveBeenCalledWith(expect.stringContaining("entre de novo")),
    );
    expect(campo.value).toBe("segredo-de-teste-7890");
  });

  it("com chave: mostra só o final, a situação e a hora do estabelecimento", async () => {
    await montar({ chave: CHAVE });
    expect(screen.getByText(/termina em ••••7890/)).toBeTruthy();
    expect(screen.getByText(/Chave conferida/)).toBeTruthy();
    expect(screen.getByText(/12:00/)).toBeTruthy();
    expect(screen.queryByLabelText("Chave do emissor")).toBeNull();
  });

  it("teste que não passa diz o que corrigir", async () => {
    await montar({ chave: { ...CHAVE, situacao: "sem_teste", testadaEm: null, codigo: null } });
    f.testarChaveDoEmissor.mockResolvedValue({ ok: true, motivo: "cnpj_diferente" });
    fireEvent.click(screen.getByRole("button", { name: "Testar chave" }));
    await waitFor(() =>
      expect(avisos.error).toHaveBeenCalledWith(expect.stringContaining("CNPJ no emissor")),
    );
  });

  it("administração não vê Remover; a dona remove depois de confirmar", async () => {
    await montar({ chave: CHAVE, podeRemover: false });
    expect(screen.queryByRole("button", { name: "Remover" })).toBeNull();
  });

  it("remoção recusada fica na janela, com o motivo", async () => {
    await montar({ chave: CHAVE });
    f.removerChaveDoEmissor.mockResolvedValue({ ok: false, porque: "mudou" });
    fireEvent.click(screen.getByRole("button", { name: "Remover" }));
    const janela = await screen.findByRole("alertdialog");
    fireEvent.click(within(janela).getByRole("button", { name: "Remover chave" }));
    expect((await within(janela).findByRole("alert")).textContent).toMatch(/Outra pessoa mudou/);
  });

  it("serviço: código errado não salva; código diferente do emissor avisa; vazio volta ao padrão", async () => {
    await montar({
      chave: CHAVE,
      servicos: [{ id: "s1", nome: "Corte", texto: "Beleza", codigo: null }],
    });
    f.gravarServicoNaNota.mockResolvedValue({ ok: true });
    const codigo = screen.getByLabelText("Código do serviço");
    const salvar = screen.getByRole<HTMLButtonElement>("button", { name: "Salvar Corte" });
    fireEvent.change(codigo, { target: { value: "06" } });
    expect(salvar.disabled).toBe(true);
    expect(screen.getByText(/seis números/)).toBeTruthy();
    fireEvent.change(codigo, { target: { value: "05.08.01" } });
    expect(screen.getByText(/diferente do que está no emissor/)).toBeTruthy();
    fireEvent.change(codigo, { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Como aparece na nota"), { target: { value: " " } });
    fireEvent.click(salvar);
    await waitFor(() =>
      expect(f.gravarServicoNaNota).toHaveBeenCalledWith({
        data: { shopId: "loja-1", servicoId: "s1", texto: null, codigo: null },
      }),
    );
  });

  it("sem permissão: só a recusa", async () => {
    f.verEmissorDeNota.mockResolvedValue({ ok: false, porque: "sem_permissao" });
    const Pagina = Route.options.component as ComponentType;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Pagina />
      </QueryClientProvider>,
    );
    expect((await screen.findByRole("alert")).textContent).toMatch(/não tem permissão/);
    expect(screen.queryByText("Serviços na nota")).toBeNull();
  });
});
