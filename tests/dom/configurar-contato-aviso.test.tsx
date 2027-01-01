import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Assistente "Configure seu estabelecimento", passo 4 (contato, endereço e fotos): o campo
// faltando aparecia só num aviso passageiro que sumia antes de a dona ler
// (PLANO-BRIZU 2.3). Agora a mensagem fica na tela, o campo é marcado e recebe
// o foco, e nada é gravado.

const mocks = vi.hoisted(() => ({
  componente: null as null | (() => ReactNode),
  erro: vi.fn(),
  update: vi.fn(),
  usuario: { id: "dona", user_metadata: { full_name: "Ana" } },
  contextos: {
    contexts: [{ key: "admin:shop-a", kind: "admin", shopId: "shop-a", label: "", path: "/admin" }],
    active: { key: "admin:shop-a", kind: "admin", shopId: "shop-a", label: "", path: "/admin" },
    loading: false,
  },
}));

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (opcoes: { component: () => ReactNode }) => {
    mocks.componente = opcoes.component;
    return { ...opcoes, useSearch: () => ({}) };
  },
  useNavigate: () => vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("@/hooks/use-auth", () => ({ useAuth: () => ({ user: mocks.usuario }) }));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => mocks.contextos }));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: mocks.erro, warning: vi.fn() },
}));
vi.mock("@/components/admin/EvolutionConnector", () => ({ EvolutionConnector: () => null }));
vi.mock("@/lib/loja/foto-da-loja.functions", () => ({ enviarFotoDaLoja: vi.fn() }));
vi.mock("@/lib/loja/onboarding.functions", () => ({ getOnboardingState: vi.fn() }));
vi.mock("@/lib/loja/configurar-loja.functions", () => ({
  aplicarModeloExpediente: vi.fn(),
  criarServicosIniciais: () => Promise.resolve({ ok: true, criados: 1 }),
  ligarAgendamentoOnline: vi.fn(),
  montarEquipeInicial: () => Promise.resolve({ avisos: [] }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (tabela: string) => {
      const resposta =
        tabela === "shops"
          ? {
              data: {
                id: "shop-a",
                name: "Loja A",
                slug: "loja-a",
                ramos: [],
                phone: null,
                address: null,
                city: null,
                state: null,
                logo_url: null,
                cover_url: null,
                whatsapp_instance_name: null,
                whatsapp_status: null,
              },
              error: null,
            }
          : {
              data: [{ weekday: 1, closed: false, opens_at: "09:00", closes_at: "18:00" }],
              error: null,
            };
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        update: (v: unknown) => {
          mocks.update(v);
          return q;
        },
        maybeSingle: () => Promise.resolve(resposta),
        then: (ok: (v: unknown) => unknown) => Promise.resolve(resposta).then(ok),
      };
      return q;
    },
  },
}));

await import("@/routes/_authenticated/configurar");

beforeEach(() => {
  mocks.erro.mockReset();
  mocks.update.mockReset();
});
afterEach(cleanup);

async function irAoPassoDoContato() {
  const Tela = mocks.componente!;
  render(<Tela />);
  // 1. horário: mantém o expediente
  const continuar = await screen.findByRole("button", { name: "Continuar" });
  await waitFor(() => expect((continuar as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(continuar);
  // 2. serviços: um serviço com preço
  await screen.findByRole("heading", { name: /o que você oferece/i });
  for (const caixa of screen.queryAllByRole("checkbox")) {
    if ((caixa as HTMLInputElement).checked) fireEvent.click(caixa);
  }
  fireEvent.click(screen.getByRole("button", { name: /adicionar outro serviço/i }));
  const nomes = screen.getAllByLabelText("Nome do serviço");
  fireEvent.change(nomes[nomes.length - 1]!, { target: { value: "Corte" } });
  const precos = screen.getAllByLabelText("Preço (R$)");
  fireEvent.change(precos[precos.length - 1]!, { target: { value: "40,00" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^salvar/i }));
  });
  // 3. equipe: a dona atende com o nome sugerido
  await screen.findByRole("heading", { name: /quem atende/i });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
  });
  // 4. contato
  await screen.findByRole("heading", { name: /contato, endereço e fotos/i });
}

describe("Assistente, passo 4: campo faltando fica na tela", () => {
  it("telefone vazio: mensagem fixa, campo marcado e focado, nada gravado", async () => {
    await irAoPassoDoContato();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    });
    const alerta = screen.getByRole("alert");
    expect(alerta.textContent).toBe("Informe o telefone ou WhatsApp do estabelecimento com DDD.");
    const tel = screen.getByLabelText(/telefone ou whatsapp do estabelecimento/i);
    expect(tel.getAttribute("aria-invalid")).toBe("true");
    expect(tel.getAttribute("aria-describedby")).toBe(alerta.id);
    expect(document.activeElement).toBe(tel);
    expect(mocks.erro).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("telefone certo e UF inválida: a mensagem troca e aponta a UF", async () => {
    await irAoPassoDoContato();
    fireEvent.change(screen.getByLabelText(/telefone ou whatsapp do estabelecimento/i), {
      target: { value: "(61) 99999-9999" },
    });
    fireEvent.change(screen.getByLabelText(/endereço \(rua/i), {
      target: { value: "Rua das Flores, 10" },
    });
    fireEvent.change(screen.getByLabelText("Cidade"), { target: { value: "Brasília" } });
    fireEvent.change(screen.getByLabelText("UF"), { target: { value: "D1" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Informe endereço, cidade e UF: o cliente precisa saber onde ir.",
    );
    const uf = screen.getByLabelText("UF");
    expect(uf.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(uf);
    expect(screen.getByLabelText("Cidade").getAttribute("aria-invalid")).toBeNull();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("tudo preenchido: a mensagem some e a loja é gravada", async () => {
    await irAoPassoDoContato();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    });
    expect(screen.getByRole("alert")).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/telefone ou whatsapp do estabelecimento/i), {
      target: { value: "(61) 99999-9999" },
    });
    fireEvent.change(screen.getByLabelText(/endereço \(rua/i), {
      target: { value: "Rua das Flores, 10" },
    });
    fireEvent.change(screen.getByLabelText("Cidade"), { target: { value: "Brasília" } });
    fireEvent.change(screen.getByLabelText("UF"), { target: { value: "df" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Continuar" }));
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(mocks.update).toHaveBeenCalledWith(
      expect.objectContaining({ phone: "61999999999", state: "DF" }),
    );
  });
});
