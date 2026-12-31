// A mascote do canto é um botão que abre o cartão de suporte: o destino (WhatsApp) fica escrito,
// a dois toques. O cartão não prende o foco, fecha com Esc e com o toque fora, e a pessoa pode
// esconder a mascote até fechar a aba.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { AnchorHTMLAttributes } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ROTAS_DA_VITRINE } from "@/lib/loja/vitrine-isolada";

const rota = vi.hoisted(() => ({ ids: [] as string[] }));
vi.mock("@tanstack/react-router", () => ({
  useRouterState: ({ select }: { select: (s: unknown) => unknown }) =>
    select({ matches: rota.ids.map((routeId) => ({ routeId })) }),
  Link: ({ to, children, ...resto }: { to: string } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={to} {...resto}>
      {children}
    </a>
  ),
}));

const { FloatingWhatsApp } = await import("@/components/public/FloatingWhatsApp");

const CHAVE = "brizu-sofia-escondida";
let telaLarga = false;
let menosMovimento = false;

beforeEach(() => {
  rota.ids = ["__root__", "/"];
  telaLarga = false;
  menosMovimento = false;
  // só o setTimeout é de mentira: o navegador nunca fica "ocioso" sozinho nestes testes
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("matchMedia", (consulta: string) => ({
    matches:
      (telaLarga && consulta === "(min-width: 640px)") ||
      (menosMovimento && consulta === "(prefers-reduced-motion: reduce)"),
  }));
  vi.stubGlobal("requestIdleCallback", () => 1);
  vi.stubGlobal("cancelIdleCallback", () => {});
  vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue("probably");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

/** Monta e espera os 3 s em que a mascote entra na tela. */
function montar() {
  const tela = render(<FloatingWhatsApp />);
  act(() => vi.advanceTimersByTime(3000));
  return tela;
}
const passar = (ms: number) => act(() => vi.advanceTimersByTime(ms));
const mascote = () => screen.getByRole("button", { name: "Sofia, suporte do Brizu" });
const semMascote = () => screen.queryByRole("button", { name: "Sofia, suporte do Brizu" });
const cartao = () => screen.queryByRole("group", { name: "Sofia · Suporte do Brizu" });
const whatsapp = () => screen.getByRole("link", { name: /^Falar no WhatsApp/ });
const abrir = () => {
  mascote().focus();
  fireEvent.click(mascote());
};

describe("mascote como botão do cartão", () => {
  it("entra fechada: botão nativo, com nome, estado e o cartão que controla", () => {
    montar();
    expect(mascote().tagName).toBe("BUTTON");
    expect(mascote()).toHaveAttribute("type", "button");
    expect(mascote()).toHaveAttribute("aria-expanded", "false");
    // fechado, o cartão não está na página: a mascote não aponta para um id que não existe
    expect(mascote()).not.toHaveAttribute("aria-controls");
    expect(cartao()).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("o clique abre o cartão com a fala e os três caminhos; o foco fica na mascote", () => {
    montar();
    abrir();

    expect(mascote()).toHaveAttribute("aria-expanded", "true");
    expect(mascote()).toHaveAttribute("aria-controls", "cartao-da-sofia");
    expect(cartao()).toHaveAttribute("id", "cartao-da-sofia");
    const dentro = within(cartao()!);
    expect(
      dentro.getByText("Oi! Sou a Sofia. Ficou com alguma dúvida? Fale com a gente no WhatsApp."),
    ).toBeTruthy();
    expect(dentro.getByRole("link", { name: "Central de ajuda" })).toHaveAttribute(
      "href",
      "/ajuda",
    );
    expect(dentro.getByRole("button", { name: "Esconder a Sofia" })).toBeTruthy();
    expect(dentro.getByRole("button", { name: "Fechar aviso de suporte" })).toBeTruthy();
    expect(document.activeElement).toBe(mascote());
  });

  it("o WhatsApp é o mesmo destino de sempre, em nova aba, e o nome avisa", () => {
    montar();
    abrir();

    const link = whatsapp();
    expect(link).toHaveAccessibleName("Falar no WhatsApp (abre em nova aba)");
    const url = new URL(link.getAttribute("href")!);
    expect(url.origin + url.pathname).toBe("https://wa.me/5561981003000");
    expect(url.searchParams.get("text")).toBe(
      "Olá! Vim pelo site Brizu e gostaria de atendimento. [origem:BRIZU]",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("nenhum texto promete atendimento na hora nem por IA", () => {
    montar();
    abrir();
    const texto = document.body.textContent ?? "";
    expect(texto).not.toMatch(/online|inteligência artificial|24 ?h|na hora|imediat/i);
    // "IA" como palavra, com maiúsculas (sem pegar o fim de "Sofia")
    expect(texto).not.toMatch(/\bIA\b/);
  });

  it("Tab segue da mascote para o cartão e sai dele: nada prende o foco", () => {
    montar();
    abrir();

    const controles = [...cartao()!.querySelectorAll<HTMLElement>("a[href], button")];
    expect(controles).toHaveLength(4);
    for (const controle of controles) {
      // no código, todo controle do cartão vem depois da mascote
      expect(
        mascote().compareDocumentPosition(controle) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      // e o Tab não é interceptado em nenhum deles
      expect(fireEvent.keyDown(controle, { key: "Tab" })).toBe(true);
      expect(fireEvent.keyDown(controle, { key: "Tab", shiftKey: true })).toBe(true);
    }
  });
});

describe("fechar o cartão", () => {
  it("Esc fecha e devolve o foco à mascote quando ele estava no cartão", () => {
    montar();
    abrir();
    whatsapp().focus();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(cartao()).toBeNull();
    expect(mascote()).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(mascote());
  });

  it("Esc com o foco fora do cartão fecha sem roubar o foco", () => {
    telaLarga = true;
    const fora = document.createElement("input");
    document.body.append(fora);
    montar();
    passar(2000);
    expect(cartao()).not.toBeNull();
    fora.focus();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(cartao()).toBeNull();
    expect(document.activeElement).toBe(fora);
    fora.remove();
  });

  it("Esc que um diálogo já tratou não fecha o cartão junto", () => {
    montar();
    abrir();
    const tecla = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    tecla.preventDefault();
    act(() => {
      window.dispatchEvent(tecla);
    });
    expect(cartao()).not.toBeNull();
  });

  it("o toque fora fecha; o toque no cartão ou na mascote, não", () => {
    montar();
    abrir();

    fireEvent.pointerDown(cartao()!);
    fireEvent.pointerDown(mascote());
    expect(cartao()).not.toBeNull();

    fireEvent.pointerDown(document.body);
    expect(cartao()).toBeNull();
  });

  it("o X devolve o foco à mascote e o cartão sai depois da transição", () => {
    montar();
    abrir();
    const fechar = screen.getByRole("button", { name: "Fechar aviso de suporte" });
    fechar.focus();

    fireEvent.click(fechar);
    expect(document.activeElement).toBe(mascote());
    expect(mascote()).toHaveAttribute("aria-expanded", "false");
    expect(cartao()).not.toBeNull();
    passar(200);
    expect(cartao()).toBeNull();
  });

  it("clicar de novo na mascote fecha, e ela abre outra vez depois", () => {
    montar();
    abrir();
    fireEvent.click(mascote());
    passar(200);
    expect(cartao()).toBeNull();

    fireEvent.click(mascote());
    expect(cartao()).not.toBeNull();
    expect(cartao()).toHaveAttribute("data-saindo", "false");
    expect(mascote()).toHaveAttribute("aria-expanded", "true");
  });

  it("quem se arrepende no meio da saída e clica de novo fica com o cartão aberto", () => {
    montar();
    abrir();
    fireEvent.click(mascote());
    expect(cartao()).toHaveAttribute("data-saindo", "true");

    passar(100);
    fireEvent.click(mascote());
    expect(cartao()).toHaveAttribute("data-saindo", "false");
    expect(mascote()).toHaveAttribute("aria-expanded", "true");
    passar(1000);
    expect(cartao()).not.toBeNull();
  });

  it("com menos movimento, o X fecha na hora", () => {
    menosMovimento = true;
    montar();
    abrir();
    fireEvent.click(screen.getByRole("button", { name: "Fechar aviso de suporte" }));
    expect(cartao()).toBeNull();
  });

  it("ir para a Central de ajuda fecha o cartão", () => {
    montar();
    abrir();
    fireEvent.click(screen.getByRole("link", { name: "Central de ajuda" }));
    expect(cartao()).toBeNull();
  });
});

describe("convite automático", () => {
  it("no celular o cartão nunca se abre sozinho (não cobre a tela de 390 px)", () => {
    montar();
    passar(60_000);
    expect(cartao()).toBeNull();
  });

  it("de sm para cima abre 2 s depois da mascote, sem mexer no foco", () => {
    telaLarga = true;
    montar();
    passar(1999);
    expect(cartao()).toBeNull();
    passar(1);
    expect(cartao()).not.toBeNull();
    expect(mascote()).toHaveAttribute("aria-expanded", "true");
    expect(document.activeElement).toBe(document.body);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("não passa por cima de quem já abriu e fechou", () => {
    telaLarga = true;
    montar();
    abrir();
    fireEvent.keyDown(window, { key: "Escape" });
    passar(60_000);
    expect(cartao()).toBeNull();
  });

  it("abre uma vez por sessão: na página seguinte (ou ao recarregar) não se repete", () => {
    telaLarga = true;
    const primeira = montar();
    passar(2000);
    expect(cartao()).not.toBeNull();
    expect(window.sessionStorage.getItem("brizu-sofia-convite")).toBe("1");
    primeira.unmount();

    montar();
    passar(60_000);
    expect(cartao()).toBeNull();
    // a mascote continua lá, e a pessoa abre quando quiser
    abrir();
    expect(cartao()).not.toBeNull();
  });

  it("quem abriu por conta própria também não recebe o convite na página seguinte", () => {
    telaLarga = true;
    const primeira = montar();
    abrir();
    primeira.unmount();

    montar();
    passar(60_000);
    expect(cartao()).toBeNull();
  });

  it("em sessão nova (aba nova) o convite volta", () => {
    telaLarga = true;
    const primeira = montar();
    passar(2000);
    primeira.unmount();
    window.sessionStorage.clear();

    montar();
    passar(2000);
    expect(cartao()).not.toBeNull();
  });

  it("no celular nada é guardado sem a pessoa abrir: o convite nem existe", () => {
    montar();
    passar(60_000);
    expect(window.sessionStorage.length).toBe(0);
  });

  it("com o armazenamento bloqueado, o convite segue como antes: abre a cada carregamento", () => {
    const bloqueado = () => {
      throw new DOMException("bloqueado", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(bloqueado);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(bloqueado);
    telaLarga = true;
    const primeira = montar();
    passar(2000);
    expect(cartao()).not.toBeNull();
    primeira.unmount();

    montar();
    passar(2000);
    expect(cartao()).not.toBeNull();
  });

  it("a largura do cartão cabe na tela, descontadas as margens e a área segura", () => {
    montar();
    abrir();
    expect(cartao()).toHaveClass(
      "w-72",
      "max-w-[calc(100vw-3rem-env(safe-area-inset-left)-env(safe-area-inset-right))]",
    );
  });
});

describe("esconder a Sofia", () => {
  const esconder = () => {
    abrir();
    const botao = screen.getByRole("button", { name: "Esconder a Sofia" });
    botao.focus();
    fireEvent.click(botao);
  };
  const mostrar = () => screen.getByRole("button", { name: "Mostrar a Sofia" });

  it("some a mascote e o cartão; sobra o botão de mostrar, com o foco", () => {
    montar();
    esconder();
    expect(semMascote()).toBeNull();
    expect(cartao()).toBeNull();
    expect(document.activeElement).toBe(mostrar());
    expect(mostrar()).toHaveClass("h-11", "w-11");
  });

  it("fica guardado só na sessão do navegador, sem cookie", () => {
    const cookiesAntes = document.cookie;
    montar();
    esconder();
    expect(window.sessionStorage.getItem(CHAVE)).toBe("1");
    expect(window.localStorage.length).toBe(0);
    expect(document.cookie).toBe(cookiesAntes);
  });

  it("mostrar traz a mascote de volta, com o foco, e esquece a escolha", () => {
    montar();
    esconder();
    fireEvent.click(mostrar());
    expect(document.activeElement).toBe(mascote());
    expect(mascote()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Mostrar a Sofia" })).toBeNull();
    expect(window.sessionStorage.getItem(CHAVE)).toBeNull();
  });

  it("escondida numa página, continua escondida na seguinte, sem convite e sem roubar o foco", () => {
    window.sessionStorage.setItem(CHAVE, "1");
    telaLarga = true;
    montar();
    passar(60_000);
    expect(semMascote()).toBeNull();
    expect(cartao()).toBeNull();
    expect(mostrar()).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it("com o armazenamento bloqueado, esconder e mostrar valem nesta tela e nada quebra", () => {
    const bloqueado = () => {
      throw new DOMException("bloqueado", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(bloqueado);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(bloqueado);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(bloqueado);

    montar();
    esconder();
    expect(semMascote()).toBeNull();
    fireEvent.click(mostrar());
    expect(mascote()).toBeTruthy();
  });
});

describe("poses no cartão", () => {
  const clipe = () => document.querySelector("video")?.getAttribute("src");

  it("ao abrir, a mascote fala; ao chegar ao link do WhatsApp, aponta", () => {
    montar();
    fireEvent.click(mascote());
    expect(clipe()).toBe("/sofia/falando.webm");

    fireEvent.focus(whatsapp());
    expect(clipe()).toBe("/sofia/apontando.webm");

    fireEvent.ended(document.querySelector("video")!);
    expect(document.querySelector("video")).toBeNull();
    fireEvent.pointerEnter(whatsapp());
    expect(clipe()).toBe("/sofia/apontando.webm");
  });

  it("com menos movimento pedido, tudo funciona com a imagem parada", () => {
    menosMovimento = true;
    montar();
    abrir();
    fireEvent.focus(whatsapp());
    expect(document.querySelector("video")).toBeNull();
    expect(mascote().querySelector("img")).toHaveAttribute("src", "/sofia/parada.webp");
    expect(cartao()).not.toBeNull();
  });
});

/*
 * CLS: a mascote já está pintada quando o cartão aparece (sozinho aos 5 s no computador, ou no
 * toque). Se o cartão entrar no fluxo da caixa fixa, a caixa cresce e o navegador conta a mascote
 * como deslocada (0,0172 na home e no /planos a 1280 px, medido em tests/e2e/cls-paginas.spec.ts).
 * O jsdom não calcula layout; o que se trava aqui é o que decide o layout: a caixa fixa e a
 * mascote não mudam de classe nem de lugar na árvore, e o cartão fica fora do fluxo.
 */
describe("a mascote não sai do lugar quando o cartão aparece", () => {
  const FLUXO = /^(?:flex|inline-flex|grid|flex-col|flex-col-reverse|gap-\S+|items-\S+)$/;
  const retrato = () => {
    const caixa = mascote().parentElement!;
    return {
      caixa,
      classesDaCaixa: caixa.className,
      classesDaMascote: mascote().className,
      // a mascote é sempre o primeiro filho da caixa: nada entra antes dela
      primeiroFilho: caixa.firstElementChild,
    };
  };
  const confere = (antes: ReturnType<typeof retrato>) => {
    const depois = retrato();
    expect(depois.caixa).toBe(antes.caixa);
    expect(depois.classesDaCaixa).toBe(antes.classesDaCaixa);
    expect(depois.classesDaMascote).toBe(antes.classesDaMascote);
    expect(depois.primeiroFilho).toBe(mascote());
    expect(antes.primeiroFilho).toBe(mascote());
    // o cartão mora na mesma caixa, mas em absoluto, acima da mascote: não empurra nada
    expect(cartao()!.parentElement).toBe(depois.caixa);
    expect(cartao()).toHaveClass("absolute", "bottom-full", "right-0");
    expect(cartao()).not.toHaveClass("relative");
    expect(cartao()).not.toHaveClass("static");
  };

  it("a caixa fixa não é coluna nem grade: tem só a mascote no fluxo", () => {
    montar();
    const { caixa } = retrato();
    expect(caixa).toHaveClass("fixed");
    expect(caixa.className.split(/\s+/).filter((c) => FLUXO.test(c))).toEqual([]);
    // sem flex na caixa, o que está no fluxo é bloco: em linha sobraria a folga da linha de texto
    expect(mascote()).toHaveClass("block");
    abrir();
    fireEvent.click(screen.getByRole("button", { name: "Esconder a Sofia" }));
    expect(screen.getByRole("button", { name: "Mostrar a Sofia" })).toHaveClass("block");
  });

  it("convite automático no computador: mesma caixa e mesma mascote antes e depois", () => {
    telaLarga = true;
    montar();
    const antes = retrato();
    expect(cartao()).toBeNull();
    passar(2000);
    expect(cartao()).not.toBeNull();
    confere(antes);
  });

  it("toque na mascote no celular: mesma caixa e mesma mascote antes e depois", () => {
    montar();
    const antes = retrato();
    abrir();
    expect(cartao()).not.toBeNull();
    confere(antes);
  });

  it("na conta do cliente (botão menor, acima da barra de abas) vale o mesmo", () => {
    rota.ids = ["__root__", "/_authenticated/app/"];
    montar();
    const antes = retrato();
    abrir();
    confere(antes);
  });

  it("o cartão entra e sai só com opacidade e transformação", () => {
    montar();
    abrir();
    const classes = cartao()!.className.split(/\s+/);
    expect(classes).toEqual(expect.arrayContaining(["animate-in", "fade-in", "transition"]));
    // nenhuma transição ou animação de tamanho, margem ou posição
    const queMexeNoLayout = /(?:height|width|margin|padding|inset|top|bottom|left|right)/;
    expect(classes.filter((c) => c.startsWith("transition-[") && queMexeNoLayout.test(c))).toEqual(
      [],
    );
    expect(classes.filter((c) => /slide-in-from-(?:top|bottom)/.test(c))).toEqual([]);
  });
});

describe("onde a mascote não aparece", () => {
  it.each([
    ...ROTAS_DA_VITRINE,
    "/_authenticated/admin/hoje",
    "/_authenticated/professional/perfil",
    "/_authenticated/platform/health",
  ])("em %s: nem mascote, nem cartão, nem botão de mostrar", (id) => {
    window.sessionStorage.setItem(CHAVE, "1");
    telaLarga = true;
    rota.ids = ["__root__", id];
    montar();
    passar(60_000);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("complementary")).toBeNull();
  });
});

describe("o cartão não cobre quem navega pelo teclado (WCAG 2.4.11)", () => {
  const linkDaPagina = () => {
    const a = document.createElement("a");
    a.href = "/termos";
    document.body.append(a);
    return a;
  };

  it("o foco que sai para a página fecha o cartão e fica onde a pessoa o levou", () => {
    montar();
    abrir();
    const link = linkDaPagina();
    act(() => link.focus());
    expect(cartao()).toBeNull();
    expect(document.activeElement).toBe(link);
    link.remove();
  });

  it("o foco dentro da Sofia não fecha o cartão", () => {
    montar();
    abrir();
    act(() => whatsapp().focus());
    expect(cartao()).not.toBeNull();
  });

  it("o convite automático não abre sobre quem já está com o foco na página", () => {
    telaLarga = true;
    const link = linkDaPagina();
    montar();
    link.focus();
    passar(2000);
    expect(cartao()).toBeNull();
    link.remove();
  });

  it("o título focado pela própria tela não segura o convite", () => {
    telaLarga = true;
    const titulo = document.createElement("h1");
    titulo.tabIndex = -1;
    document.body.append(titulo);
    montar();
    titulo.focus();
    passar(2000);
    expect(cartao()).not.toBeNull();
    titulo.remove();
  });
});
