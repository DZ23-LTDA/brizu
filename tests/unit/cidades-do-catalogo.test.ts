import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LEITURA_ABANDONADA_MS, PAUSA_APOS_FALHA_MS } from "@/lib/comum/cache-de-leitura";
import {
  MAXIMO_DE_SUGESTOES,
  agruparCidades,
  sugerirCidades,
  type CidadeAgrupada,
} from "@/lib/marketplace/cidades-do-catalogo";
import {
  ESPERA_MAXIMA_MS,
  LeituraDeCidadesLenta,
  MAXIMO_DE_PERFIS,
  contarCidadesPorPaginas,
  criarCacheDeCidades,
  lerCidadesDoCatalogo,
} from "@/lib/marketplace/cidades-do-catalogo.server";

const linha = (uf: unknown, cidade: unknown, perfis: unknown = 1) => ({ uf, cidade, perfis });

describe("cidades do catálogo: agrupamento", () => {
  it("junta grafias da mesma cidade e mostra a mais frequente", () => {
    const cidades = agruparCidades([
      linha("SP", "São Paulo"),
      linha("sp", "sao paulo"),
      linha("SP", "São Paulo"),
      linha("SP", "  SÃO  PAULO "),
      linha("DF", "Brasília"),
    ]);
    expect(cidades).toEqual([
      { uf: "SP", cidade: "São Paulo", chave: "sao paulo", perfis: 4 },
      { uf: "DF", cidade: "Brasília", chave: "brasilia", perfis: 1 },
    ]);
  });

  it("mesmo nome em estados diferentes são cidades diferentes", () => {
    const cidades = agruparCidades([linha("SP", "Campinas"), linha("GO", "Campinas")]);
    expect(cidades.map((c) => `${c.cidade}, ${c.uf}`)).toEqual(["Campinas, GO", "Campinas, SP"]);
  });

  it("empate de grafias: a primeira em ordem alfabética, sempre a mesma", () => {
    const a = agruparCidades([linha("MG", "Sao Joao"), linha("MG", "São João")]);
    const b = agruparCidades([linha("MG", "São João"), linha("MG", "Sao Joao")]);
    expect(a[0]!.cidade).toBe(b[0]!.cidade);
  });

  it("deixa de fora estado que não é sigla e cidade vazia ou de outro tipo", () => {
    const cidades = agruparCidades([
      linha("São Paulo", "Campinas"),
      linha("S", "Campinas"),
      linha(null, "Campinas"),
      linha("SP", "   "),
      linha("SP", null),
      linha("SP", 12),
      linha("RJ", "Niterói"),
    ]);
    expect(cidades).toEqual([{ uf: "RJ", cidade: "Niterói", chave: "niteroi", perfis: 1 }]);
  });

  it("ordena por quantidade de perfis e, no empate, por estado e nome", () => {
    const cidades = agruparCidades([
      linha("SP", "Sorocaba"),
      linha("BA", "Salvador"),
      linha("BA", "Salvador"),
      linha("SP", "Americana"),
      linha("AC", "Xapuri"),
    ]);
    expect(cidades.map((c) => c.cidade)).toEqual(["Salvador", "Xapuri", "Americana", "Sorocaba"]);
  });
});

describe("cidades do catálogo: sugestões", () => {
  const cidades = agruparCidades([
    linha("SP", "Campinas"),
    linha("SP", "Campinas"),
    linha("GO", "Campinas"),
    linha("MS", "Campo Grande"),
    linha("SP", "São Paulo"),
    linha("SP", "Santos"),
  ]);

  it("casa pelo começo do nome, sem acento e sem diferença de maiúsculas", () => {
    expect(sugerirCidades(cidades, "SÃO")).toEqual([{ uf: "SP", cidade: "São Paulo" }]);
    expect(sugerirCidades(cidades, "sao p")).toEqual([{ uf: "SP", cidade: "São Paulo" }]);
    expect(sugerirCidades(cidades, "paulo")).toEqual([]);
  });

  it("a cidade com mais perfis vem primeiro", () => {
    expect(sugerirCidades(cidades, "camp")).toEqual([
      { uf: "SP", cidade: "Campinas" },
      { uf: "GO", cidade: "Campinas" },
      { uf: "MS", cidade: "Campo Grande" },
    ]);
  });

  it("na sugestão, hífen e espaço não contam: com ou sem hífen acha a cidade, na grafia dela", () => {
    const comHifen = agruparCidades([linha("SP", "Mogi-Guaçu"), linha("SP", "Mogi das Cruzes")]);
    for (const digitado of ["mogi guaçu", "Mogi-Guacu", "mogiguacu", "MOGI  GUA"]) {
      expect(sugerirCidades(comHifen, digitado), digitado).toEqual([
        { uf: "SP", cidade: "Mogi-Guaçu" },
      ]);
    }
    expect(sugerirCidades(comHifen, "mogi").map((c) => c.cidade)).toEqual([
      "Mogi das Cruzes",
      "Mogi-Guaçu",
    ]);
    // só separador não é texto de busca
    expect(sugerirCidades(comHifen, " - ")).toEqual([]);
    expect(sugerirCidades(comHifen, " '. ")).toEqual([]);
  });

  it("na sugestão, apóstrofo e ponto também não contam", () => {
    const cidades = agruparCidades([
      linha("SP", "Santa Bárbara d'Oeste"),
      linha("SP", "S. José dos Campos"),
    ]);
    for (const digitado of [
      "santa barbara doeste",
      "Santa Bárbara d’Oeste",
      "santa barbara d oeste",
    ]) {
      expect(sugerirCidades(cidades, digitado), digitado).toEqual([
        { uf: "SP", cidade: "Santa Bárbara d'Oeste" },
      ]);
    }
    for (const digitado of ["s jose", "S. José", "sjose dos"]) {
      expect(sugerirCidades(cidades, digitado), digitado).toEqual([
        { uf: "SP", cidade: "S. José dos Campos" },
      ]);
    }
  });

  it("com estado, só as cidades dele", () => {
    expect(sugerirCidades(cidades, "camp", "go")).toEqual([{ uf: "GO", cidade: "Campinas" }]);
  });

  it("texto vazio ou só de espaços não sugere nada", () => {
    expect(sugerirCidades(cidades, "   ")).toEqual([]);
  });

  it("devolve no máximo 8 e só sigla e nome (a quantidade não sai)", () => {
    const muitas = agruparCidades(
      Array.from({ length: 30 }, (_, i) => linha("SP", `Vila ${String(i).padStart(2, "0")}`)),
    );
    const sugestoes = sugerirCidades(muitas, "vila");
    expect(sugestoes).toHaveLength(MAXIMO_DE_SUGESTOES);
    expect(MAXIMO_DE_SUGESTOES).toBe(8);
    for (const s of sugestoes) expect(Object.keys(s).sort()).toEqual(["cidade", "uf"]);
  });
});

describe("cidades do catálogo: cache de 1 hora com a última lista boa por 24 horas", () => {
  const HORA = 60 * 60 * 1000;
  const lista = (nome: string): CidadeAgrupada[] => [
    { uf: "SP", cidade: nome, chave: nome.toLowerCase(), perfis: 1 },
  ];

  function montar() {
    let relogio = 1_000_000;
    const ler = vi.fn<() => Promise<CidadeAgrupada[]>>();
    const avisarFalha = vi.fn();
    const cache = criarCacheDeCidades({ ler, agora: () => relogio, avisarFalha });
    return { cache, ler, avisarFalha, avancar: (ms: number) => (relogio += ms) };
  }
  const assentar = () => new Promise((r) => setTimeout(r, 0));

  it("dentro de 1 hora não lê de novo", async () => {
    const { cache, ler, avancar } = montar();
    ler.mockResolvedValue(lista("A"));
    expect(await cache.obter()).toEqual(lista("A"));
    avancar(HORA - 1);
    expect(await cache.obter()).toEqual(lista("A"));
    expect(ler).toHaveBeenCalledTimes(1);
  });

  it("partida a frio com pedidos juntos: uma leitura só", async () => {
    const { cache, ler } = montar();
    ler.mockResolvedValue(lista("A"));
    const respostas = await Promise.all([cache.obter(), cache.obter(), cache.obter()]);
    expect(respostas).toEqual([lista("A"), lista("A"), lista("A")]);
    expect(ler).toHaveBeenCalledTimes(1);
  });

  it("vencida: responde com a anterior na hora e renova por trás, uma vez", async () => {
    const { cache, ler, avancar } = montar();
    ler.mockResolvedValueOnce(lista("A"));
    await cache.obter();
    avancar(HORA + 1);
    let soltar!: (v: CidadeAgrupada[]) => void;
    ler.mockReturnValueOnce(new Promise((r) => (soltar = r)));
    expect(await cache.obter()).toEqual(lista("A"));
    expect(await cache.obter()).toEqual(lista("A"));
    expect(ler).toHaveBeenCalledTimes(2);
    soltar(lista("B"));
    await assentar();
    expect(await cache.obter()).toEqual(lista("B"));
    expect(ler).toHaveBeenCalledTimes(2);
  });

  it("renovação que falha: segue a última lista boa e avisa a causa", async () => {
    const { cache, ler, avisarFalha, avancar } = montar();
    ler.mockResolvedValueOnce(lista("A"));
    await cache.obter();
    avancar(HORA + 1);
    const causa = new Error("catalog_cities_failed");
    ler.mockRejectedValueOnce(causa);
    expect(await cache.obter()).toEqual(lista("A"));
    await assentar();
    expect(avisarFalha).toHaveBeenCalledWith(causa);
    // por 30 s nenhuma leitura nova começa: segue a última boa
    avancar(PAUSA_APOS_FALHA_MS - 1);
    expect(await cache.obter()).toEqual(lista("A"));
    await assentar();
    expect(ler).toHaveBeenCalledTimes(2);
    // passada a pausa, o próximo pedido tenta de novo (a falha não "renovou" a validade)
    avancar(1);
    ler.mockResolvedValueOnce(lista("B"));
    expect(await cache.obter()).toEqual(lista("A"));
    await assentar();
    expect(await cache.obter()).toEqual(lista("B"));
    expect(ler).toHaveBeenCalledTimes(3);
    expect(PAUSA_APOS_FALHA_MS).toBe(30_000);
  });

  it("leitura pendurada há mais de 2 minutos é abandonada: a próxima começa outra", async () => {
    const { cache, ler, avancar } = montar();
    ler.mockResolvedValueOnce(lista("A"));
    await cache.obter();
    avancar(HORA + 1);
    let soltarPendurada!: (v: CidadeAgrupada[]) => void;
    ler.mockReturnValueOnce(new Promise((r) => (soltarPendurada = r)));
    expect(await cache.obter()).toEqual(lista("A"));
    avancar(LEITURA_ABANDONADA_MS - 1);
    expect(await cache.obter()).toEqual(lista("A"));
    expect(ler).toHaveBeenCalledTimes(2);
    avancar(1);
    let soltarNova!: (v: CidadeAgrupada[]) => void;
    ler.mockReturnValueOnce(new Promise((r) => (soltarNova = r)));
    expect(await cache.obter()).toEqual(lista("A"));
    expect(ler).toHaveBeenCalledTimes(3);
    // a pendurada termina depois: não tira a nova do lugar
    soltarPendurada(lista("velha"));
    await assentar();
    expect(await cache.obter()).toEqual(lista("velha"));
    soltarNova(lista("B"));
    await assentar();
    expect(await cache.obter()).toEqual(lista("B"));
    expect(ler).toHaveBeenCalledTimes(3);
  });

  it("leitura abandonada que termina DEPOIS da nova não põe dado mais velho no lugar", async () => {
    const { cache, ler, avancar } = montar();
    ler.mockResolvedValueOnce(lista("A"));
    await cache.obter();
    avancar(HORA + 1);
    let soltarPendurada!: (v: CidadeAgrupada[]) => void;
    ler.mockReturnValueOnce(new Promise((r) => (soltarPendurada = r)));
    await cache.obter();
    avancar(LEITURA_ABANDONADA_MS);
    ler.mockResolvedValueOnce(lista("B"));
    await cache.obter();
    await assentar();
    expect(await cache.obter()).toEqual(lista("B"));
    soltarPendurada(lista("velha"));
    await assentar();
    expect(await cache.obter()).toEqual(lista("B"));
    expect(LEITURA_ABANDONADA_MS).toBe(120_000);
  });

  it("uma leitura que falha é registrada uma vez, não uma por pedido que a esperava", async () => {
    const { cache, ler, avisarFalha } = montar();
    let derrubar!: (e: unknown) => void;
    ler.mockReturnValueOnce(new Promise((_, r) => (derrubar = r)));
    const pedidos = [cache.obter(), cache.obter(), cache.obter()];
    const recusas = Promise.allSettled(pedidos);
    derrubar(new Error("catalog_cities_failed:42501"));
    expect((await recusas).map((r) => r.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(ler).toHaveBeenCalledTimes(1);
    expect(avisarFalha).toHaveBeenCalledTimes(1);
  });

  it("última lista boa com mais de 24 horas não vale: a falha aparece", async () => {
    const { cache, ler, avancar } = montar();
    ler.mockResolvedValueOnce(lista("A"));
    await cache.obter();
    avancar(24 * HORA + 1);
    ler.mockRejectedValueOnce(new Error("catalog_cities_failed"));
    await expect(cache.obter()).rejects.toThrow("catalog_cities_failed");
  });

  it("sem nenhuma lista e leitura falhando: a falha aparece; nova leitura só depois de 30 s", async () => {
    const { cache, ler, avancar } = montar();
    ler.mockRejectedValueOnce(new Error("catalog_cities_failed"));
    await expect(cache.obter()).rejects.toThrow("catalog_cities_failed");
    // na pausa: a mesma falha, sem ir ao banco de novo
    await expect(cache.obter()).rejects.toThrow("catalog_cities_failed");
    expect(ler).toHaveBeenCalledTimes(1);
    avancar(PAUSA_APOS_FALHA_MS);
    ler.mockResolvedValueOnce(lista("A"));
    expect(await cache.obter()).toEqual(lista("A"));
    expect(ler).toHaveBeenCalledTimes(2);
  });

  describe("sem lista que sirva, o pedido espera a leitura por no máximo 3 s", () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());

    it("leitura lenta: quem espera recebe a falha lenta, a leitura segue e serve o próximo", async () => {
      const { cache, ler, avisarFalha } = montar();
      let soltar!: (v: CidadeAgrupada[]) => void;
      ler.mockReturnValueOnce(new Promise((r) => (soltar = r)));
      const primeiro = cache.obter();
      const recusa = expect(primeiro).rejects.toBeInstanceOf(LeituraDeCidadesLenta);
      await vi.advanceTimersByTimeAsync(ESPERA_MAXIMA_MS - 1);
      // outro pedido durante a mesma leitura: não começa outra, e tem o seu próprio prazo
      const segundo = cache.obter();
      await vi.advanceTimersByTimeAsync(1);
      await recusa;
      expect(ler).toHaveBeenCalledTimes(1);
      // a leitura termina por trás, ainda dentro do prazo do segundo pedido
      soltar(lista("A"));
      expect(await segundo).toEqual(lista("A"));
      expect(await cache.obter()).toEqual(lista("A"));
      expect(ler).toHaveBeenCalledTimes(1);
      expect(avisarFalha).not.toHaveBeenCalled();
      expect(ESPERA_MAXIMA_MS).toBe(3000);
    });

    it("leitura que termina dentro do prazo responde normalmente", async () => {
      const { cache, ler } = montar();
      let soltar!: (v: CidadeAgrupada[]) => void;
      ler.mockReturnValueOnce(new Promise((r) => (soltar = r)));
      const pedido = cache.obter();
      await vi.advanceTimersByTimeAsync(ESPERA_MAXIMA_MS - 1);
      soltar(lista("A"));
      expect(await pedido).toEqual(lista("A"));
    });

    it("leitura que falha depois do prazo: a causa vai para o registro, não some", async () => {
      const { cache, ler, avisarFalha } = montar();
      let derrubar!: (e: unknown) => void;
      ler.mockReturnValueOnce(new Promise((_, r) => (derrubar = r)));
      const recusa = expect(cache.obter()).rejects.toBeInstanceOf(LeituraDeCidadesLenta);
      await vi.advanceTimersByTimeAsync(ESPERA_MAXIMA_MS);
      await recusa;
      const causa = new Error("catalog_cities_failed");
      derrubar(causa);
      await vi.advanceTimersByTimeAsync(0);
      expect(avisarFalha).toHaveBeenCalledWith(causa);
    });
  });
});

describe("cidades do catálogo: o contrato da leitura (vale para as páginas e para a função SQL)", () => {
  it("linhas já contadas dão o mesmo resultado que uma linha por perfil", () => {
    const umaPorPerfil = [
      linha("SP", "São Paulo"),
      linha("SP", "São Paulo"),
      linha("SP", "sao paulo"),
      linha("DF", "Brasília"),
    ];
    const contadas = [
      linha("SP", "São Paulo", 2),
      linha("SP", "sao paulo", 1),
      linha("DF", "Brasília", 1),
    ];
    expect(agruparCidades(contadas)).toEqual(agruparCidades(umaPorPerfil));
    expect(agruparCidades(contadas)[0]).toEqual({
      uf: "SP",
      cidade: "São Paulo",
      chave: "sao paulo",
      perfis: 3,
    });
  });

  it("a grafia mostrada é a de mais perfis, não a de mais linhas", () => {
    const cidades = agruparCidades([
      linha("MG", "Sao Joao", 1),
      linha("MG", "SAO JOAO", 1),
      linha("MG", "São João", 5),
    ]);
    expect(cidades).toEqual([{ uf: "MG", cidade: "São João", chave: "sao joao", perfis: 7 }]);
  });

  it("quantidade fora do contrato (zero, negativa, fração, texto) deixa a linha de fora", () => {
    const cidades = agruparCidades([
      linha("SP", "Campinas", 0),
      linha("SP", "Campinas", -2),
      linha("SP", "Campinas", 1.5),
      linha("SP", "Campinas", "3"),
      linha("SP", "Campinas", null),
      linha("RJ", "Niterói", 2),
    ]);
    expect(cidades).toEqual([{ uf: "RJ", cidade: "Niterói", chave: "niteroi", perfis: 2 }]);
  });
});

describe("cidades do catálogo: a leitura pela função do banco", () => {
  it("uma chamada só, e as linhas seguem como vieram, mesmo acima de 1.000", async () => {
    const linhas = Array.from({ length: 1500 }, (_, n) => linha("SP", `Cidade ${n}`, 2));
    const chamar = vi.fn().mockResolvedValue({ data: linhas, error: null });
    const lidas = await lerCidadesDoCatalogo(chamar);
    expect(lidas).toEqual(linhas);
    expect(agruparCidades(lidas)).toHaveLength(1500);
    expect(chamar).toHaveBeenCalledTimes(1);
  });

  it("catálogo vazio é lista vazia, não falha", async () => {
    expect(await lerCidadesDoCatalogo(async () => ({ data: [], error: null }))).toEqual([]);
  });

  it("erro derruba a leitura, com o código do banco e nada mais", async () => {
    await expect(
      lerCidadesDoCatalogo(async () => ({
        data: null,
        error: { code: "42501", message: "zzsegredo" },
      })),
    ).rejects.toThrow(/^catalog_cities_failed:42501$/);
    await expect(
      lerCidadesDoCatalogo(async () => ({ data: null, error: { code: "x y;" } })),
    ).rejects.toThrow(/^catalog_cities_failed:sem_codigo$/);
    await expect(
      lerCidadesDoCatalogo(() => Promise.reject(new Error("rede caiu"))),
    ).rejects.toThrow(/^catalog_cities_failed:sem_codigo$/);
  });

  it("resposta que não é lista é falha; item que não é objeto é pulado", async () => {
    for (const data of [null, "texto", { uf: "SP" }]) {
      await expect(lerCidadesDoCatalogo(async () => ({ data, error: null }))).rejects.toThrow(
        /^catalog_cities_failed:formato$/,
      );
    }
    expect(
      await lerCidadesDoCatalogo(async () => ({
        data: [null, 3, linha("RJ", "Niterói")],
        error: null,
      })),
    ).toEqual([linha("RJ", "Niterói")]);
  });
});

describe("cidades do catálogo: contagem em páginas (lojas por cidade)", () => {
  const perfil = (n: number, state: unknown, city: unknown) => ({
    profile_id: `id-${String(n).padStart(6, "0")}`,
    state,
    city,
  });

  it("lê por cursor até a página vazia e devolve as linhas do contrato", async () => {
    const primeira = Array.from({ length: 1000 }, (_, n) => perfil(n, "sp", "Campinas"));
    const segunda = [
      perfil(1000, "SP", "Campinas"),
      perfil(1001, "SP", "campinas"),
      perfil(1002, "DF", "Brasília"),
      perfil(1003, null, "Sem estado"),
      perfil(1004, "RJ", null),
    ];
    const pedir = vi
      .fn()
      .mockResolvedValueOnce({ data: primeira, error: null })
      .mockResolvedValueOnce({ data: segunda, error: null })
      .mockResolvedValueOnce({ data: [], error: null });
    const linhas = await contarCidadesPorPaginas(pedir);
    // cada página começa depois da última linha lida; página curta não é o fim, a vazia é
    expect(pedir.mock.calls.map(([depoisDe, tamanho]) => [depoisDe?.profile_id, tamanho])).toEqual([
      [undefined, 1000],
      ["id-000999", 1000],
      ["id-001004", 1000],
    ]);
    // estado em maiúsculas, cidade como gravada (grafias separadas: quem junta é o agrupamento)
    expect(linhas).toEqual([
      { uf: "SP", cidade: "Campinas", perfis: 1001 },
      { uf: "SP", cidade: "campinas", perfis: 1 },
      { uf: "DF", cidade: "Brasília", perfis: 1 },
    ]);
    expect(agruparCidades(linhas)[0]).toEqual({
      uf: "SP",
      cidade: "Campinas",
      chave: "campinas",
      perfis: 1002,
    });
  });

  it("página com erro derruba a leitura inteira, com o código do banco e nada mais", async () => {
    await expect(
      contarCidadesPorPaginas(
        vi.fn().mockResolvedValue({ data: null, error: { code: "42501", message: "zzsegredo" } }),
      ),
    ).rejects.toThrow(/^catalog_cities_failed:42501$/);
    await expect(
      contarCidadesPorPaginas(vi.fn().mockResolvedValue({ data: null, error: { code: "x y;" } })),
    ).rejects.toThrow(/^catalog_cities_failed:sem_codigo$/);
    await expect(
      contarCidadesPorPaginas(vi.fn().mockRejectedValue(new Error("rede caiu"))),
    ).rejects.toThrow(/^catalog_cities_failed:sem_codigo$/);
  });

  it("exatamente 30.000 perfis cabem; um a mais e a leitura é recusada, com aviso só de números", async () => {
    const pagina = (inicio: number, quantos: number) =>
      Array.from({ length: quantos }, (_, n) => perfil(inicio + n, "SP", "Zzcidadedoteste"));
    const ate = (total: number) =>
      vi.fn(async (depoisDe: { profile_id: string } | null, tamanho: number) => {
        const lidos = depoisDe ? Number(depoisDe.profile_id.slice(3)) + 1 : 0;
        return { data: pagina(lidos, Math.min(tamanho, total - lidos)), error: null };
      });
    expect(MAXIMO_DE_PERFIS).toBe(30_000);
    expect(await contarCidadesPorPaginas(ate(30_000) as never)).toEqual([
      { uf: "SP", cidade: "Zzcidadedoteste", perfis: 30_000 },
    ]);
    const registro = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await expect(contarCidadesPorPaginas(ate(30_001) as never)).rejects.toThrow(
        "catalog_cities_too_many",
      );
      expect(registro).toHaveBeenCalledTimes(1);
      const escrito = JSON.stringify(registro.mock.calls);
      expect(escrito).toContain('\\"teto\\":30000');
      expect(escrito).not.toContain("Zzcidadedoteste");
    } finally {
      registro.mockRestore();
    }
  });
});
