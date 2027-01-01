import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ComponentType, ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProviderContext } from "@/components/theme-context";
import { guardarLojaDoPagamento, guardarToken } from "@/lib/financeiro/pagamento-agendamento";

/*
 * 1.217: o prazo do sinal avisa antes de acabar, o leitor de tela ouve só as viradas
 * (não a contagem) e, vencido, há caminho para escolher outro horário.
 */
vi.mock("@tanstack/react-router", async (orig) => ({
  ...(await orig<typeof import("@tanstack/react-router")>()),
  createFileRoute: () => (opcoes: Record<string, unknown>) => ({
    options: opcoes,
    useSearch: () => ({ p: CHAVE }),
  }),
  Link: ({
    children,
    params,
    onClick,
  }: {
    children?: ReactNode;
    params?: Record<string, string>;
    onClick?: () => void;
  }) => (
    <a
      onClick={onClick}
      href={params?.shopSlug ? `/agendar/${params.shopSlug}` : `/${params?.slug ?? ""}`}
    >
      {children}
    </a>
  ),
}));

const api = vi.hoisted(() => ({ ate: null as string | null, nadaCobrado: true, consultas: 0 }));
vi.mock("@/lib/financeiro/reserva-do-pagamento", async (orig) => ({
  ...(await orig<typeof import("@/lib/financeiro/reserva-do-pagamento")>()),
  consultarPagamentoEReserva: async () => {
    api.consultas += 1;
    return { situacao: "pendente", reservadoAte: api.ate, nadaCobrado: api.nadaCobrado };
  },
}));

const CHAVE = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const mod = await import("@/routes/agendamento.pagamento");
const Pagina = (mod.Route as unknown as { options: { component: ComponentType } }).options
  .component;
const PERTO = "Faltam 3 minutos para pagar. Depois disso, o horário volta a ficar livre.";
const LIBERADO = "O prazo para pagar acabou e o horário foi liberado. Nada foi cobrado.";
const daqui = (min: number) => new Date(Date.now() + min * 60_000).toISOString();
const falas = () => screen.getAllByRole("status").map((e) => e.textContent);

async function montar(min: number) {
  api.ate = daqui(min);
  render(
    <ThemeProviderContext.Provider
      value={{ theme: "light", resolvedTheme: "light", setTheme: () => {} }}
    >
      <Pagina />
    </ThemeProviderContext.Provider>,
  );
  await screen.findByRole("heading", { name: /Pagamento pendente|prazo deste horário/ });
}

beforeEach(() => {
  api.nadaCobrado = true;
  api.consultas = 0;
  sessionStorage.clear();
  guardarToken("token-a", CHAVE);
  guardarLojaDoPagamento({ slug: "loja", nome: "Loja Um" }, "token-a", CHAVE);
});

describe("prazo do sinal", () => {
  it("ao abrir fala o prazo uma vez, e a contagem visível não é região falada", async () => {
    await montar(20);
    const contagem = screen.getAllByText(/Faltam 20 minutos para pagar/);
    expect(contagem.map((e) => e.closest("[aria-live]")?.getAttribute("aria-live"))).toContain(
      "off",
    );
    await waitFor(() => expect(falas().join()).toContain("Faltam 20 minutos para pagar"));
    expect(screen.getByRole("button", { name: /Pagar agora/ })).toBeTruthy();
  });

  it("perto do fim diz o que acontece depois", async () => {
    await montar(3);
    await waitFor(() => expect(falas()).toContain(PERTO));
    expect(screen.queryByRole("link", { name: "Escolher outro horário" })).toBeNull();
  });

  it("vencido e confirmado: nada foi cobrado, e o botão leva ao mesmo serviço", async () => {
    sessionStorage.setItem(
      "escolhaDoPagamento:loja",
      JSON.stringify({ shopSlug: "loja", serviceId: "s1", professionalId: "p1" }),
    );
    await montar(-1);
    await waitFor(() => expect(falas()).toContain(LIBERADO));
    expect(screen.getByRole("heading", { name: "O prazo deste horário acabou" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Pagar agora/ })).toBeNull();
    const outro = screen.getByRole("link", { name: "Escolher outro horário" });
    expect(outro.getAttribute("href")).toBe("/agendar/loja");
    fireEvent.click(outro);
    expect(sessionStorage.getItem("bookingDraft")).toContain('"serviceId":"s1"');
  });

  it("vencido sem confirmação: está conferindo, sem prometer que nada saiu", async () => {
    api.nadaCobrado = false;
    await montar(-1);
    await waitFor(() => expect(falas().join()).toContain("Estamos conferindo o seu pagamento."));
    expect(screen.queryByText(/Nada foi cobrado/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Escolher outro horário" })).toBeNull();
    expect(screen.getByRole("button", { name: "Atualizar" })).toBeTruthy();
  });

  it("vencido, o servidor para de mandar o prazo: a tela não volta a oferecer pagamento", async () => {
    api.nadaCobrado = false;
    await montar(-1);
    api.ate = null;
    fireEvent.click(await screen.findByRole("button", { name: "Atualizar" }));
    await waitFor(() => expect(api.consultas).toBeGreaterThan(2));
    expect(screen.getByRole("heading", { name: "O prazo deste horário acabou" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Pagar agora/ })).toBeNull();
  });
});
