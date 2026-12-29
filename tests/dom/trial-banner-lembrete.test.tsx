import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { textoDoRamo } from "@/lib/loja/ramos";
import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Aviso do período de teste no topo do painel (hierarquia editorial, E8b, 2026-12-22).
 *
 * Com mais de 3 dias pela frente o aviso é LEMBRETE: no celular, uma faixa com o título (que diz
 * quantos dias faltam) e o atalho em contorno; a frase de detalhe só aparece de md para cima.
 * Nos últimos 3 dias, no atraso e no modo de leitura ele é URGENTE: inteiro e com o botão cheio,
 * como sempre foi. O jsdom não calcula layout: "390 px" e "md para cima" são conferidos pelas
 * classes que decidem o que aparece em cada largura.
 */
vi.mock("@tanstack/react-router", () => ({
  Link: ({ to, children, ...rest }: { to: string; children: React.ReactNode }) => (
    <a href={to} {...rest}>
      {children}
    </a>
  ),
}));

type Estado = { access: string; trialEndsAt: string | null };
const plano = vi.hoisted(() => ({
  estado: { access: "TRIAL", trialEndsAt: null } as Estado,
  mensagem: null as null | { title: string; detail: string },
}));
vi.mock("@/lib/financeiro/entitlements", () => ({
  fetchEntitlements: vi.fn(async () => ({ state: plano.estado })),
  accessMessage: vi.fn(() => plano.mensagem),
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));
vi.mock("@/lib/infra/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const { TrialBanner } = await import("@/components/trial-banner");

const DETALHE =
  "Assine um plano para continuar com tudo liberado quando o teste terminar. Seus dados ficam como estão.";

function testeCom(dias: number) {
  plano.estado = {
    access: "TRIAL",
    trialEndsAt: new Date(Date.now() + dias * 86_400_000).toISOString(),
  };
  plano.mensagem = null;
}

afterEach(() => {
  cleanup();
  plano.mensagem = null;
});

const aviso = () => screen.findByRole("status");
const classes = (el: Element) => el.className.split(/\s+/);

describe("aviso de teste: lembrete com folga, urgente no fim", () => {
  it("7 dias, dona: faixa de uma linha no celular, detalhe só de md para cima, atalho em contorno", async () => {
    testeCom(7);
    render(<TrialBanner shopId="loja-7" fuso="America/Sao_Paulo" podeEscolherPlano />);
    const caixa = await aviso();
    // o nome do aviso continua dizendo quantos dias faltam
    expect(caixa.textContent).toContain("Seu teste termina em 7 dias");
    expect(caixa).toHaveAttribute("data-lembrete", "true");
    // 390 px: em linha e mais baixo; de md para cima: o respiro de sempre
    expect(classes(caixa)).toEqual(expect.arrayContaining(["flex-row", "items-center", "p-3"]));
    expect(classes(caixa)).toEqual(expect.arrayContaining(["md:flex-row", "md:p-4"]));
    expect(classes(caixa)).not.toContain("flex-col");
    // a frase de detalhe existe, escondida abaixo de md
    expect(classes(screen.getByText(DETALHE).parentElement!)).toEqual(
      expect.arrayContaining(["hidden", "md:block"]),
    );
    // um só botão forte na tela: o atalho do lembrete é de contorno
    const link = screen.getByRole("link", { name: /Ver planos/ });
    expect(link.getAttribute("href")).toBe("/planos");
    expect(classes(link)).toContain("border");
    expect(classes(link)).not.toContain("bg-primary");
  });

  it("7 dias, recepção: sem atalho, o pedido à dona vai embaixo do título (não em linha)", async () => {
    testeCom(7);
    render(<TrialBanner shopId="loja-7r" fuso="America/Sao_Paulo" podeEscolherPlano={false} />);
    const caixa = await aviso();
    expect(caixa.textContent).toContain("Seu teste termina em 7 dias");
    expect(
      screen.getByText("Fale com a pessoa responsável pelo estabelecimento sobre o plano."),
    ).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(classes(caixa)).toContain("flex-col");
    expect(classes(caixa)).not.toContain("flex-row");
    expect(classes(screen.getByText(DETALHE).parentElement!)).toContain("hidden");
  });

  it.each([
    [3, "Seu teste termina em 3 dias"],
    [1, "Seu teste termina amanhã"],
  ])(
    "%i dia(s): urgente, inteiro em qualquer largura e com o botão cheio",
    async (dias, titulo) => {
      testeCom(dias);
      render(<TrialBanner shopId={`loja-${dias}`} fuso="America/Sao_Paulo" podeEscolherPlano />);
      const caixa = await aviso();
      expect(caixa.textContent).toContain(titulo);
      expect(caixa).not.toHaveAttribute("data-lembrete");
      expect(classes(caixa)).toEqual(expect.arrayContaining(["flex-col", "p-4"]));
      expect(classes(caixa)).not.toContain("p-3");
      expect(classes(screen.getByText(DETALHE).parentElement!)).not.toContain("hidden");
      const link = screen.getByRole("link", { name: /Ver planos/ });
      expect(classes(link)).toContain("bg-primary");
    },
  );

  // 10/12 às 10h em Brasília, a hora do e-mail. O último acaba às 23h no Acre, já dia 14 em Brasília
  it.each([
    ["2026-12-13T18:00:00Z", "America/Sao_Paulo", "Seu teste termina em 3 dias"],
    ["2026-12-14T02:30:00Z", "America/Sao_Paulo", "Seu teste termina em 3 dias"],
    ["2026-12-11T18:00:00Z", "America/Sao_Paulo", "Seu teste termina amanhã"],
    ["2026-12-10T18:00:00Z", "America/Sao_Paulo", "Seu teste termina hoje"],
    ["2026-12-14T04:00:00Z", "America/Rio_Branco", "Seu teste termina em 3 dias"],
  ])("fim em %s, %s: o painel diz o mesmo que o e-mail, '%s'", async (fim, fuso, titulo) => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-10T13:00:00Z") });
    try {
      plano.estado = { access: "TRIAL", trialEndsAt: fim };
      render(<TrialBanner shopId={`loja-${fim}`} fuso={fuso} podeEscolherPlano />);
      const caixa = await aviso();
      expect(caixa.textContent).toContain(titulo);
      expect(caixa).not.toHaveAttribute("data-lembrete");
      const { textoDoTeste } = await import("@/lib/financeiro/billing/lembretes-do-teste.server");
      const tipo = titulo.endsWith("hoje")
        ? "teste_terminou"
        : titulo.endsWith("amanhã")
          ? "teste_em_1_dia"
          : "teste_em_3_dias";
      const { assunto } = textoDoTeste(
        tipo,
        new Date(fim),
        new Date(),
        fuso,
        null,
        textoDoRamo(null),
      );
      expect(assunto.replace(" do Brizu", "")).toBe(titulo);
    } finally {
      vi.useRealTimers();
    }
  });

  it("vencido (modo de leitura): urgente, com a mensagem de acesso e 'Escolher um plano' cheio", async () => {
    plano.estado = { access: "RESTRICTED", trialEndsAt: null };
    plano.mensagem = {
      title: "Sua conta está em modo de leitura",
      detail: "Escolha um plano para voltar a alterar.",
    };
    render(<TrialBanner shopId="loja-vencida" fuso="America/Sao_Paulo" podeEscolherPlano />);
    const caixa = await aviso();
    expect(caixa.textContent).toContain("Sua conta está em modo de leitura");
    expect(caixa).not.toHaveAttribute("data-lembrete");
    expect(classes(caixa)).toEqual(expect.arrayContaining(["flex-col", "p-4"]));
    expect(classes(screen.getByText("Escolha um plano para voltar a alterar."))).not.toContain(
      "hidden",
    );
    expect(classes(screen.getByRole("link", { name: /Escolher um plano/ }))).toContain(
      "bg-primary",
    );
  });

  it("vencido, recepção: o pedido à dona aparece inteiro, sem atalho", async () => {
    plano.estado = { access: "RESTRICTED", trialEndsAt: null };
    plano.mensagem = {
      title: "Sua conta está em modo de leitura",
      detail: "Escolha um plano para voltar a alterar.",
    };
    render(
      <TrialBanner shopId="loja-vencida-r" fuso="America/Sao_Paulo" podeEscolherPlano={false} />,
    );
    await aviso();
    expect(
      screen.getByText("Fale com a pessoa responsável pelo estabelecimento sobre o plano."),
    ).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("mais de 7 dias de teste: nenhum aviso (regra de antes, intacta)", async () => {
    testeCom(10);
    const { fetchEntitlements } = await import("@/lib/financeiro/entitlements");
    const { container } = render(
      <TrialBanner shopId="loja-10" fuso="America/Sao_Paulo" podeEscolherPlano />,
    );
    // espera a leitura do plano responder e o componente guardar a resposta: só então a
    // ausência do aviso prova a regra (antes disso ele não aparece em caso nenhum)
    await waitFor(() => expect(vi.mocked(fetchEntitlements)).toHaveBeenCalledWith("loja-10"));
    await act(async () => {
      await vi.mocked(fetchEntitlements).mock.results.at(-1)!.value;
    });
    expect(container.querySelector('[role="status"]')).toBeNull();
    // a mesma montagem com 7 dias mostra o aviso: a espera acima é suficiente para ele aparecer
    cleanup();
    testeCom(7);
    render(<TrialBanner shopId="loja-10b" fuso="America/Sao_Paulo" podeEscolherPlano />);
    await waitFor(() => expect(vi.mocked(fetchEntitlements)).toHaveBeenCalledWith("loja-10b"));
    await act(async () => {
      await vi.mocked(fetchEntitlements).mock.results.at(-1)!.value;
    });
    expect(screen.getByRole("status")).toBeTruthy();
  });

  it("lembrete: título curto abaixo de md ('Teste grátis: 7 dias') e a frase inteira como nome para o leitor de tela e de md para cima", async () => {
    testeCom(7);
    render(<TrialBanner shopId="loja-7" fuso="America/Sao_Paulo" podeEscolherPlano />);
    const caixa = await aviso();
    const completa = screen.getByText("Seu teste termina em 7 dias");
    expect(classes(completa)).toEqual(expect.arrayContaining(["sr-only", "md:not-sr-only"]));
    const curta = screen.getByText("Teste grátis: 7 dias");
    expect(curta.getAttribute("aria-hidden")).toBe("true");
    expect(classes(curta)).toContain("md:hidden");
    // o aviso não repete a promessa duas vezes para o leitor de tela
    expect(caixa.textContent).toContain("Seu teste termina em 7 dias");
  });

  it("lembrete com 4 dias: o título curto também vale (mais de 3 dias é lembrete)", async () => {
    testeCom(4);
    render(<TrialBanner shopId="loja-4" fuso="America/Sao_Paulo" podeEscolherPlano />);
    await aviso();
    expect(screen.getByText("Teste grátis: 4 dias")).toBeTruthy();
  });

  it("nos últimos 3 dias o aviso volta inteiro, sem título curto", async () => {
    testeCom(3);
    render(<TrialBanner shopId="loja-3" fuso="America/Sao_Paulo" podeEscolherPlano />);
    const caixa = await aviso();
    expect(caixa).not.toHaveAttribute("data-lembrete");
    expect(screen.queryByText(/Teste grátis/)).toBeNull();
    expect(screen.getByText("Seu teste termina em 3 dias")).toBeTruthy();
  });
});
