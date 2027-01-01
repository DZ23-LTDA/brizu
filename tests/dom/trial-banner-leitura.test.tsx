import { render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

// Modo de leitura no topo do painel: quem escolhe plano vê o botão; a recepção vê o pedido à dona.

vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));
vi.mock("@/lib/financeiro/entitlements", () => ({
  fetchEntitlements: vi.fn(async () => ({ state: { access: "RESTRICTED", trialEndsAt: null } })),
  accessMessage: vi.fn(() => ({
    title: "Sua conta está em modo de leitura",
    detail: "Escolha um plano para voltar a alterar.",
  })),
}));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { TrialBanner } = await import("@/components/trial-banner");

/** O texto que uma loja de aplicativos mostra: o CSS esconde .so-web e a frase da outra plataforma (src/styles.css). */
function noAplicativo(caixa: HTMLElement, plataforma: "iphone" | "android") {
  const copia = caixa.cloneNode(true) as HTMLElement;
  const outra = plataforma === "iphone" ? "android" : "iphone";
  for (const e of copia.querySelectorAll(`.so-web, .so-${outra}, a[href="/planos"]`)) e.remove();
  return copia;
}

describe("aviso no aplicativo: nada de vender plano", () => {
  const abrir = async (access: string, podeEscolherPlano: boolean) => {
    const { fetchEntitlements } = await import("@/lib/financeiro/entitlements");
    vi.mocked(fetchEntitlements).mockResolvedValueOnce({
      state: { access, trialEndsAt: new Date(Date.now() + 2 * 86_400_000 - 1000).toISOString() },
    } as never);
    render(
      <TrialBanner
        shopId={`loja-${access}`}
        fuso="America/Sao_Paulo"
        podeEscolherPlano={podeEscolherPlano}
      />,
    );
    return screen.findByRole("status");
  };

  it("iPhone: não cita o site, e os botões levam ao que continua e ao suporte", async () => {
    const tela = noAplicativo(await abrir("TRIAL", true), "iphone");
    expect(tela.textContent).toContain(
      "Seus dados continuam guardados. Não é possível contratar nem mudar de plano pelo aplicativo.",
    );
    expect(tela.textContent).not.toMatch(/site|navegador|e-mail|Assine|brizu\.com/i);
    expect([...tela.querySelectorAll("a")].map((a) => a.textContent)).toEqual([
      "Ver o que continua funcionando",
      "Falar com o suporte",
    ]);
  });

  it("Android: cita o site sem link", async () => {
    const tela = noAplicativo(await abrir("RESTRICTED", true), "android");
    expect(tela.textContent).toContain(
      "Para escolher um plano, acesse o site do Brizu pelo navegador.",
    );
    expect(tela.querySelector('a[href*="planos"], a[href*="brizu.com"]')).toBeNull();
  });

  it("equipe: só a frase, sem botão e sem falar de contratar", async () => {
    const tela = noAplicativo(await abrir("RESTRICTED", false), "android");
    expect(tela.textContent).toContain(
      "Fale com a pessoa responsável pelo estabelecimento sobre o plano.",
    );
    expect(tela.textContent).not.toMatch(/site do Brizu/);
    expect(tela.querySelector("a")).toBeNull();
  });
});

describe("aviso de modo de leitura no painel", () => {
  it("dona e gerência veem 'Escolher um plano' com o link de planos", async () => {
    render(<TrialBanner shopId="loja-a" fuso="America/Sao_Paulo" podeEscolherPlano />);
    const link = await screen.findByRole("link", { name: /Escolher um plano/ });
    expect(link.getAttribute("href")).toBe("/planos");
  });

  it("recepção não vê o botão de planos e lê o pedido à dona", async () => {
    render(<TrialBanner shopId="loja-a" fuso="America/Sao_Paulo" podeEscolherPlano={false} />);
    expect(
      await screen.findByText("Fale com a pessoa responsável pelo estabelecimento sobre o plano."),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: /plano/i })).toBeNull();
  });

  it("sem informar o papel, o padrão é não mostrar o botão de planos", async () => {
    render(<TrialBanner shopId="loja-a" fuso="America/Sao_Paulo" />);
    await waitFor(() =>
      expect(
        screen.getByText("Fale com a pessoa responsável pelo estabelecimento sobre o plano."),
      ).toBeTruthy(),
    );
    expect(screen.queryByRole("link", { name: /plano/i })).toBeNull();
  });

  it("aviso não severo (trial acabando): recepção não vê 'Ver planos', lê o pedido à dona", async () => {
    const { fetchEntitlements } = await import("@/lib/financeiro/entitlements");
    vi.mocked(fetchEntitlements).mockResolvedValueOnce({
      state: { access: "TRIAL", trialEndsAt: new Date(Date.now() + 2 * 86_400_000).toISOString() },
    } as never);
    render(<TrialBanner shopId="loja-b" fuso="America/Sao_Paulo" podeEscolherPlano={false} />);
    expect(
      await screen.findByText("Fale com a pessoa responsável pelo estabelecimento sobre o plano."),
    ).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Ver planos/ })).toBeNull();
  });

  it("aviso não severo: dona e gerência continuam com 'Ver planos'", async () => {
    const { fetchEntitlements } = await import("@/lib/financeiro/entitlements");
    vi.mocked(fetchEntitlements).mockResolvedValueOnce({
      state: { access: "TRIAL", trialEndsAt: new Date(Date.now() + 2 * 86_400_000).toISOString() },
    } as never);
    render(<TrialBanner shopId="loja-c" fuso="America/Sao_Paulo" podeEscolherPlano />);
    const link = await screen.findByRole("link", { name: /Ver planos/ });
    expect(link.getAttribute("href")).toBe("/planos");
  });
});
