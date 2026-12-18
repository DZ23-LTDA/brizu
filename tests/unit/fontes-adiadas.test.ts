import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  ATRIBUTO_FONTES,
  CHAVE_FONTES_NO_CACHE,
  RESERVA_DAS_FONTES_MS,
  SCRIPT_FONTES_ADIADAS,
  VALIDADE_DO_CACHE_MS,
  VALOR_ADIADAS,
  agendarReservaDasFontes,
  carregarFontesAdiadas,
  rotaComFontesAdiadas,
  soltarFontesForaDaRota,
} from "../../src/lib/fontes-adiadas";

// /agendar: as fontes da marca saem do caminho até a hidratação; nas páginas
// públicas de marca o preload continua (decisão do orquestrador na fatia 5).

function raizFalsa(inicial?: string) {
  const atributos = new Map<string, string>(inicial ? [[ATRIBUTO_FONTES, inicial]] : []);
  return {
    getAttribute: (n: string) => atributos.get(n) ?? null,
    setAttribute: (n: string, v: string) => void atributos.set(n, v),
    removeAttribute: (n: string) => void atributos.delete(n),
  };
}

/** Roda o script inline do <head> num navegador de mentira. */
function rodarScript(opcoes: {
  caminho: string;
  salvo?: string | null;
  economia?: boolean;
  armazenamentoBloqueado?: boolean;
}) {
  const raiz = raizFalsa();
  const localStorage = {
    getItem: (chave: string) => {
      if (opcoes.armazenamentoBloqueado) throw new Error("SecurityError");
      return chave === CHAVE_FONTES_NO_CACHE ? (opcoes.salvo ?? null) : null;
    },
  };
  const executar = new Function(
    "location",
    "navigator",
    "localStorage",
    "document",
    SCRIPT_FONTES_ADIADAS,
  );
  executar(
    { pathname: opcoes.caminho },
    { connection: opcoes.economia ? { saveData: true } : undefined },
    localStorage,
    { documentElement: raiz },
  );
  return raiz.getAttribute(ATRIBUTO_FONTES);
}

describe("script do <head> das fontes adiadas", () => {
  it("só o /agendar adia: as páginas públicas de marca ficam como estão", () => {
    for (const caminho of [
      "/",
      "/planos",
      "/funcionalidades",
      "/sobre",
      "/espaco-aurora",
      "/agendar",
    ])
      expect(rodarScript({ caminho }), caminho).toBeNull();
    expect(rotaComFontesAdiadas("/agendar/espaco-aurora")).toBe(true);
    expect(rotaComFontesAdiadas("/agendamento")).toBe(false);
  });

  it("primeira visita ao /agendar: marca o documento antes da primeira pintura", () => {
    expect(rodarScript({ caminho: "/agendar/espaco-aurora" })).toBe(VALOR_ADIADAS);
  });

  const recente = () => String(Date.now() - 60_000);

  it("segunda visita (fontes carregadas há pouco, no cache): entram direto, sem esperar a hidratação", () => {
    expect(rodarScript({ caminho: "/agendar/espaco-aurora", salvo: recente() })).toBeNull();
  });

  it("passada a validade, ou com valor estranho, volta a adiar (o cache pode ter sido limpo)", () => {
    const vencido = String(Date.now() - VALIDADE_DO_CACHE_MS - 1);
    for (const salvo of [vencido, "1", "abc", "", String(Date.now() + 60_000), "1e15", "Infinity"])
      expect(rodarScript({ caminho: "/agendar/espaco-aurora", salvo }), salvo).toBe(VALOR_ADIADAS);
  });

  it("com economia de dados, adia sempre (as fontes nunca são baixadas)", () => {
    expect(
      rodarScript({ caminho: "/agendar/espaco-aurora", salvo: recente(), economia: true }),
    ).toBe(VALOR_ADIADAS);
  });

  it("sem armazenamento (navegação privada), adia: sem preload, não há como saber do cache", () => {
    expect(rodarScript({ caminho: "/agendar/espaco-aurora", armazenamentoBloqueado: true })).toBe(
      VALOR_ADIADAS,
    );
  });
});

function ambienteFalso(opcoes: {
  marca?: string;
  economia?: boolean;
  estados?: string[];
  rejeita?: boolean;
}) {
  const raiz = raizFalsa(opcoes.marca);
  const estados = opcoes.estados ?? ["loaded", "loaded"];
  let chamada = 0;
  const load = vi.fn(async (_face: string) => {
    if (opcoes.rejeita) throw new Error("rede");
    return [{ status: estados[chamada++] }] as unknown as FontFace[];
  });
  const setItem = vi.fn();
  return {
    raiz,
    load,
    setItem,
    ambiente: {
      documento: { documentElement: raiz, fonts: { load } } as unknown as Document,
      conexao: opcoes.economia ? { saveData: true } : undefined,
      armazenamento: { setItem },
    },
  };
}

describe("carregador depois da hidratação", () => {
  it("sem a marca (outras páginas, segunda visita), não faz nada", async () => {
    const t = ambienteFalso({});
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("sem-adiamento");
    expect(t.load).not.toHaveBeenCalled();
  });

  it("com economia de dados, deixa as reservas e não baixa nada", async () => {
    const t = ambienteFalso({ marca: VALOR_ADIADAS, economia: true });
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("economia-de-dados");
    expect(t.load).not.toHaveBeenCalled();
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
  });

  it("baixa a Inter e a Sora, tira a marca e lembra que estão no cache", async () => {
    const t = ambienteFalso({ marca: VALOR_ADIADAS });
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("carregou");
    expect(t.load.mock.calls.map(([f]) => f)).toEqual(['400 1em "Inter"', '700 1em "Sora"']);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    // lembra quando carregou (a validade do cache conta daí)
    expect(t.setItem).toHaveBeenCalledWith(
      CHAVE_FONTES_NO_CACHE,
      expect.stringMatching(/^\d{13}$/),
    );
  });

  it("se uma fonte não carregar, a página segue nas reservas", async () => {
    for (const opcoes of [{ estados: ["loaded", "error"] }, { rejeita: true }]) {
      const t = ambienteFalso({ marca: VALOR_ADIADAS, ...opcoes });
      await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("falhou");
      expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
      expect(t.setItem).not.toHaveBeenCalled();
    }
  });
});

describe("uma carga só por documento", () => {
  it("a página e a reserva ao mesmo tempo dividem a carga (cada fonte pedida uma vez)", async () => {
    const t = ambienteFalso({ marca: VALOR_ADIADAS });
    const [a, b] = await Promise.all([
      carregarFontesAdiadas(t.ambiente),
      carregarFontesAdiadas(t.ambiente),
    ]);
    expect([a, b]).toEqual(["carregou", "carregou"]);
    expect(t.load).toHaveBeenCalledTimes(2);
    // terminada, uma nova chamada já encontra a marca fora
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("sem-adiamento");
  });

  it("depois de uma falha, a chamada seguinte tenta de novo", async () => {
    const t = ambienteFalso({
      marca: VALOR_ADIADAS,
      estados: ["error", "loaded", "loaded", "loaded"],
    });
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("falhou");
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("carregou");
  });
});

describe("caminho de reserva do /agendar (a página não montou)", () => {
  function janelaFalsa(estado: DocumentReadyState, comOcioso = false) {
    const ouvintes: Array<() => void> = [];
    const timers = new Map<number, { fn: () => void; ms: number }>();
    const ociosos = new Map<number, () => void>();
    const prazosOciosos: number[] = [];
    let proximo = 0;
    return {
      timers,
      ociosos,
      prazosOciosos,
      disparaLoad: () => ouvintes.splice(0).forEach((f) => f()),
      janela: {
        ...(comOcioso
          ? {
              requestIdleCallback: (fn: () => void, opcoes: { timeout: number }) => {
                prazosOciosos.push(opcoes.timeout);
                ociosos.set(++proximo, fn);
                return proximo;
              },
              cancelIdleCallback: (id: number) => void ociosos.delete(id),
            }
          : {}),
        document: { readyState: estado },
        addEventListener: (_t: "load", f: () => void) => void ouvintes.push(f),
        removeEventListener: (_t: "load", f: () => void) => {
          const i = ouvintes.indexOf(f);
          if (i >= 0) ouvintes.splice(i, 1);
        },
        setTimeout: (fn: () => void, ms: number) => {
          timers.set(++proximo, { fn, ms });
          return proximo as unknown as ReturnType<typeof setTimeout>;
        },
        clearTimeout: (id: ReturnType<typeof setTimeout>) =>
          void timers.delete(id as unknown as number),
      },
    };
  }

  it("depois do load da janela e da espera, carrega as fontes", () => {
    const j = janelaFalsa("interactive");
    const carregar = vi.fn();
    agendarReservaDasFontes(carregar, j.janela);
    expect(j.timers.size).toBe(0);
    j.disparaLoad();
    const [timer] = [...j.timers.values()];
    expect(timer!.ms).toBe(RESERVA_DAS_FONTES_MS);
    expect(carregar).not.toHaveBeenCalled();
    timer!.fn();
    expect(carregar).toHaveBeenCalledTimes(1);
  });

  it("com requestIdleCallback, ao fim da espera ainda aguarda o navegador ficar ocioso", () => {
    const j = janelaFalsa("complete", true);
    const carregar = vi.fn();
    const cancelar = agendarReservaDasFontes(carregar, j.janela);
    [...j.timers.values()][0]!.fn();
    expect(carregar).not.toHaveBeenCalled();
    expect(j.ociosos.size).toBe(1);
    // com teto: numa página sempre ocupada, o navegador chama mesmo assim
    expect(j.prazosOciosos).toEqual([RESERVA_DAS_FONTES_MS]);
    [...j.ociosos.values()][0]!();
    expect(carregar).toHaveBeenCalledTimes(1);
    // e o cancelamento cobre também esse passo
    const k = janelaFalsa("complete", true);
    const cancelarK = agendarReservaDasFontes(vi.fn(), k.janela);
    [...k.timers.values()][0]!.fn();
    cancelarK();
    expect(k.ociosos.size).toBe(0);
    cancelar();
  });

  it("com a janela já carregada, começa a espera na hora", () => {
    const j = janelaFalsa("complete");
    agendarReservaDasFontes(vi.fn(), j.janela);
    expect(j.timers.size).toBe(1);
  });

  it("saindo da rota antes, cancela (antes e depois do load)", () => {
    const antes = janelaFalsa("loading");
    agendarReservaDasFontes(vi.fn(), antes.janela)();
    antes.disparaLoad();
    expect(antes.timers.size).toBe(0);
    const depois = janelaFalsa("complete");
    agendarReservaDasFontes(vi.fn(), depois.janela)();
    expect(depois.timers.size).toBe(0);
  });
});

describe("saída do /agendar", () => {
  const documento = (marca?: string) =>
    ({ documentElement: raizFalsa(marca) }) as unknown as Document;

  it("numa página pública, a marca que sobrou (economia de dados, rede falhando) sai", () => {
    const d = documento(VALOR_ADIADAS);
    expect(soltarFontesForaDaRota("/planos", d)).toBe(true);
    expect(d.documentElement.getAttribute(ATRIBUTO_FONTES)).toBeNull();
  });

  it("no próprio /agendar, ou sem marca, não mexe", () => {
    const d = documento(VALOR_ADIADAS);
    expect(soltarFontesForaDaRota("/agendar/espaco-aurora", d)).toBe(false);
    expect(d.documentElement.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
    expect(soltarFontesForaDaRota("/", documento())).toBe(false);
  });
});

describe("ligação com a raiz e o CSS", () => {
  const raiz = readFileSync(new URL("../../src/routes/__root.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../../src/styles.css", import.meta.url), "utf8");

  it("o script vai no <head> e o carregador roda depois da hidratação", () => {
    expect(raiz).toMatch(
      /<script dangerouslySetInnerHTML=\{\{ __html: SCRIPT_FONTES_ADIADAS \}\} \/>/,
    );
    // na raiz, só a reserva do /agendar; quem carrega é a página, depois de hidratar
    expect(raiz).toMatch(/agendarReservaDasFontes\(\(\) => void carregarFontesAdiadas\(\)\)/);
    const pagina = readFileSync(
      new URL("../../src/routes/agendar.$shopSlug.tsx", import.meta.url),
      "utf8",
    );
    expect(pagina).toMatch(/if \(!shopLoading\) void carregarFontesAdiadas\(\);/);
    // a cada troca de rota: sai a marca fora do /agendar
    expect(raiz).toMatch(/if \(soltarFontesForaDaRota\(caminho\)\) return;/);
  });

  it("o preload das fontes sai só na rota adiada", () => {
    expect(raiz).toMatch(/matches\.some\(\(m\) => rotaComFontesAdiadas\(m\.pathname\)\)/);
  });

  it("com a marca, o texto e os títulos ficam só nas reservas", () => {
    expect(css).toMatch(
      /html\[data-fontes="adiadas"\] \.font-sans \{\s*font-family: "Inter Fallback", "Inter Fallback Liberation", ui-sans-serif/,
    );
    expect(css).toMatch(
      /html\[data-fontes="adiadas"\] :is\(h1, h2, h3, h4, \.font-display\) \{\s*font-family: "Sora Fallback", "Sora Fallback Liberation", ui-sans-serif/,
    );
  });
});
