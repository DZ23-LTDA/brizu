import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { ELEMENTOS_POR_BLOCO } from "../../src/lib/blocos-da-troca";
import {
  ATRIBUTO_BLOCO_PRONTO,
  PASSOS_DA_TROCA,
  TETO_DA_TROCA_MS,
} from "../../src/lib/troca-em-partes";
import {
  ATRIBUTO_FONTES,
  CHAVE_FONTES_NO_CACHE,
  RESERVA_DAS_FONTES_MS,
  SALVAGUARDA_DAS_FONTES_MS,
  SCRIPT_FONTES_DO_AGENDAR,
  SCRIPT_FONTES_DO_CELULAR,
  VALIDADE_DO_CACHE_MS,
  VALOR_ADIADAS,
  VALOR_SO_INTER,
  VALOR_SO_SORA,
  agendarReservaDasFontes,
  carregarFontesAdiadas,
  MEDIA_CELULAR,
  paginaComFontesAdiadasNoCelular,
  rotaComFontesAdiadas,
  scriptDasFontes,
  soltarFontesForaDaRota,
  trocaEmPartes,
} from "../../src/lib/fontes-adiadas";

// /agendar: as fontes da marca saem do caminho até a hidratação. Nas páginas
// públicas de marca (home e funcionalidades), só no celular (E4a, experimento
// da dimensão 5); em tela larga, e no /planos em qualquer tela, o preload
// continua.

function raizFalsa(inicial?: string) {
  const atributos = new Map<string, string>(inicial ? [[ATRIBUTO_FONTES, inicial]] : []);
  return {
    getAttribute: (n: string) => atributos.get(n) ?? null,
    setAttribute: (n: string, v: string) => void atributos.set(n, v),
    removeAttribute: (n: string) => void atributos.delete(n),
  };
}

/** Roda o script inline do <head> num navegador de mentira. */
function rodarScript(opcoes: Parameters<typeof montarScript>[0]) {
  return montarScript(opcoes).raiz.getAttribute(ATRIBUTO_FONTES);
}

/** O script e o que ele deixou agendado na janela (load e a rede de segurança). */
function montarScript(opcoes: {
  caminho: string;
  salvo?: string | null;
  economia?: boolean;
  armazenamentoBloqueado?: boolean;
  /** tela de celular (matchMedia da MEDIA_CELULAR); ausente: navegador sem matchMedia */
  celular?: boolean;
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
    "window",
    "matchMedia",
    // o script que a raiz escolhe para a rota (vazio nas que não adiam)
    scriptDasFontes(opcoes.caminho),
  );
  const matchMedia =
    opcoes.celular === undefined
      ? undefined
      : (consulta: string) => ({ matches: consulta === MEDIA_CELULAR && opcoes.celular });
  const aoCarregar: Array<() => void> = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  executar(
    { pathname: opcoes.caminho },
    { connection: opcoes.economia ? { saveData: true } : undefined },
    localStorage,
    { documentElement: raiz },
    {
      matchMedia,
      addEventListener: (tipo: string, fn: () => void) => {
        if (tipo === "load") aoCarregar.push(fn);
      },
      setTimeout: (fn: () => void, ms: number) => void timers.push({ fn, ms }),
    },
    matchMedia,
  );
  return { raiz, aoCarregar, timers };
}

describe("script do <head> das fontes adiadas", () => {
  it("em tela larga (ou sem matchMedia), só o /agendar adia", () => {
    for (const celular of [false, undefined])
      for (const caminho of [
        "/",
        "/planos",
        "/funcionalidades",
        "/sobre",
        "/espaco-aurora",
        "/agendar",
      ])
        expect(rodarScript({ caminho, celular }), `${caminho} ${celular}`).toBeNull();
    expect(rotaComFontesAdiadas("/agendar/espaco-aurora")).toBe(true);
    expect(rotaComFontesAdiadas("/agendamento")).toBe(false);
  });

  it("no celular, home e funcionalidades também adiam; as outras páginas (o /planos incluído) não", () => {
    for (const caminho of ["/", "/funcionalidades", "/funcionalidades/"])
      expect(rodarScript({ caminho, celular: true }), caminho).toBe(VALOR_ADIADAS);
    // o /planos saiu (A/B do run 51295782715): preload e nenhuma marca, como na base
    for (const caminho of ["/planos", "/planos/", "/sobre", "/espaco-aurora", "/blog", "/agendar"])
      expect(rodarScript({ caminho, celular: true }), caminho).toBeNull();
    // segunda visita (fontes no cache): entram direto; economia de dados: adia sempre
    const ontem = String(Date.now() - 24 * 60 * 60 * 1000);
    expect(rodarScript({ caminho: "/", celular: true, salvo: ontem })).toBeNull();
    expect(rodarScript({ caminho: "/", celular: true, salvo: ontem, economia: true })).toBe(
      VALOR_ADIADAS,
    );
    expect(paginaComFontesAdiadasNoCelular("/funcionalidades/")).toBe(true);
    expect(paginaComFontesAdiadasNoCelular("/funcionalidades/x")).toBe(false);
    expect(paginaComFontesAdiadasNoCelular("/planos")).toBe(false);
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

  it("rede de segurança: sem o app (JavaScript que não chegou), a marca inteira sai um tempo depois do load", () => {
    const m = montarScript({ caminho: "/", celular: true });
    expect(m.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
    expect(m.timers).toEqual([]);
    m.aoCarregar.forEach((fn) => fn());
    expect(m.timers.map((t) => t.ms)).toEqual([SALVAGUARDA_DAS_FONTES_MS]);
    m.timers[0]!.fn();
    expect(m.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    // num estado do meio (uma família falhou e ninguém tentou de novo), também sai
    for (const valor of [VALOR_SO_INTER, VALOR_SO_SORA]) {
      const meio = montarScript({ caminho: "/", celular: true });
      meio.aoCarregar.forEach((fn) => fn());
      meio.raiz.setAttribute(ATRIBUTO_FONTES, valor);
      meio.timers[0]!.fn();
      expect(meio.raiz.getAttribute(ATRIBUTO_FONTES), valor).toBeNull();
    }
    // um valor que não é da troca, a rede de segurança não mexe
    const outro = montarScript({ caminho: "/", celular: true });
    outro.aoCarregar.forEach((fn) => fn());
    outro.raiz.setAttribute(ATRIBUTO_FONTES, "outro-estado");
    outro.timers[0]!.fn();
    expect(outro.raiz.getAttribute(ATRIBUTO_FONTES)).toBe("outro-estado");
  });

  it("com economia de dados (ou sem marcar), não há rede de segurança: as reservas ficam", () => {
    const poupa = montarScript({ caminho: "/", celular: true, economia: true });
    expect(poupa.aoCarregar).toEqual([]);
    // o /agendar não tem rede de segurança: o script dele é o de antes da E4a
    const agendar = montarScript({ caminho: "/agendar/espaco-aurora" });
    expect(agendar.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
    expect(agendar.aoCarregar).toEqual([]);
    const semMarca = montarScript({ caminho: "/sobre", celular: true });
    expect(semMarca.aoCarregar).toEqual([]);
  });

  it("sem armazenamento (navegação privada), adia: sem preload, não há como saber do cache", () => {
    expect(rodarScript({ caminho: "/agendar/espaco-aurora", armazenamentoBloqueado: true })).toBe(
      VALOR_ADIADAS,
    );
  });
});

const SORA = '700 1em "Sora"';
const INTER = '400 1em "Inter"';

/** Quadro, ocioso e teto na hora (microtarefa): os casos que não olham o tempo. */
const janelaNaHora = {
  requestAnimationFrame: (fn: () => void) => {
    queueMicrotask(fn);
    return 0;
  },
  setTimeout: (fn: () => void) => {
    queueMicrotask(fn);
    return 0 as unknown as ReturnType<typeof setTimeout>;
  },
  clearTimeout: () => undefined,
};

/** Quadro, ocioso e teto disparados pelo teste, um de cada vez. */
function janelaControlada() {
  let proximo = 0;
  const quadros = new Map<number, () => void>();
  const ociosos = new Map<number, { fn: () => void; teto: number }>();
  const timers = new Map<number, { fn: () => void; ms: number }>();
  const disparar = <T>(mapa: Map<number, T>, chamar: (v: T) => void) => {
    const itens = [...mapa.entries()];
    mapa.clear();
    itens.forEach(([, v]) => chamar(v));
  };
  return {
    quadros,
    ociosos,
    timers,
    dispararQuadros: () => disparar(quadros, (fn) => fn()),
    dispararOciosos: () => disparar(ociosos, (o) => o.fn()),
    /** só os tetos (aba em segundo plano: nem quadro nem ocioso chegam) */
    dispararTetos: () => {
      for (const [id, t] of [...timers.entries()])
        if (t.ms === TETO_DA_TROCA_MS) {
          timers.delete(id);
          t.fn();
        }
    },
    janela: {
      requestAnimationFrame: (fn: () => void) => {
        quadros.set(++proximo, fn);
        return proximo;
      },
      cancelAnimationFrame: (id: number) => void quadros.delete(id),
      requestIdleCallback: (fn: () => void, opcoes: { timeout: number }) => {
        ociosos.set(++proximo, { fn, teto: opcoes.timeout });
        return proximo;
      },
      cancelIdleCallback: (id: number) => void ociosos.delete(id),
      setTimeout: (fn: () => void, ms: number) => {
        timers.set(++proximo, { fn, ms });
        return proximo as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout: (id: ReturnType<typeof setTimeout>) =>
        void timers.delete(id as unknown as number),
    },
  };
}

/** Deixa as promessas pendentes andarem até a próxima espera. */
const assentar = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function ambienteFalso(opcoes: {
  marca?: string;
  economia?: boolean;
  /** status de cada fonte, na ordem em que são pedidas (a Sora primeiro) */
  estados?: string[];
  rejeita?: boolean;
  janela?: ReturnType<typeof janelaControlada>["janela"];
  /** false: a troca de uma vez (o /agendar); ausente, em partes */
  emPartes?: boolean;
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
      janela: opcoes.janela ?? janelaNaHora,
      conexao: opcoes.economia ? { saveData: true } : undefined,
      armazenamento: { setItem },
      ...(opcoes.emPartes === undefined ? {} : { emPartes: opcoes.emPartes }),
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
    expect(t.load.mock.calls.map(([f]) => f)).toEqual([SORA, INTER]);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    // lembra quando carregou (a validade do cache conta daí)
    expect(t.setItem).toHaveBeenCalledWith(
      CHAVE_FONTES_NO_CACHE,
      expect.stringMatching(/^\d{13}$/),
    );
  });

  it("se as fontes não carregarem, a página segue nas reservas", async () => {
    const t = ambienteFalso({ marca: VALOR_ADIADAS, rejeita: true });
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("falhou");
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
    expect(t.setItem).not.toHaveBeenCalled();
  });
});

describe("troca de uma vez no /agendar (trocaEmPartes)", () => {
  it("só o /agendar troca de uma vez; as páginas públicas que adiam, em partes", () => {
    expect(trocaEmPartes("/agendar/espaco-aurora")).toBe(false);
    for (const caminho of ["/", "/funcionalidades", "/sobre"])
      expect(trocaEmPartes(caminho), caminho).toBe(true);
  });

  it("as duas carregam e a marca sai num passo só, sem esperar quadro nem ocioso", async () => {
    const j = janelaControlada();
    const t = ambienteFalso({ marca: VALOR_ADIADAS, janela: j.janela, emPartes: false });
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("carregou");
    expect(t.load.mock.calls.map(([f]) => f)).toEqual([SORA, INTER]);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    expect(t.setItem).toHaveBeenCalledTimes(1);
    // nenhuma espera foi pedida: nem quadro, nem ocioso, nem teto
    expect([j.quadros.size, j.ociosos.size, j.timers.size]).toEqual([0, 0, 0]);
  });

  it("se uma falhar, a marca fica inteira (nenhum estado do meio) e o aparelho não lembra", async () => {
    for (const estados of [
      ["loaded", "error"],
      ["error", "loaded"],
    ]) {
      const t = ambienteFalso({ marca: VALOR_ADIADAS, estados, emPartes: false });
      await expect(carregarFontesAdiadas(t.ambiente), estados.join()).resolves.toBe("falhou");
      expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
      expect(t.setItem).not.toHaveBeenCalled();
    }
  });

  it("vindo de uma página no meio da troca (uma família na reserva), pede só a que falta", async () => {
    const t = ambienteFalso({ marca: VALOR_SO_INTER, emPartes: false });
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("carregou");
    expect(t.load.mock.calls.map(([f]) => f)).toEqual([INTER]);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
  });

  it("com economia de dados, também não baixa nada", async () => {
    const t = ambienteFalso({ marca: VALOR_ADIADAS, economia: true, emPartes: false });
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("economia-de-dados");
    expect(t.load).not.toHaveBeenCalled();
  });
});

describe("troca em partes (uma família por tarefa)", () => {
  it("a Sora troca primeiro, num ocioso; a Inter, depois de um quadro e de outro ocioso", async () => {
    const j = janelaControlada();
    const t = ambienteFalso({ marca: VALOR_ADIADAS, janela: j.janela });
    const carga = carregarFontesAdiadas(t.ambiente);
    await assentar();
    // as duas baixam juntas; nenhuma troca antes do navegador ficar ocioso
    expect(t.load.mock.calls.map(([f]) => f)).toEqual([SORA, INTER]);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
    expect([...j.ociosos.values()].map((o) => o.teto)).toEqual([TETO_DA_TROCA_MS]);
    j.dispararOciosos();
    await assentar();
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_INTER);
    // a Inter espera o quadro da troca da Sora (ela é desenhada à parte)
    expect(j.quadros.size).toBe(1);
    expect(j.ociosos.size).toBe(0);
    j.dispararQuadros();
    await assentar();
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_INTER);
    expect(j.ociosos.size).toBe(1);
    j.dispararOciosos();
    await expect(carga).resolves.toBe("carregou");
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    expect(t.setItem).toHaveBeenCalledTimes(1);
    // cada espera tem teto, e o teto de quem já chegou foi cancelado
    expect([...j.timers.values()]).toEqual([]);
  });

  it("sem quadro nem ocioso (aba em segundo plano): quando o timer do teto dispara, a troca anda e o estado do meio não fica preso", async () => {
    const j = janelaControlada();
    const t = ambienteFalso({ marca: VALOR_ADIADAS, janela: j.janela });
    const vistos: Array<string | null> = [];
    const carga = carregarFontesAdiadas(t.ambiente);
    for (let i = 0; i < 4; i++) {
      await assentar();
      j.dispararTetos();
      vistos.push(t.raiz.getAttribute(ATRIBUTO_FONTES));
    }
    await expect(carga).resolves.toBe("carregou");
    expect(vistos).toContain(VALOR_SO_INTER);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    // o teto que chegou primeiro cancelou o quadro e o ocioso que ficaram para trás
    expect(j.quadros.size + j.ociosos.size).toBe(0);
  });

  it("sem requestIdleCallback (Safari antigo), a troca vai na tarefa seguinte", async () => {
    const j = janelaControlada();
    const {
      requestIdleCallback: _semOcioso,
      cancelIdleCallback: _semCancelar,
      ...semOcioso
    } = j.janela;
    const t = ambienteFalso({
      marca: VALOR_ADIADAS,
      janela: semOcioso as ReturnType<typeof janelaControlada>["janela"],
    });
    const carga = carregarFontesAdiadas(t.ambiente);
    await assentar();
    expect([...j.timers.values()].map((x) => x.ms).sort()).toEqual([0, TETO_DA_TROCA_MS]);
    for (const [id, x] of [...j.timers.entries()])
      if (x.ms === 0) {
        j.timers.delete(id);
        x.fn();
      }
    await assentar();
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_INTER);
    j.dispararQuadros();
    await assentar();
    for (const [id, x] of [...j.timers.entries()])
      if (x.ms === 0) {
        j.timers.delete(id);
        x.fn();
      }
    await expect(carga).resolves.toBe("carregou");
  });

  it("se a Inter falhar, a Sora fica e a Inter segue na reserva; a próxima chamada pede só a Inter", async () => {
    const t = ambienteFalso({ marca: VALOR_ADIADAS, estados: ["loaded", "error", "loaded"] });
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("falhou");
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_INTER);
    expect(t.setItem).not.toHaveBeenCalled();
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("carregou");
    expect(t.load.mock.calls.map(([f]) => f)).toEqual([SORA, INTER, INTER]);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
  });

  it("se a Sora falhar, a Inter entra e a Sora segue na reserva", async () => {
    const t = ambienteFalso({ marca: VALOR_ADIADAS, estados: ["error", "loaded"] });
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("falhou");
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_SORA);
  });

  it("com economia de dados, o estado do meio também não baixa nada", async () => {
    const t = ambienteFalso({ marca: VALOR_SO_INTER, economia: true });
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("economia-de-dados");
    expect(t.load).not.toHaveBeenCalled();
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_INTER);
  });

  it("se a marca sumir por fora enquanto uma família falha, não diz que carregou nem lembra o cache", async () => {
    const j = janelaControlada();
    const t = ambienteFalso({
      marca: VALOR_ADIADAS,
      estados: ["loaded", "error"],
      janela: j.janela,
    });
    const carga = carregarFontesAdiadas(t.ambiente);
    await assentar();
    j.dispararOciosos(); // a Sora troca
    await assentar();
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_INTER);
    t.raiz.removeAttribute(ATRIBUTO_FONTES); // rede de segurança ou navegação
    await expect(carga).resolves.toBe("falhou");
    expect(t.setItem).not.toHaveBeenCalled();
  });

  it("se a marca sair no meio (navegação para uma página sem adiamento), a troca não a põe de volta", async () => {
    const j = janelaControlada();
    const t = ambienteFalso({ marca: VALOR_ADIADAS, janela: j.janela });
    const carga = carregarFontesAdiadas(t.ambiente);
    await assentar();
    t.raiz.removeAttribute(ATRIBUTO_FONTES);
    j.dispararOciosos();
    await expect(carga).resolves.toBe("sem-adiamento");
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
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

  it("numa página pública sem adiamento, a marca que sobrou (economia de dados, rede falhando) sai", () => {
    const d = documento(VALOR_ADIADAS);
    expect(soltarFontesForaDaRota("/sobre", d)).toBe(true);
    expect(d.documentElement.getAttribute(ATRIBUTO_FONTES)).toBeNull();
  });

  it("nas páginas que adiam no celular, a marca fica até as fontes carregarem (só no celular)", () => {
    const d = documento(VALOR_ADIADAS);
    expect(soltarFontesForaDaRota("/funcionalidades", d, true)).toBe(false);
    expect(d.documentElement.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
    // o /planos não adia mais: lá a marca sai na hora, até no celular
    const planos = documento(VALOR_ADIADAS);
    expect(soltarFontesForaDaRota("/planos", planos, true)).toBe(true);
    expect(planos.documentElement.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    // em tela larga (vindo do /agendar), sai na hora: lá o preload vale
    const largo = documento(VALOR_ADIADAS);
    expect(soltarFontesForaDaRota("/funcionalidades", largo, false)).toBe(true);
    expect(largo.documentElement.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    // e o /agendar segue adiando em qualquer tela
    expect(soltarFontesForaDaRota("/agendar/espaco-aurora", documento(VALOR_ADIADAS), false)).toBe(
      false,
    );
  });

  it("o estado do meio (uma família na reserva) também sai fora das páginas que adiam", () => {
    for (const valor of [VALOR_SO_INTER, VALOR_SO_SORA]) {
      const fora = documento(valor);
      expect(soltarFontesForaDaRota("/sobre", fora)).toBe(true);
      expect(fora.documentElement.getAttribute(ATRIBUTO_FONTES)).toBeNull();
      const dentro = documento(valor);
      expect(soltarFontesForaDaRota("/funcionalidades", dentro, true)).toBe(false);
      expect(dentro.documentElement.getAttribute(ATRIBUTO_FONTES)).toBe(valor);
    }
  });

  it("no próprio /agendar, ou sem marca, não mexe", () => {
    const d = documento(VALOR_ADIADAS);
    expect(soltarFontesForaDaRota("/agendar/espaco-aurora", d)).toBe(false);
    expect(d.documentElement.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
    expect(soltarFontesForaDaRota("/", documento())).toBe(false);
  });
});

describe("o script do <head> por rota e o módulo da troca fora do bundle da raiz", () => {
  it("cada rota leva só o script que usa; as que não adiam, nenhum", () => {
    expect(scriptDasFontes("/agendar/espaco-aurora")).toBe(SCRIPT_FONTES_DO_AGENDAR);
    for (const caminho of ["/", "/funcionalidades", "/funcionalidades/"])
      expect(scriptDasFontes(caminho), caminho).toBe(SCRIPT_FONTES_DO_CELULAR);
    for (const caminho of ["/planos", "/sobre", "/faq", "/espaco-aurora", "/agendar"])
      expect(scriptDasFontes(caminho), caminho).toBe("");
  });

  it("o script do celular confere o caminho: servido noutra rota (cache, proxy), não marca", () => {
    const rodar = (caminho: string) => {
      const raiz = raizFalsa();
      const matchMedia = (consulta: string) => ({ matches: consulta === MEDIA_CELULAR });
      new Function(
        "location",
        "navigator",
        "localStorage",
        "document",
        "window",
        "matchMedia",
        SCRIPT_FONTES_DO_CELULAR,
      )(
        { pathname: caminho },
        {},
        { getItem: () => null },
        { documentElement: raiz },
        { matchMedia, addEventListener: () => undefined, setTimeout: () => undefined },
        matchMedia,
      );
      return raiz.getAttribute(ATRIBUTO_FONTES);
    };
    for (const caminho of ["/", "/funcionalidades", "/funcionalidades/"])
      expect(rodar(caminho), caminho).toBe(VALOR_ADIADAS);
    for (const caminho of ["/planos", "/sobre", "/agendar/espaco-aurora"])
      expect(rodar(caminho), caminho).toBeNull();
  });

  it("o script do /agendar é o de antes da E4a, byte a byte (o documento do tamanho da base)", () => {
    expect(SCRIPT_FONTES_DO_AGENDAR).toBe(
      '(function(){try{if(location.pathname.indexOf("/agendar/")!==0)return;var c=navigator.connection,poupa=!!(c&&c.saveData),noCache=false;try{var t=Number(localStorage.getItem("brizu-fontes-no-cache"));var idade=Date.now()-t;noCache=t>0&&idade>=0&&idade<604800000;}catch(e){}if(!poupa&&noCache)return;document.documentElement.setAttribute("data-fontes","adiadas");}catch(e){}})();',
    );
  });

  it("a raiz escolhe o script no primeiro render e não importa a troca em partes", () => {
    const raiz = readFileSync(new URL("../../src/routes/__root.tsx", import.meta.url), "utf8");
    const modulo = readFileSync(
      new URL("../../src/lib/fontes-adiadas.ts", import.meta.url),
      "utf8",
    );
    expect(raiz).toMatch(
      /useState\(\(\) => scriptDasFontes\(router\.state\.location\.pathname\)\)/,
    );
    expect(raiz).toMatch(
      /\{scriptFontes \? \(\s*<script\s+nonce=\{nonce\}\s+suppressHydrationWarning\s+dangerouslySetInnerHTML=\{\{ __html: scriptFontes \}\}\s*\/>\s*\) : null\}/,
    );
    // nenhum import estático da troca em partes nem dos blocos: só o import()
    for (const fonte of [raiz, modulo]) {
      expect(fonte).not.toMatch(/from ["'](?:\.\/|@\/lib\/)troca-em-partes["']/);
      expect(fonte).not.toMatch(/from ["'](?:\.\/|@\/lib\/)blocos-da-troca["']/);
    }
    expect(modulo.match(/await import\("\.\/troca-em-partes"\)/g)).toHaveLength(1);
  });
});

describe("ligação com a raiz e o CSS", () => {
  const raiz = readFileSync(new URL("../../src/routes/__root.tsx", import.meta.url), "utf8");
  const css = readFileSync(new URL("../../src/styles.css", import.meta.url), "utf8");

  it("o script vai no <head> e o carregador roda depois da hidratação", () => {
    // na raiz, só a reserva do /agendar; quem carrega é a página, depois de hidratar
    // nas páginas públicas que adiam no celular, a raiz carrega pela mesma reserva
    // (depois do load, da espera e do ocioso), fora da janela em que a página trabalha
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
    // a media de tela larga decide pela rota folha: o match da raiz é "/" em toda página
    expect(raiz).toMatch(
      /paginaComFontesAdiadasNoCelular\(matches\[matches\.length - 1\]\?\.pathname \?\? ""\)/,
    );
    expect(raiz).not.toMatch(/matches\.some\(\(m\) => paginaComFontesAdiadasNoCelular/);
  });

  it("com a marca, o texto e os títulos ficam só nas reservas, cada família no seu estado", () => {
    // o corpo fica na reserva da Inter em "adiadas" e em "adiadas-inter"
    expect(css).toMatch(
      /html:is\(\[data-fontes="adiadas"\], \[data-fontes="adiadas-inter"\]\) \.font-sans \{\s*font-family: "Inter Fallback", "Inter Fallback Liberation", ui-sans-serif/,
    );
    // os títulos, na da Sora em "adiadas" e em "adiadas-sora"
    expect(css).toMatch(
      /html:is\(\[data-fontes="adiadas"\], \[data-fontes="adiadas-sora"\]\) :is\(h1, h2, h3, h4, \.font-display\) \{\s*font-family: "Sora Fallback", "Sora Fallback Liberation", ui-sans-serif/,
    );
    expect(VALOR_SO_INTER).toBe("adiadas-inter");
    expect(VALOR_SO_SORA).toBe("adiadas-sora");
  });

  it("o bloco marcado e o .font-sans de dentro dele já usam a Inter, menos os títulos", () => {
    expect(css).toMatch(
      /html:is\(\[data-fontes="adiadas"\], \[data-fontes="adiadas-inter"\]\)\s+:is\(\s*\[data-fonte-pronta\]:not\(h1, h2, h3, h4, \.font-display\),\s*\[data-fonte-pronta\] \.font-sans:not\(h1, h2, h3, h4, \.font-display\)\s*\) \{\s*font-family:\s*"Inter", "Inter Fallback", "Inter Fallback Liberation", ui-sans-serif/,
    );
    expect(ATRIBUTO_BLOCO_PRONTO).toBe("data-fonte-pronta");
  });
});

/** Elemento de mentira: filhos, quantos elementos tem dentro, onde está na tela e se está no documento. */
interface ElementoFalso {
  nome: string;
  children: ElementoFalso[];
  isConnected: boolean;
  setAttribute: (n: string, v: string) => void;
  removeAttribute: (n: string) => void;
  getAttribute: (n: string) => string | null;
  getElementsByTagName: (t: string) => { length: number };
  contains: (o: ElementoFalso) => boolean;
  getBoundingClientRect: () => { top: number; bottom: number };
}

/** Cada bloco de mentira com o teto de elementos de um passo: um bloco por passo. */
function elemento(nome: string, topo: number): ElementoFalso {
  const atributos = new Map<string, string>();
  return {
    nome,
    children: [],
    isConnected: true,
    setAttribute: (n, v) => void atributos.set(n, v),
    removeAttribute: (n) => void atributos.delete(n),
    getAttribute: (n) => atributos.get(n) ?? null,
    getElementsByTagName: () => ({ length: ELEMENTOS_POR_BLOCO }),
    contains: (o) => o.nome === nome,
    getBoundingClientRect: () => ({ top: topo, bottom: topo + 100 }),
  };
}

/** A página de agora: a lista de blocos pode mudar (navegação no cliente). */
function paginaFalsa(inicial: ElementoFalso[]) {
  const pagina = { blocos: inicial };
  return {
    pagina,
    querySelectorAll: () => pagina.blocos as unknown as NodeListOf<Element>,
  };
}

describe("a Inter entra por blocos (E4d)", () => {
  function ambienteComBlocos(
    pagina: ReturnType<typeof paginaFalsa>,
    j: ReturnType<typeof janelaControlada>,
  ) {
    const t = ambienteFalso({ marca: VALOR_ADIADAS, janela: j.janela });
    (t.ambiente.documento as unknown as Record<string, unknown>)["querySelectorAll"] =
      pagina.querySelectorAll;
    return { ...t, ambiente: { ...t.ambiente, janela: { ...j.janela, innerHeight: 844 } } };
  }

  /** Dispara o quadro e o ocioso do próximo passo. */
  async function proximoPasso(j: ReturnType<typeof janelaControlada>) {
    j.dispararQuadros();
    await assentar();
    j.dispararOciosos();
    await assentar();
  }

  /** Começa a carga e deixa a Sora entrar. */
  async function depoisDaSora(
    t: ReturnType<typeof ambienteComBlocos>,
    j: ReturnType<typeof janelaControlada>,
  ) {
    const carga = carregarFontesAdiadas(t.ambiente);
    await assentar();
    j.dispararOciosos();
    await assentar();
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_INTER);
    // num objeto: devolver a promessa direto faria o await de quem chama esperar a carga inteira
    return { carga };
  }

  const marcados = (blocos: ElementoFalso[]) =>
    blocos.filter((b) => b.getAttribute(ATRIBUTO_BLOCO_PRONTO) !== null).map((b) => b.nome);

  it("depois da Sora, cada bloco recebe a Inter num ocioso próprio, a primeira tela antes; a marca sai por último e o atributo sai depois, um bloco por vez", async () => {
    const j = janelaControlada();
    const blocos = [elemento("rodape", 3000), elemento("hero", 0), elemento("meio", 1200)];
    const t = ambienteComBlocos(paginaFalsa(blocos), j);
    const { carga } = await depoisDaSora(t, j);
    expect(marcados(blocos)).toEqual([]);
    // cada passo espera o seu quadro e o seu ocioso: um bloco por vez, a primeira tela antes
    await proximoPasso(j);
    expect(marcados(blocos)).toEqual(["hero"]);
    expect(j.quadros.size + j.ociosos.size).toBe(1);
    await proximoPasso(j);
    expect(marcados(blocos)).toEqual(["rodape", "hero"]);
    await proximoPasso(j);
    expect(marcados(blocos)).toEqual(["rodape", "hero", "meio"]);
    // a marca ainda está: um passo confere que não falta bloco, e o seguinte a
    // tira, mudando só o que ficou fora dos blocos
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_INTER);
    await proximoPasso(j);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_INTER);
    let terminou = false;
    void carga.then(() => (terminou = true));
    await proximoPasso(j);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    // a carga termina com a saída da marca (o cache já gravado), sem esperar a
    // limpeza; o atributo sai depois, um bloco por passo
    await expect(carga).resolves.toBe("carregou");
    expect(terminou).toBe(true);
    expect(t.setItem).toHaveBeenCalledTimes(1);
    expect(marcados(blocos)).toHaveLength(3);
    await proximoPasso(j);
    expect(marcados(blocos)).toHaveLength(2);
    await proximoPasso(j);
    await proximoPasso(j);
    expect(marcados(blocos)).toEqual([]);
    expect(t.setItem).toHaveBeenCalledTimes(1);
    expect([...j.timers.values()]).toEqual([]);
  });

  it("navegação para uma página sem adiamento no meio: a troca para, os blocos que faltam não são marcados e nenhum atributo fica no DOM", async () => {
    const j = janelaControlada();
    const blocos = [elemento("a", 0), elemento("b", 1000), elemento("c", 2000)];
    const t = ambienteComBlocos(paginaFalsa(blocos), j);
    const { carga } = await depoisDaSora(t, j);
    await proximoPasso(j); // bloco a
    expect(marcados(blocos)).toEqual(["a"]);
    // soltarFontesForaDaRota tira a marca na navegação
    t.raiz.removeAttribute(ATRIBUTO_FONTES);
    for (let i = 0; i < 4; i++) await proximoPasso(j);
    await expect(carga).resolves.toBe("sem-adiamento");
    expect(marcados(blocos)).toEqual([]);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    expect(t.setItem).not.toHaveBeenCalled();
  });

  it("navegação para outra página que também adia, no meio: os blocos são lidos de novo do DOM de agora, os da página velha não são marcados e no fim nenhum atributo fica", async () => {
    const j = janelaControlada();
    const cabecalho = elemento("cabecalho", 0); // fica nas duas páginas
    const velhos = [elemento("velho-1", 100), elemento("velho-2", 1000)];
    const novos = [elemento("novo-1", 100), elemento("novo-2", 1000)];
    const pagina = paginaFalsa([cabecalho, ...velhos]);
    const t = ambienteComBlocos(pagina, j);
    const { carga } = await depoisDaSora(t, j);
    await proximoPasso(j); // cabeçalho
    await proximoPasso(j); // velho-1
    expect(marcados([cabecalho, ...velhos])).toEqual(["cabecalho", "velho-1"]);
    // o React desmonta a página velha e monta a nova; a marca continua (a nova também adia)
    for (const v of velhos) v.isConnected = false;
    pagina.pagina.blocos = [cabecalho, ...novos];
    await proximoPasso(j);
    expect(marcados(novos)).toEqual(["novo-1"]);
    expect(velhos[1]!.getAttribute(ATRIBUTO_BLOCO_PRONTO)).toBeNull();
    for (let i = 0; i < 8; i++) await proximoPasso(j);
    await expect(carga).resolves.toBe("carregou");
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    expect(marcados([cabecalho, ...velhos, ...novos])).toEqual([]);
  });

  it("se a Sora falhar e a Inter carregar, a Inter entra por blocos do mesmo jeito e a marca termina em adiadas-sora", async () => {
    const j = janelaControlada();
    const blocos = [elemento("a", 0), elemento("b", 1000)];
    const t = ambienteFalso({
      marca: VALOR_ADIADAS,
      estados: ["error", "loaded"],
      janela: j.janela,
    });
    (t.ambiente.documento as unknown as Record<string, unknown>)["querySelectorAll"] =
      paginaFalsa(blocos).querySelectorAll;
    const carga = carregarFontesAdiadas({
      ...t.ambiente,
      janela: { ...j.janela, innerHeight: 844 },
    });
    await assentar();
    // sem a Sora, o primeiro passo já é o primeiro bloco; a marca segue em "adiadas"
    j.dispararOciosos();
    await assentar();
    expect(marcados(blocos)).toEqual(["a"]);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
    await proximoPasso(j);
    expect(marcados(blocos)).toEqual(["a", "b"]);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
    // a Inter sai da reserva por último (depois do passo que vê que não falta
    // bloco); a Sora fica nela
    await proximoPasso(j);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_ADIADAS);
    await proximoPasso(j);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_SORA);
    for (let i = 0; i < 2; i++) await proximoPasso(j);
    await expect(carga).resolves.toBe("falhou");
    expect(marcados(blocos)).toEqual([]);
  });

  it("numa página que não para de crescer, a troca para no teto de passos e a marca sai mesmo assim", async () => {
    const j = janelaControlada();
    const pagina = paginaFalsa([]);
    // a cada leitura, um bloco novo no fim da página (lista que carrega mais itens)
    let n = 0;
    const crescente = {
      querySelectorAll: () => {
        pagina.pagina.blocos = [...pagina.pagina.blocos, elemento(`item-${n++}`, 5000 + n)];
        return pagina.pagina.blocos as unknown as NodeListOf<Element>;
      },
    };
    const t = ambienteComBlocos({ ...pagina, ...crescente }, j);
    const { carga } = await depoisDaSora(t, j);
    for (let i = 0; i < PASSOS_DA_TROCA + 1; i++) await proximoPasso(j);
    // o teto parou a marcação: a marca sai no passo seguinte
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBeNull();
    for (let i = 0; i < PASSOS_DA_TROCA + 2; i++) await proximoPasso(j);
    await expect(carga).resolves.toBe("carregou");
    expect(marcados(pagina.pagina.blocos)).toEqual([]);
  });

  it("a partição é feita uma vez e reaproveitada: cada bloco é medido uma vez só, não a cada passo", async () => {
    const j = janelaControlada();
    const medidas = new Map<string, number>();
    const contado = (nome: string, topo: number) => {
      const e = elemento(nome, topo);
      const medir = e.getBoundingClientRect;
      e.getBoundingClientRect = () => (medidas.set(nome, (medidas.get(nome) ?? 0) + 1), medir());
      return e;
    };
    const blocos = [contado("hero", 0), contado("meio", 1200), contado("rodape", 3000)];
    const t = ambienteComBlocos(paginaFalsa(blocos), j);
    const { carga } = await depoisDaSora(t, j);
    for (let i = 0; i < 3; i++) await proximoPasso(j);
    expect(marcados(blocos)).toHaveLength(3);
    for (let i = 0; i < 3; i++) await proximoPasso(j);
    await expect(carga).resolves.toBe("carregou");
    expect(Object.fromEntries(medidas)).toEqual({ hero: 1, meio: 1, rodape: 1 });
  });

  it("se a Inter falhar, nenhum bloco é marcado: a Inter segue na reserva", async () => {
    const blocos = [elemento("a", 0)];
    const t = ambienteFalso({ marca: VALOR_ADIADAS, estados: ["loaded", "error"] });
    (t.ambiente.documento as unknown as Record<string, unknown>)["querySelectorAll"] =
      paginaFalsa(blocos).querySelectorAll;
    await expect(carregarFontesAdiadas(t.ambiente)).resolves.toBe("falhou");
    expect(marcados(blocos)).toEqual([]);
    expect(t.raiz.getAttribute(ATRIBUTO_FONTES)).toBe(VALOR_SO_INTER);
  });
});
