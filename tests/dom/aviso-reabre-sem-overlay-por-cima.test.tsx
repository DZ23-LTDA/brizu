import { act, cleanup, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// O aviso da Agenda ("Marcar mesmo assim?") fecha no "Marcar mesmo assim" do
// expediente e REABRE logo depois, quando o banco recusa pelo Google. No Radix,
// overlay e conteúdo têm cada um a sua Presence e o seu portal no body; o overlay
// saía em 150 ms e o conteúdo em 200 ms. Se a reabertura caísse entre os dois, o
// overlay (já desmontado) voltava como nó NOVO no fim do body, por cima do conteúdo
// reaproveitado (os dois com z-50), e nenhum botão do aviso recebia o clique
// (e2e agenda-expediente.spec.ts:308 no CI, 343 cliques interceptados).
//
// O jsdom não anima: a animação de saída é simulada pelo que a Presence lê
// (getComputedStyle(...).animationName) e o fim dela pelo evento animationend,
// disparado à mão em cada nó, na ordem e no instante que o teste escolhe.

vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({}) } }));
vi.mock("@/hooks/use-role", () => ({ useRoles: () => ({ roles: [], loading: false }) }));
vi.mock("@/hooks/use-contexts", () => ({
  useUserContexts: () => ({ active: null, loading: false }),
}));

const { ConfirmarConflitoGoogle } = await import("@/components/agenda/confirmar-conflito-google");
const { Sheet, SheetContent, SheetDescription, SheetTitle } = await import("@/components/ui/sheet");

let abrir: (valor: boolean) => void = () => {};

function Tela() {
  const [aberto, setAberto] = useState(true);
  abrir = setAberto;
  return (
    <ConfirmarConflitoGoogle
      aberto={aberto}
      acao="marcar"
      motivo="google"
      onCancelar={() => setAberto(false)}
      onConfirmar={() => {}}
    />
  );
}

/** Nome da animação que a Presence lê: entra aberto, sai fechado (só quem anima). */
function animacaoDe(el: Element): string {
  const classe = el.getAttribute("class") ?? "";
  if (!/animate-(in|out)/.test(classe)) return "none";
  return el.getAttribute("data-state") === "closed" ? "saida" : "entrada";
}

const original = window.getComputedStyle.bind(window);

beforeEach(() => {
  // a Presence guarda o objeto e relê animationName depois: o valor segue o nó
  vi.spyOn(window, "getComputedStyle").mockImplementation((el: Element, pseudo?: string | null) => {
    const real = original(el, pseudo);
    return new Proxy(real, {
      get(alvo, prop) {
        if (prop === "animationName") return animacaoDe(el);
        const valor = Reflect.get(alvo, prop) as unknown;
        return typeof valor === "function" ? (valor as () => unknown).bind(alvo) : valor;
      },
    });
  });
  if (!globalThis.CSS?.escape) {
    vi.stubGlobal("CSS", { ...(globalThis.CSS ?? {}), escape: (texto: string) => texto });
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function fimDaSaida(no: Element) {
  const evento = new Event("animationend", { bubbles: true });
  Object.defineProperty(evento, "animationName", { value: "saida" });
  act(() => {
    no.dispatchEvent(evento);
  });
}

function overlays(): Element[] {
  return Array.from(document.body.children).filter((el) =>
    (el.getAttribute("class") ?? "").includes("bg-black/80"),
  );
}

describe("aviso da Agenda que reabre no meio da animação de saída", () => {
  it("o overlay nunca fica por cima do conteúdo do aviso", () => {
    render(<Tela />);
    const primeiro = screen.getByRole("alertdialog");
    expect(overlays()).toHaveLength(1);

    // fecha: overlay e conteúdo entram na animação de saída (ainda montados)
    act(() => abrir(false));
    expect(overlays()[0]?.getAttribute("data-state")).toBe("closed");
    expect(primeiro.getAttribute("data-state")).toBe("closed");

    // aos 150 ms o overlay termina a saída e desmonta; o conteúdo ainda está saindo
    fimDaSaida(overlays()[0]!);
    expect(overlays()).toHaveLength(0);
    expect(primeiro.isConnected).toBe(true);

    // a recusa pelo Google chega aqui: o aviso reabre
    act(() => abrir(true));

    const corpo = Array.from(document.body.children);
    const conteudo = screen.getByRole("alertdialog");
    const abertos = overlays().filter((el) => el.getAttribute("data-state") === "open");
    expect(abertos).toHaveLength(1);
    // um só aviso aberto, e o overlay ANTES dele no body (mesmo z-50: quem vem
    // depois fica por cima)
    expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
    expect(corpo.indexOf(abertos[0]!)).toBeLessThan(corpo.indexOf(conteudo));
  });

  it("os overlays base saem no mesmo tempo do conteúdo (200 ms)", () => {
    render(<Tela />);
    const overlay = overlays()[0]!;
    const conteudo = screen.getByRole("alertdialog");
    expect(conteudo.getAttribute("class")).toContain("duration-200");
    expect(overlay.getAttribute("class")).toContain("duration-200");
  });

  it("a folha: o overlay entra e sai nos mesmos tempos do painel (500 e 300 ms)", () => {
    render(
      <Sheet open>
        <SheetContent>
          <SheetTitle>Menu</SheetTitle>
          <SheetDescription>Folha de teste</SheetDescription>
        </SheetContent>
      </Sheet>,
    );
    const painel = screen.getByRole("dialog");
    const tempos = (el: Element) =>
      (el.getAttribute("class") ?? "")
        .split(/\s+/)
        .filter((c) => /^data-\[state=(open|closed)\]:duration-\d+$/.test(c))
        .sort();
    expect(tempos(painel)).toEqual([
      "data-[state=closed]:duration-300",
      "data-[state=open]:duration-500",
    ]);
    expect(tempos(overlays()[0]!)).toEqual(tempos(painel));
  });
});
