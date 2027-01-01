import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Fatia 3 do G0 do CPU da hidratação do /agendar: o <Toaster> monta depois da
 * hidratação e o sonner só é baixado no primeiro aviso. Nenhum aviso disparado antes
 * pode se perder nem aparecer duas vezes, e o aviso abaixo do cabeçalho continua.
 */

const DESLOCAMENTO =
  "calc(min(var(--fim-do-cabecalho, var(--altura-cabecalho, 16px)), 50vh) + 16px)";

// módulos novos a cada teste: a fila de @/lib/aviso e o estado do sonner são globais
async function carregar() {
  const [{ AvisosSobDemanda }, aviso, sonner] = await Promise.all([
    import("@/components/avisos-sob-demanda"),
    import("@/lib/aviso"),
    import("sonner"),
  ]);
  return { AvisosSobDemanda, aviso, sonner };
}

const textos = () =>
  [...document.querySelectorAll("[data-sonner-toast] [data-title]")].map((t) => t.textContent);

/**
 * O sonner vem do node_modules e o Node o mantém entre os testes (o resetModules não
 * o renova): os avisos de um teste ficariam vivos no seguinte. Dispensar todos antes
 * e depois deixa cada teste com o estado limpo.
 */
async function dispensarTodos() {
  const { toast } = await import("sonner");
  // um teste pode ter deixado um sonner falso no registro: aí não há o que dispensar
  if (typeof toast?.getToasts !== "function") return;
  // um por um: o dismiss() sem id do sonner 2 não marca os avisos como dispensados
  for (const aviso of toast.getToasts()) toast.dismiss(aviso.id);
}

beforeEach(async () => {
  await dispensarTodos();
  vi.resetModules();
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.doUnmock("sonner");
  vi.doUnmock("@/components/ui/sonner");
  // registro novo, sem os módulos simulados deste teste
  vi.resetModules();
  await dispensarTodos();
});

/** A região do <Toaster> do sonner: existe desde a montagem, mesmo sem aviso. */
const regiaoDoToaster = () => document.querySelector('section[aria-live="polite"]');

/**
 * Espera os dois eventos reais de que um aviso guardado antes da montagem depende: a
 * fila de @/lib/aviso drenada no sonner (a promessa do carregarSonner, a mesma do
 * download) e o <Toaster> montado. O import dele é dinâmico (e, no vitest, o
 * primeiro import ainda transforma o módulo): com a máquina carregada a cadeia
 * passou dos 5 s do prazo padrão do waitFor (asyncUtilTimeout do setup do dom).
 */
async function esperarFilaEToaster(aviso: { carregarSonner: () => Promise<unknown> }) {
  await aviso.carregarSonner();
  await waitFor(() => expect(regiaoDoToaster()).not.toBeNull(), { timeout: 15_000 });
}

const CRITICO = "🚨 CRÍTICO — Cliente há 20 min sem atendimento";

describe("avisos com o sonner sob demanda", () => {
  it("aviso de erro crítico disparado antes de o Toaster montar aparece, uma vez só", async () => {
    // o momento ocioso nunca chega aqui: só o próprio aviso pode montar o Toaster
    vi.stubGlobal("requestIdleCallback", () => 0);
    vi.stubGlobal("cancelIdleCallback", () => undefined);
    const { AvisosSobDemanda, aviso } = await carregar();
    aviso.toast.error(CRITICO, { duration: Infinity });
    render(<AvisosSobDemanda />);
    await esperarFilaEToaster(aviso);
    await waitFor(() => expect(textos()).toEqual([CRITICO]));
    // nada chega depois em dobro
    await new Promise((r) => setTimeout(r, 100));
    expect(textos()).toEqual([CRITICO]);
  });

  it("o aviso crítico aparece mesmo com o Toaster demorando a chegar", async () => {
    // reproduz a máquina carregada: o import do Toaster leva 6 s, mais que os 5 s do
    // prazo padrão do waitFor; a espera é pelos eventos, com teto de 15 s
    vi.doMock("@/components/ui/sonner", async (original) => {
      await new Promise((r) => setTimeout(r, 6000));
      return original();
    });
    vi.stubGlobal("requestIdleCallback", () => 0);
    vi.stubGlobal("cancelIdleCallback", () => undefined);
    const { AvisosSobDemanda, aviso } = await carregar();
    aviso.toast.error(CRITICO, { duration: Infinity });
    render(<AvisosSobDemanda />);
    expect(regiaoDoToaster()).toBeNull();
    await esperarFilaEToaster(aviso);
    await waitFor(() => expect(textos()).toEqual([CRITICO]));
  }, 30_000);

  it("vários avisos antes da montagem: todos aparecem, na ordem, sem repetir", async () => {
    const { AvisosSobDemanda, aviso } = await carregar();
    aviso.toast("primeiro", { duration: Infinity });
    aviso.toast.success("segundo", { duration: Infinity });
    aviso.toast.warning("terceiro", { duration: Infinity });
    render(<AvisosSobDemanda />);
    // o sonner empilha o mais novo em cima
    await waitFor(() => expect(textos()).toEqual(["terceiro", "segundo", "primeiro"]));
  });

  it("o id volta na hora, mesmo sem ser passado, e dismiss(id) tira só aquele aviso", async () => {
    const { AvisosSobDemanda, aviso } = await carregar();
    const id = aviso.toast.error("sai pelo id", { duration: Infinity });
    aviso.toast.info("fica", { duration: Infinity });
    expect(id).toBeTruthy();
    aviso.toast.dismiss(id);
    render(<AvisosSobDemanda />);
    await waitFor(() => expect(textos()).toContain("fica"));
    await new Promise((r) => setTimeout(r, 300));
    expect(textos()).toEqual(["fica"]);
  });

  it("dismiss geral antes de o Toaster montar não deixa aviso voltar", async () => {
    const { AvisosSobDemanda, aviso } = await carregar();
    aviso.toast.info("some", { duration: Infinity });
    aviso.toast.dismiss();
    aviso.toast.info("fica", { duration: Infinity });
    render(<AvisosSobDemanda />);
    await waitFor(() => expect(textos()).toContain("fica"));
    await new Promise((r) => setTimeout(r, 300));
    expect(textos()).toEqual(["fica"]);
  });

  it("dismiss antes de o sonner chegar tira o aviso da fila", async () => {
    const { AvisosSobDemanda, aviso } = await carregar();
    aviso.toast.info("fica", { duration: Infinity });
    aviso.toast.info("sai", { id: "sai", duration: Infinity });
    aviso.toast.dismiss("sai");
    render(<AvisosSobDemanda />);
    await waitFor(() => expect(textos()).toContain("fica"));
    // espera a tela assentar: um aviso que escapasse do dismiss chegaria depois
    await new Promise((r) => setTimeout(r, 300));
    expect(textos()).toEqual(["fica"]);
  });

  it("aviso pelo sonner direto, antes da montagem, também aparece uma vez", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { AvisosSobDemanda, sonner } = await carregar();
    sonner.toast.error("direto do sonner", { duration: Infinity });
    render(<AvisosSobDemanda />);
    // sem aviso pela fila, o Toaster monta no momento ocioso (ou no prazo)
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    await waitFor(() => expect(textos()).toEqual(["direto do sonner"]));
  });

  it("dismiss antes de o sonner chegar alcança aviso criado direto pelo sonner", async () => {
    const { AvisosSobDemanda, aviso, sonner } = await carregar();
    sonner.toast.error("direto, sai pelo id", { id: "direto", duration: Infinity });
    aviso.toast.dismiss("direto");
    aviso.toast.info("fica", { duration: Infinity });
    render(<AvisosSobDemanda />);
    await waitFor(() => expect(textos()).toContain("fica"));
    await new Promise((r) => setTimeout(r, 300));
    expect(textos()).toEqual(["fica"]);
  });

  it("dismiss geral antes de o sonner chegar alcança aviso direto, mas não o posterior", async () => {
    const { AvisosSobDemanda, aviso, sonner } = await carregar();
    sonner.toast.error("direto, sai", { duration: Infinity });
    aviso.toast.info("da fila, sai", { duration: Infinity });
    aviso.toast.dismiss();
    aviso.toast.info("posterior, fica", { duration: Infinity });
    render(<AvisosSobDemanda />);
    await waitFor(() => expect(textos()).toContain("posterior, fica"));
    await new Promise((r) => setTimeout(r, 300));
    expect(textos()).toEqual(["posterior, fica"]);
  });

  it("aviso novo com o id de um dismiss guardado aparece, mesmo após falha do download", async () => {
    let tentativas = 0;
    vi.doMock("sonner", async (original) => {
      tentativas += 1;
      if (tentativas === 1) throw new TypeError("Failed to fetch dynamically imported module");
      return original();
    });
    const aviso = await import("@/lib/aviso");
    aviso.toast.error("antigo", { id: "x", duration: Infinity });
    aviso.toast.dismiss("x");
    await waitFor(() => expect(tentativas).toBe(1));
    aviso.toast.error("novo", { id: "x", duration: Infinity });
    const { toast } = await aviso.carregarSonner();
    const vivos = toast.getToasts().map((t) => ("title" in t ? t.title : null));
    expect(vivos).toContain("novo");
    expect(vivos).not.toContain("antigo");
  });

  it("dismiss geral cujo download falha não fica pendente para o aviso posterior", async () => {
    let tentativas = 0;
    vi.doMock("sonner", async (original) => {
      tentativas += 1;
      if (tentativas === 1) throw new TypeError("Failed to fetch dynamically imported module");
      return original();
    });
    const aviso = await import("@/lib/aviso");
    aviso.toast.dismiss();
    await waitFor(() => expect(tentativas).toBe(1));
    await new Promise((r) => setTimeout(r, 0));
    const { toast: direto } = await vi.importActual<typeof import("sonner")>("sonner");
    direto.error("posterior", { id: "posterior", duration: Infinity });
    const { toast } = await aviso.carregarSonner();
    expect(toast.getToasts().map((t) => t.id)).toContain("posterior");
  });

  it("com o sonner já carregado: dismiss(id) tira só aquele, e o geral tira todos", async () => {
    const { AvisosSobDemanda, aviso } = await carregar();
    render(<AvisosSobDemanda />);
    const primeiro = aviso.toast.info("primeiro", { duration: Infinity });
    aviso.toast.info("segundo", { duration: Infinity });
    aviso.toast.info("terceiro", { duration: Infinity });
    await waitFor(() => expect(textos()).toHaveLength(3));
    aviso.toast.dismiss(primeiro);
    await waitFor(() => expect(textos()).toEqual(["terceiro", "segundo"]));
    aviso.toast.dismiss();
    await waitFor(() => expect(textos()).toEqual([]));
    const { toast } = await aviso.carregarSonner();
    expect(toast.getToasts(), "nenhum fica vivo para voltar numa reapresentação").toEqual([]);
    aviso.toast("depois", { duration: Infinity });
    await waitFor(() => expect(textos()).toEqual(["depois"]));
  });

  it("aviso depois da montagem continua chegando na hora, uma vez", async () => {
    const { AvisosSobDemanda, aviso } = await carregar();
    render(<AvisosSobDemanda />);
    aviso.toast("acorda o Toaster", { duration: Infinity });
    await waitFor(() => expect(textos()).toEqual(["acorda o Toaster"]));
    aviso.toast.error("depois", { duration: Infinity });
    await waitFor(() => expect(textos()).toEqual(["depois", "acorda o Toaster"]));
  });

  it("o aviso continua abaixo do cabeçalho do painel (--fim-do-cabecalho)", async () => {
    const { AvisosSobDemanda, aviso } = await carregar();
    render(<AvisosSobDemanda richColors position="top-right" containerAriaLabel="Avisos" />);
    aviso.toast.error("abaixo do cabeçalho", { duration: Infinity });
    await waitFor(() => {
      const secao = document.querySelector<HTMLElement>("[data-sonner-toaster]");
      expect(secao).not.toBeNull();
      expect(secao!.style.getPropertyValue("--offset-top")).toBe(DESLOCAMENTO);
      expect(secao!.style.getPropertyValue("--mobile-offset-top")).toBe(DESLOCAMENTO);
    });
  });

  it("download do sonner que falha uma vez: tenta de novo sozinho e o aviso aparece", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let tentativas = 0;
    vi.doMock("sonner", async (original) => {
      tentativas += 1;
      if (tentativas === 1) throw new TypeError("Failed to fetch dynamically imported module");
      return original();
    });
    const aviso = await import("@/lib/aviso");
    aviso.toast.error("chegou depois da falha", { duration: Infinity });
    // a primeira tentativa falha; a próxima vem sozinha, sem outro aviso
    await vi.advanceTimersByTimeAsync(1500);
    vi.useRealTimers();
    // termina com o download feito: o agendador desta carga do módulo para (espera e
    // listener de online) e não interfere no teste seguinte
    await aviso.carregarSonner();
    const { toast } = await import("sonner");
    await waitFor(() =>
      expect(toast.getToasts().map((t) => ("title" in t ? t.title : null))).toContain(
        "chegou depois da falha",
      ),
    );
    expect(tentativas).toBeGreaterThanOrEqual(2);
  });

  it("download que falha muitas vezes sem a rede cair: segue tentando até dar certo", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let tentativas = 0;
    vi.doMock("sonner", async (original) => {
      tentativas += 1;
      if (tentativas <= 6) throw new TypeError("Failed to fetch dynamically imported module");
      return original();
    });
    const aviso = await import("@/lib/aviso");
    aviso.toast.error("depois de seis falhas", { duration: Infinity });
    // 1 + 3 + 10 + 30 + 30 + 30 s: passa da lista de esperas, sem evento online
    await vi.advanceTimersByTimeAsync(110_000);
    vi.useRealTimers();
    // termina com o download feito: o agendador desta carga do módulo para (espera e
    // listener de online) e não interfere no teste seguinte
    await aviso.carregarSonner();
    const { toast } = await import("sonner");
    await waitFor(() =>
      expect(toast.getToasts().map((t) => ("title" in t ? t.title : null))).toContain(
        "depois de seis falhas",
      ),
    );
    // seis falhas e o sucesso (o import do próprio teste pode contar mais um)
    expect(tentativas).toBeGreaterThanOrEqual(7);
  });

  it("com nova tentativa agendada, um aviso novo espera nela (sem outro download)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let tentativas = 0;
    vi.doMock("sonner", async (original) => {
      tentativas += 1;
      if (tentativas === 1) throw new TypeError("Failed to fetch dynamically imported module");
      return original();
    });
    const aviso = await import("@/lib/aviso");
    aviso.toast.error("primeiro", { duration: Infinity });
    await vi.advanceTimersByTimeAsync(100);
    aviso.toast.error("segundo", { duration: Infinity });
    await vi.advanceTimersByTimeAsync(100);
    expect(tentativas, "o segundo aviso não baixa de novo fora da espera").toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    // termina com o download feito: o agendador desta carga do módulo para (espera e
    // listener de online) e não interfere no teste seguinte
    await aviso.carregarSonner();
    expect(tentativas).toBeGreaterThanOrEqual(2);
  });

  it("a volta da conexão tenta na hora, sem tentativa em dobro", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let tentativas = 0;
    vi.doMock("sonner", async (original) => {
      tentativas += 1;
      if (tentativas <= 2) throw new TypeError("Failed to fetch dynamically imported module");
      return original();
    });
    const aviso = await import("@/lib/aviso");
    aviso.toast.error("voltou a rede", { duration: Infinity });
    await vi.advanceTimersByTimeAsync(100);
    expect(tentativas).toBe(1);
    // a rede volta: tenta na hora (e falha); a espera de 1 s que estava marcada some
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(10);
    expect(tentativas).toBe(2);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(tentativas, "a espera antiga não tenta por cima da nova").toBe(2);
    // a próxima vem só na espera nova (3 s depois da falha) e dá certo
    await vi.advanceTimersByTimeAsync(2_000);
    vi.useRealTimers();
    // termina com o download feito: o agendador desta carga do módulo para (espera e
    // listener de online) e não interfere no teste seguinte
    await aviso.carregarSonner();
    expect(tentativas).toBeGreaterThanOrEqual(3);
  });

  it("um aviso que lança no sonner não leva os outros junto nem lança para quem chamou", async () => {
    // sonner falso, só para o invólucro: registra os avisos e lança para "quebra"
    const mostrados: string[] = [];
    const error = (mensagem: unknown) => {
      if (mensagem === "quebra") throw new Error("falha dentro do sonner");
      mostrados.push(String(mensagem));
    };
    vi.doMock("sonner", () => ({ toast: Object.assign(() => undefined, { error }) }));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const aviso = await import("@/lib/aviso");
    // na fila (antes de o sonner chegar): a ação que lança não leva a seguinte
    aviso.toast.error("quebra");
    aviso.toast.error("depois da quebra");
    await aviso.carregarSonner();
    expect(mostrados).toEqual(["depois da quebra"]);
    // já com o sonner carregado, o caminho direto também não lança
    expect(() => aviso.toast.error("quebra")).not.toThrow();
    aviso.toast.error("e mais um");
    expect(mostrados).toEqual(["depois da quebra", "e mais um"]);
  });

  it("dois online durante tentativas pendentes: nunca duas tentativas ao mesmo tempo", async () => {
    // a máquina de novas tentativas, direto: cada tentativa fica presa numa trava
    const { tentarDeNovo } = await import("@/lib/aviso");
    const travas: Array<(deuCerto: boolean) => void> = [];
    let simultaneas = 0;
    let maximo = 0;
    const tentar = async () => {
      simultaneas += 1;
      maximo = Math.max(maximo, simultaneas);
      const deuCerto = await new Promise<boolean>((soltar) => travas.push(soltar));
      simultaneas -= 1;
      if (!deuCerto) throw new Error("falhou");
    };
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const parar = tentarDeNovo(tentar);
    await vi.advanceTimersByTimeAsync(1_000); // 1ª tentativa, na primeira espera
    expect(travas).toHaveLength(1);
    window.dispatchEvent(new Event("online")); // chega durante a 1ª
    travas[0](false); // a 1ª falha: a 2ª sai na hora, por causa do online
    await vi.advanceTimersByTimeAsync(0);
    expect(travas).toHaveLength(2);
    window.dispatchEvent(new Event("online")); // chega durante a 2ª: não abre uma 3ª
    await vi.advanceTimersByTimeAsync(0);
    expect(travas).toHaveLength(2);
    expect(maximo).toBe(1);
    travas[1](true); // a 2ª dá certo: para tudo
    await vi.advanceTimersByTimeAsync(60_000);
    window.dispatchEvent(new Event("online"));
    await vi.advanceTimersByTimeAsync(0);
    expect(travas, "depois do sucesso, nem espera nem online tentam de novo").toHaveLength(2);
    expect(maximo).toBe(1);
    parar();
  });

  it("download do Toaster que falha uma vez: tenta de novo sozinho e monta", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("requestIdleCallback", (f: () => void) => (f(), 0));
    vi.stubGlobal("cancelIdleCallback", () => undefined);
    let tentativas = 0;
    vi.doMock("@/components/ui/sonner", async (original) => {
      tentativas += 1;
      if (tentativas === 1) throw new TypeError("Failed to fetch dynamically imported module");
      return original();
    });
    const { AvisosSobDemanda } = await import("@/components/avisos-sob-demanda");
    render(<AvisosSobDemanda />);
    await vi.advanceTimersByTimeAsync(1500);
    vi.useRealTimers();
    expect(tentativas).toBeGreaterThanOrEqual(2);
    // o Toaster montou e está ouvindo: um aviso novo aparece
    const { toast } = await import("sonner");
    toast.error("depois da nova tentativa", { duration: Infinity });
    await waitFor(() => expect(textos()).toEqual(["depois da nova tentativa"]));
  });

  it("dismiss(id) sem aviso nenhum (o toque no serviço do /agendar) não baixa o sonner", async () => {
    const espiao = vi.fn();
    vi.doMock("sonner", async (original) => {
      espiao();
      return original();
    });
    const aviso = await import("@/lib/aviso");
    aviso.toast.dismiss("aviso-de-servico");
    aviso.toast.dismiss("aviso-de-servico");
    await new Promise((r) => setTimeout(r, 50));
    expect(espiao).not.toHaveBeenCalled();
  });

  it("dismiss de aviso ainda na fila (download em curso) tira só ele", async () => {
    let soltar: () => void = () => undefined;
    const trava = new Promise<void>((r) => (soltar = r));
    vi.doMock("sonner", async (original) => {
      await trava;
      return original();
    });
    const aviso = await import("@/lib/aviso");
    const id = aviso.toast.error("sai da fila", { duration: Infinity });
    aviso.toast.error("fica na fila", { duration: Infinity });
    aviso.toast.dismiss(id);
    soltar();
    const { toast } = await aviso.carregarSonner();
    const titulos = toast.getToasts().map((t) => ("title" in t ? t.title : null));
    expect(titulos).toContain("fica na fila");
    expect(titulos).not.toContain("sai da fila");
  });

  it("sem aviso nenhum, a página não baixa o sonner antes do momento ocioso", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const espiao = vi.fn();
    vi.doMock("sonner", async (original) => {
      espiao();
      return original();
    });
    const { AvisosSobDemanda } = await import("@/components/avisos-sob-demanda");
    render(<AvisosSobDemanda />);
    await vi.advanceTimersByTimeAsync(1000);
    expect(espiao).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    vi.useRealTimers();
    await waitFor(() => expect(espiao).toHaveBeenCalled());
  });
});
