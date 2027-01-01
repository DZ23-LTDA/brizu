import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  enviar: vi.fn(),
  salvar: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return opcoes;
  },
}));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: { email: "dona@exemplo.test" } }) }));
// Super_admin: vê também o painel da automação diária, como na tela real.
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ contexts: [{ kind: "platform" }] }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({
      select: () => ({ order: () => Promise.resolve({ data: [], error: null }) }),
    }),
  },
}));
vi.mock("@/lib/contracts/blog.contract", async (importarOriginal) => ({
  ...(await importarOriginal<typeof import("@/lib/contracts/blog.contract")>()),
  getBlogGenerationStatus: vi.fn().mockResolvedValue({ ok: false, message: "Indisponível" }),
  runBlogGeneration: vi.fn(),
}));

vi.mock("@/lib/conteudo/blog-post.functions", () => ({
  salvarPostDoBlog: mocks.salvar,
  mudarPublicacaoDoPost: vi.fn(),
}));
vi.mock("@/lib/conteudo/imagem-do-blog.functions", () => ({ enviarImagemDoBlog: mocks.enviar }));
vi.mock("@/lib/loja/preparar-foto-da-loja", () => ({
  FOTO_NAO_ACEITA: "não",
  prepararFotoDaLoja: async () => ({ fotoBase64: "QUJD" }),
}));

await import("@/routes/_authenticated/admin/blog");

function renderizar() {
  const Tela = mocks.componente!;
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={cliente}>
      <Tela />
    </QueryClientProvider>,
  );
}

/** O painel que a aba marcada como ativa declara controlar (aria-controls). */
function painelDaAbaAtiva() {
  const ativa = screen.getByRole("tab", { selected: true });
  const alvo = ativa.getAttribute("aria-controls");
  return { ativa, alvo, painel: alvo ? document.getElementById(alvo) : null };
}

describe("Blog do admin: abas e categorias", () => {
  it("a aba ativa aponta para um painel que existe no DOM e guarda a lista", async () => {
    renderizar();
    await screen.findByRole("heading", { name: "Blog" });

    const { ativa, alvo, painel } = painelDaAbaAtiva();
    expect(alvo).toBeTruthy();
    expect(painel).not.toBeNull();
    expect(painel!.getAttribute("role")).toBe("tabpanel");
    expect(painel!.getAttribute("aria-labelledby")).toBe(ativa.id);
    await waitFor(() => expect(painel!.textContent).toContain("Nenhum post em"));
  });

  it("ao trocar de aba, a nova aba ativa também aponta para um painel existente", async () => {
    renderizar();
    await screen.findByRole("heading", { name: "Blog" });

    // O Radix troca de aba no mouseDown (botão principal), não no click.
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Rascunhos/ }), { button: 0 });

    await waitFor(() => {
      const { ativa, painel } = painelDaAbaAtiva();
      expect(ativa.textContent).toMatch(/Rascunhos/);
      expect(painel).not.toBeNull();
      expect(painel!.getAttribute("aria-labelledby")).toBe(ativa.id);
    });
  });

  it("o botão de adicionar categoria, só com o ícone de mais, tem nome acessível", async () => {
    renderizar();
    await screen.findByRole("heading", { name: "Blog" });

    const botao = screen.getByRole("button", { name: "Adicionar categoria" });
    expect(botao.textContent?.trim()).toBe("");
  });

  it("a situação da automação não carregou: diz a falha e tenta de novo", async () => {
    const { getBlogGenerationStatus } = await import("@/lib/contracts/blog.contract");
    renderizar();
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Não foi possível ler a situação da automação.",
    );
    expect(document.body.textContent).not.toContain("Recurso indisponível");
    vi.mocked(getBlogGenerationStatus).mockResolvedValueOnce({
      ok: true,
      data: { enabled: false, last_run_at: null, generated_today: 0 },
    } as Awaited<ReturnType<typeof getBlogGenerationStatus>>);
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText(/^Desativada, última execução: nunca/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("salvar que falha e se repete envia a capa uma vez só, e grava o endereço dela", async () => {
    mocks.enviar.mockResolvedValue({ url: "https://banco.test/capa.webp" });
    mocks.salvar
      .mockRejectedValueOnce(new Error("rede"))
      .mockResolvedValueOnce({ id: "p1", falhas: [] });
    renderizar();
    fireEvent.click(await screen.findByRole("button", { name: "Novo post" }));
    fireEvent.change(screen.getAllByRole("textbox")[0]!, { target: { value: "Corte" } });
    fireEvent.change(screen.getByTestId("blog-capa-arquivo"), {
      target: { files: [new File(["x"], "capa.jpg")] },
    });
    await screen.findByAltText("Foto escolhida, ainda não salva");
    const salvar = screen.getByRole("button", { name: "Salvar" });
    fireEvent.click(salvar);
    await waitFor(() => expect(mocks.salvar).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(salvar).toBeEnabled());
    fireEvent.click(salvar);
    await waitFor(() => expect(mocks.salvar).toHaveBeenCalledTimes(2));
    expect(mocks.enviar).toHaveBeenCalledTimes(1);
    expect(mocks.salvar.mock.calls[1]![0]).toMatchObject({
      data: { cover_url: "https://banco.test/capa.webp" },
    });
  });
});
