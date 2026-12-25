import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * F22: o aviso do Início diz a CAUSA do plano pelo estado de acesso (carência, modo de leitura), numa linha só,
 * e o botão "Ver plano" só aparece para quem gerencia a loja (dono, admin, gerente): nem a recepção nem o
 * profissional gerenciam o plano. Sem relógio: os textos não têm data (o prazo é dos lembretes de cobrança).
 */
const mocks = vi.hoisted(() => ({
  prontidao: {
    data: [{ ready: false, missing: ["plan_not_active", "plan_no_online_booking"] }] as unknown,
  },
  erro: null as unknown,
  estado: { tier: "pro", access: "GRACE" } as null | { tier: string; access: string },
  venceu: "2026-12-22T18:00:00Z" as string | null,
  vencimentoErro: false,
  contextos: [{ kind: "admin", shopId: "loja-1", role: "owner" }] as Array<{
    kind: string;
    shopId: string;
    role: string;
  }>,
}));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children, to }: { children: ReactNode; to: string }) => <a href={to}>{children}</a>,
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: () => Promise.resolve({ data: mocks.prontidao.data, error: mocks.erro }),
    // o vencimento do plano (lido só na carência): shops.plan_expires_at
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () =>
            mocks.vencimentoErro
              ? Promise.resolve({ data: null, error: { message: "falhou" } })
              : Promise.resolve({ data: { plan_expires_at: mocks.venceu }, error: null }),
        }),
      }),
    }),
  },
}));
vi.mock("@/hooks/use-estado-do-plano", () => ({ useEstadoDoPlano: () => mocks.estado }));
vi.mock("@/hooks/use-contexts", () => ({ useUserContexts: () => ({ contexts: mocks.contextos }) }));

import { AvisoDeProntidao } from "@/components/admin/aviso-de-prontidao";

beforeEach(() => {
  mocks.prontidao = {
    data: [{ ready: false, missing: ["plan_not_active", "plan_no_online_booking"] }],
  };
  mocks.erro = null;
  mocks.estado = { tier: "pro", access: "GRACE" };
  mocks.venceu = "2026-12-22T18:00:00Z";
  mocks.vencimentoErro = false;
  mocks.contextos = [{ kind: "admin", shopId: "loja-1", role: "owner" }];
});
afterEach(cleanup);

function abrir() {
  const cliente = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={cliente}>
      <AvisoDeProntidao shopId="loja-1" fuso="America/Sao_Paulo" />
    </QueryClientProvider>,
  );
}

describe("AvisoDeProntidao: motivos de plano", () => {
  it("carência: uma linha com o texto da carência e o botão Ver plano para a dona", async () => {
    abrir();
    expect(
      await screen.findByText(/Pagamento pendente: o agendamento online está pausado/),
    ).toBeInTheDocument();
    // o vencimento chega por uma leitura própria: com ele, o aviso diz o dia (vencimento + 3 dias, no fuso da loja)
    expect(
      await screen.findByText(/em 25\/12 a conta passa a perfil Vitrine \(sem agenda\)/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/plan_no_online_booking/)).toBeNull();
    expect(screen.queryByText("O plano da conta não está ativo")).toBeNull();
    expect(screen.getByText(/Falta 1 item/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Ver plano/ })).toHaveAttribute(
      "href",
      "/admin/assinaturas",
    );
  });

  it("carência sem o vencimento conhecido: a frase sem data, sem inventar dia", async () => {
    mocks.venceu = null;
    abrir();
    expect(
      await screen.findByText(/passada a carência a conta passa a perfil Vitrine/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\d\d\/\d\d/)).toBeNull();
  });

  it("carência com a leitura do vencimento falhando: a frase sem data", async () => {
    mocks.vencimentoErro = true;
    abrir();
    expect(
      await screen.findByText(/passada a carência a conta passa a perfil Vitrine/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/\d\d\/\d\d/)).toBeNull();
  });

  it("modo de leitura: a linha do modo de leitura", async () => {
    mocks.estado = { tier: "free", access: "RESTRICTED" };
    abrir();
    expect(
      await screen.findByText("Modo de leitura: a conta está em perfil Vitrine (sem agenda)."),
    ).toBeInTheDocument();
  });

  it("estado desconhecido ou ainda sem leitura mantém o texto de antes, sem palpite", async () => {
    mocks.estado = null;
    abrir();
    expect(await screen.findByText("O plano da conta não está ativo")).toBeInTheDocument();
    expect(
      screen.getByText("O plano da conta não libera o agendamento online"),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Pagamento pendente/)).toBeNull();
  });

  it.each(["reception", "professional"])(
    "%s lê o motivo, mas NÃO vê o botão Ver plano",
    async (papel) => {
      mocks.contextos = [{ kind: "admin", shopId: "loja-1", role: papel }];
      abrir();
      const linha = (await screen.findByText(/Pagamento pendente/)).closest("div") as HTMLElement;
      expect(
        within(linha.parentElement as HTMLElement).queryByRole("link", { name: /Ver plano/ }),
      ).toBeNull();
    },
  );

  it.each(["admin", "manager"])("%s (gestão) também vê o botão Ver plano", async (papel) => {
    mocks.contextos = [{ kind: "admin", shopId: "loja-1", role: papel }];
    abrir();
    expect(await screen.findByRole("link", { name: /Ver plano/ })).toBeInTheDocument();
  });

  it("a recepção vê os botões dos outros motivos, sem o do plano", async () => {
    mocks.contextos = [{ kind: "admin", shopId: "loja-1", role: "reception" }];
    mocks.prontidao = { data: [{ ready: false, missing: ["no_location", "plan_not_active"] }] };
    abrir();
    expect(await screen.findByRole("link", { name: /Informar endereço/ })).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: /Ver plano/ })).toBeNull();
  });

  it("sem motivos ou já pronta: nada aparece", async () => {
    mocks.prontidao = { data: [{ ready: true, missing: [] }] };
    abrir();
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText(/ainda não aparece/)).toBeNull();
  });
});
