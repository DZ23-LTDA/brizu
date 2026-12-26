import type { TurnstileHandle } from "@/components/turnstile-widget";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const cfg = vi.hoisted(() => ({
  valor: { chave: "0x4AAAAAAA-chave", supabase: false } as {
    chave: string | null;
    supabase: boolean;
    invalida?: boolean;
    supabaseDeclarado?: boolean;
  },
  falha: false,
}));
vi.mock("@/lib/conta/turnstile.functions", () => ({
  obterConfigTurnstile: vi.fn(async () => {
    if (cfg.falha) throw new Error("rede");
    return cfg.valor;
  }),
}));

// módulo novo a cada teste: o widget guarda a configuração da página em memória
async function widget() {
  vi.resetModules();
  return (await import("@/components/turnstile-widget")).TurnstileWidget;
}

// o navegador de teste não baixa scripts: cada <script> do Turnstile anexado é
// guardado aqui e o teste decide se ele "carrega" ou "falha"
const scripts: HTMLScriptElement[] = [];
const appendOriginal = document.head.appendChild.bind(document.head);
beforeEach(() => {
  scripts.length = 0;
  cfg.valor = { chave: "0x4AAAAAAA-chave", supabase: false };
  cfg.falha = false;
  delete window.turnstile;
  vi.spyOn(document.head, "appendChild").mockImplementation(<T extends Node>(n: T): T => {
    if (n instanceof HTMLScriptElement && n.src.includes("challenges.cloudflare.com")) {
      scripts.push(n);
      return appendOriginal(n);
    }
    return appendOriginal(n);
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  delete window.turnstile;
});

describe("widget Turnstile: falha nunca vira atalho nem beco sem saída", () => {
  it("script bloqueado: continua exigindo o token e oferece tentar de novo", async () => {
    const TurnstileWidget = await widget();
    const ativo = vi.fn();
    const token = vi.fn();
    render(<TurnstileWidget acao="agendar" onToken={token} onAtivo={ativo} />);
    await waitFor(() => expect(scripts).toHaveLength(1));
    act(() => {
      scripts[0]!.onerror?.(new Event("error"));
    });
    expect(await screen.findByRole("alert")).toHaveTextContent("não sou robô");
    expect(ativo).toHaveBeenLastCalledWith(true); // o formulário segue exigindo
    expect(ativo).not.toHaveBeenCalledWith(false);
    // a tag quebrada sai da página: a nova tentativa cria outra
    expect(scripts[0]!.isConnected).toBe(false);

    const render2 = vi.fn(() => "w1");
    fireEvent.click(screen.getByRole("button", { name: /tente de novo/i }));
    await waitFor(() => expect(scripts).toHaveLength(2));
    window.turnstile = { render: render2, reset: vi.fn(), remove: vi.fn() };
    act(() => {
      scripts[1]!.onload?.(new Event("load"));
    });
    await waitFor(() => expect(render2).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("configuração do servidor não responde: exige o token e oferece tentar de novo", async () => {
    const TurnstileWidget = await widget();
    cfg.falha = true;
    const ativo = vi.fn();
    render(<TurnstileWidget acao="login_whatsapp" onToken={vi.fn()} onAtivo={ativo} />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(ativo).toHaveBeenLastCalledWith(true);
    cfg.falha = false;
    window.turnstile = { render: vi.fn(() => "w2"), reset: vi.fn(), remove: vi.fn() };
    fireEvent.click(screen.getByRole("button", { name: /tente de novo/i }));
    await waitFor(() => expect(window.turnstile!.render).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("configuração inválida no servidor: segue exigindo e avisa", async () => {
    const TurnstileWidget = await widget();
    cfg.valor = { chave: null, supabase: false, invalida: true };
    const ativo = vi.fn();
    render(<TurnstileWidget acao="agendar" onToken={vi.fn()} onAtivo={ativo} />);
    expect(await screen.findByRole("alert")).toBeInTheDocument();
    expect(ativo).toHaveBeenLastCalledWith(true);
    expect(ativo).not.toHaveBeenCalledWith(false);
  });

  it("e-mail com captcha do Supabase declarado e configuração inválida: segue exigindo", async () => {
    const TurnstileWidget = await widget();
    cfg.valor = { chave: null, supabase: false, invalida: true, supabaseDeclarado: true };
    const ativo = vi.fn();
    render(<TurnstileWidget acao="login" escopo="supabase" onToken={vi.fn()} onAtivo={ativo} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("indisponível");
    expect(ativo).toHaveBeenLastCalledWith(true);
    expect(ativo).not.toHaveBeenCalledWith(false);
  });

  it("e-mail sem resposta da configuração: não trava o login (o Supabase decide)", async () => {
    const TurnstileWidget = await widget();
    cfg.falha = true;
    const ativo = vi.fn();
    render(<TurnstileWidget acao="login" escopo="supabase" onToken={vi.fn()} onAtivo={ativo} />);
    await waitFor(() => expect(ativo).toHaveBeenCalledWith(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("servidor ligou a proteção depois (deploy): recarregar() passa a mostrar o widget", async () => {
    const TurnstileWidget = await widget();
    cfg.valor = { chave: null, supabase: false };
    const ativo = vi.fn();
    const ref = { current: null as null | TurnstileHandle };
    window.turnstile = { render: vi.fn(() => "w9"), reset: vi.fn(), remove: vi.fn() };
    render(<TurnstileWidget ref={ref} acao="agendar" onToken={vi.fn()} onAtivo={ativo} />);
    await waitFor(() => expect(ativo).toHaveBeenCalledWith(false));
    cfg.valor = { chave: "0x4AAAAAAA-chave", supabase: false };
    act(() => ref.current?.recarregar());
    await waitFor(() => expect(window.turnstile!.render).toHaveBeenCalledTimes(1));
    expect(ativo).toHaveBeenLastCalledWith(true);
  });

  it("login por e-mail sem o captcha do Supabase declarado: desligado (não trava o login)", async () => {
    const TurnstileWidget = await widget();
    const ativo = vi.fn();
    window.turnstile = { render: vi.fn(() => "w3"), reset: vi.fn(), remove: vi.fn() };
    render(<TurnstileWidget acao="login" escopo="supabase" onToken={vi.fn()} onAtivo={ativo} />);
    await waitFor(() => expect(ativo).toHaveBeenCalledWith(false));
    expect(window.turnstile.render).not.toHaveBeenCalled();
  });

  it("login por e-mail com o captcha do Supabase declarado: liga", async () => {
    const TurnstileWidget = await widget();
    cfg.valor = { chave: "0x4AAAAAAA-chave", supabase: true };
    const ativo = vi.fn();
    window.turnstile = { render: vi.fn(() => "w4"), reset: vi.fn(), remove: vi.fn() };
    render(<TurnstileWidget acao="login" escopo="supabase" onToken={vi.fn()} onAtivo={ativo} />);
    await waitFor(() => expect(window.turnstile!.render).toHaveBeenCalledTimes(1));
    expect(ativo).toHaveBeenLastCalledWith(true);
  });

  it("os botões de tentar de novo chegam a 44 px com toque (script bloqueado e configuração inválida)", async () => {
    const TurnstileWidget = await widget();
    const alvo = "any-pointer-coarse:min-h-11";
    cfg.valor = { chave: null, supabase: false, invalida: true };
    const { unmount } = render(
      <TurnstileWidget acao="agendar" onToken={vi.fn()} onAtivo={vi.fn()} />,
    );
    expect((await screen.findByRole("button", { name: /tentar de novo/i })).className).toContain(
      alvo,
    );
    unmount();
    cfg.valor = { chave: "0x4AAAAAAA-chave", supabase: false };
    const OutroWidget = await widget(); // a configuração da página fica em memória
    render(<OutroWidget acao="agendar" onToken={vi.fn()} onAtivo={vi.fn()} />);
    await waitFor(() => expect(scripts).toHaveLength(1));
    act(() => {
      scripts[0]!.onerror?.(new Event("error"));
    });
    expect((await screen.findByRole("button", { name: /tente de novo/i })).className).toContain(
      alvo,
    );
    // e-mail sem a configuração: o aviso "carregue de novo" tem o mesmo alvo
    cleanup();
    cfg.falha = true;
    const WidgetDoEmail = await widget();
    render(<WidgetDoEmail acao="login" escopo="supabase" onToken={vi.fn()} onAtivo={vi.fn()} />);
    expect((await screen.findByRole("button", { name: /carregue de novo/i })).className).toContain(
      alvo,
    );
  });
});
