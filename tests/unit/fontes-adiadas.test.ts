import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  ATRIBUTO_FONTES,
  CHAVE_FONTES_NO_CACHE,
  SCRIPT_FONTES_ADIADAS,
  VALIDADE_DO_CACHE_MS,
  VALOR_ADIADAS,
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
    expect(raiz).toMatch(/carregarFontesAdiadas\(\)/);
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
