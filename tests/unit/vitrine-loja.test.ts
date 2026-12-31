import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  comodidadesDaLoja,
  custoDaRecompensa,
  descontoDaPromocao,
  detalhesDoPacote,
  diasDaPromocao,
  filtrarEOrdenarServicos,
  formatarDuracao,
  lerVitrine,
  nivelDaRecompensa,
  servicosDaPromocao,
  notaMedia,
  perfilUnico,
  redesDaLoja,
  servicosDaLoja,
  telefoneParaExibir,
  urlSegura,
} from "@/lib/loja/vitrine-loja";

const nbsp = (s: string) => s.replaceAll(String.fromCharCode(160), " ");

describe("servicosDaLoja", () => {
  it("traz preço em reais e duração da projeção da loja", () => {
    const [s] = servicosDaLoja([
      { nome: "Limpeza de pele", categoria: null, duracao_min: 60, valor_centavos: 14000 },
    ]);
    expect(s.nome).toBe("Limpeza de pele");
    expect(nbsp(s.preco ?? "")).toBe("R$ 140,00");
    expect(s.minutos).toBe(60);
  });

  it("usa o texto livre do pré-cadastro quando não há centavos e descarta lixo", () => {
    const lista = servicosDaLoja([
      { name: "Barba", valor_exibicao: "a partir de R$ 30" },
      { nome: "  " },
      null,
      "x",
      { nome: "Sem preço", valor_centavos: 0, duracao_min: -5 },
    ]);
    expect(lista.map((s) => s.nome)).toEqual(["Barba", "Sem preço"]);
    expect(lista[0].preco).toBe("a partir de R$ 30");
    expect(lista[1]).toMatchObject({ preco: null, centavos: null, minutos: null });
  });

  it("não quebra com valor que não é lista", () => {
    expect(servicosDaLoja(null)).toEqual([]);
    expect(servicosDaLoja({})).toEqual([]);
  });
});

describe("filtrarEOrdenarServicos", () => {
  const lista = servicosDaLoja([
    { nome: "Manicure em gel", duracao_min: 60, valor_centavos: 8500 },
    { nome: "Design de sobrancelha", duracao_min: 45, valor_centavos: 6000 },
    { nome: "Consulta", duracao_min: null, valor_centavos: null },
    { nome: "Limpeza de pele", duracao_min: 90, valor_centavos: 14000, categoria: "Estética" },
  ]);
  const nomes = (l: typeof lista) => l.map((s) => s.nome);

  it("busca sem acento nem maiúsculas, também pela categoria", () => {
    expect(nomes(filtrarEOrdenarServicos(lista, "SOBRANCELHA", "nome"))).toEqual([
      "Design de sobrancelha",
    ]);
    expect(nomes(filtrarEOrdenarServicos(lista, "estetica", "nome"))).toEqual(["Limpeza de pele"]);
    expect(filtrarEOrdenarServicos(lista, "xyz", "nome")).toEqual([]);
  });

  it("ordena por nome, preço e duração, com os sem valor no fim", () => {
    expect(nomes(filtrarEOrdenarServicos(lista, "", "nome"))).toEqual([
      "Consulta",
      "Design de sobrancelha",
      "Limpeza de pele",
      "Manicure em gel",
    ]);
    expect(nomes(filtrarEOrdenarServicos(lista, "", "menor-preco"))).toEqual([
      "Design de sobrancelha",
      "Manicure em gel",
      "Limpeza de pele",
      "Consulta",
    ]);
    expect(nomes(filtrarEOrdenarServicos(lista, "", "maior-preco"))).toEqual([
      "Limpeza de pele",
      "Manicure em gel",
      "Design de sobrancelha",
      "Consulta",
    ]);
    expect(nomes(filtrarEOrdenarServicos(lista, "", "duracao"))).toEqual([
      "Design de sobrancelha",
      "Manicure em gel",
      "Limpeza de pele",
      "Consulta",
    ]);
  });

  it("não altera a lista original", () => {
    const antes = nomes(lista);
    filtrarEOrdenarServicos(lista, "", "maior-preco");
    expect(nomes(lista)).toEqual(antes);
  });
});

describe("formatos", () => {
  it("duração", () => {
    expect(formatarDuracao(45)).toBe("45 min");
    expect(formatarDuracao(60)).toBe("1 h");
    expect(formatarDuracao(90)).toBe("1 h 30 min");
  });
  it("telefone", () => {
    expect(telefoneParaExibir("61900000099")).toBe("(61) 90000-0099");
    expect(telefoneParaExibir("+55 61 3333-4444")).toBe("(61) 3333-4444");
    expect(telefoneParaExibir("123")).toBeNull();
    expect(telefoneParaExibir(null)).toBeNull();
  });
  it("nota média com vírgula e uma casa", () => {
    expect(notaMedia(4.75)).toBe("4,8");
    expect(notaMedia(5)).toBe("5,0");
  });
});

describe("comodidadesDaLoja", () => {
  it("lê o mapa gravado em Configurações, só o que está marcado e conhecido", () => {
    expect(
      comodidadesDaLoja({ wifi: true, parking: false, inventada: true }).map((a) => a.key),
    ).toEqual(["wifi"]);
  });
  it("aceita lista de chaves e ignora o vazio", () => {
    expect(comodidadesDaLoja(["coffee", "tv", 3]).map((a) => a.key)).toEqual(["tv", "coffee"]);
    expect(comodidadesDaLoja([])).toEqual([]);
    expect(comodidadesDaLoja(null)).toEqual([]);
  });
});

describe("redes e links", () => {
  it("só https de verdade, sem usuário no endereço", () => {
    expect(urlSegura("https://instagram.com/loja")).toBe("https://instagram.com/loja");
    expect(urlSegura("javascript:alert(1)")).toBeNull();
    expect(urlSegura("http://site.com")).toBeNull();
    expect(urlSegura("https://localhost")).toBeNull();
    expect(urlSegura("instagram.com/loja")).toBeNull();
    expect(urlSegura("https://instagram.com@golpe.com/")).toBeNull();
  });
  it("monta só as redes que a loja preencheu", () => {
    expect(
      redesDaLoja({
        instagram_url: "https://www.instagram.com/x",
        facebook_url: null,
        tiktok_url: "javascript:void(0)",
        website_url: "https://loja.com.br",
      }),
    ).toEqual([
      { rotulo: "Instagram", url: "https://www.instagram.com/x" },
      { rotulo: "Site", url: "https://loja.com.br/" },
    ]);
  });
  it("rótulo de rede só com o domínio da rede (nada de domínio parecido)", () => {
    expect(
      redesDaLoja({
        instagram_url: "https://instagram.golpe.com/x",
        facebook_url: "https://facebook.com.golpe.net/x",
        tiktok_url: "https://falsotiktok.com/@x",
      }),
    ).toEqual([]);
    expect(
      redesDaLoja({
        facebook_url: "https://m.facebook.com/x",
        tiktok_url: "https://tiktok.com/@x",
      }),
    ).toEqual([
      { rotulo: "Facebook", url: "https://m.facebook.com/x" },
      { rotulo: "TikTok", url: "https://tiktok.com/@x" },
    ]);
  });
});

describe("lerVitrine", () => {
  it("lê recompensas, planos e pacotes da função pública", () => {
    const v = lerVitrine({
      recompensas: [
        { nome: "Corte grátis", descricao: null, custo_pontos: 100, nivel_minimo: "gold" },
        { nome: "", nivel_minimo: "x" },
      ],
      planos: [
        { nome: "Clube", descricao: "À vontade", preco_centavos: 9900, ciclo: "monthly" },
        { nome: "Sem preço", preco_centavos: 0 },
      ],
      pacotes: [
        {
          nome: "Pacote",
          descricao: null,
          preco_centavos: 15000,
          sessoes: 4,
          validade_dias: 90,
          servicos: ["Barba", "Corte"],
        },
        { nome: "Com oculto", preco_centavos: 12000, sessoes: 1, validade_dias: 1, servicos: null },
      ],
    });
    expect(v.recompensas).toHaveLength(1);
    expect(custoDaRecompensa(v.recompensas[0])).toBe("100 pontos");
    expect(nivelDaRecompensa(v.recompensas[0])).toBe("A partir do nível Ouro");
    expect(v.planos).toEqual([
      { nome: "Clube", descricao: "À vontade", precoCentavos: 9900, ciclo: "monthly" },
    ]);
    expect(v.pacotes).toHaveLength(2);
    expect(detalhesDoPacote(v.pacotes[0])).toBe("4 sessões · validade de 90 dias");
    expect(v.pacotes[0].servicos).toEqual(["Barba", "Corte"]);
    expect(detalhesDoPacote(v.pacotes[1])).toBe("1 sessão · validade de 1 dia");
    expect(v.pacotes[1].servicos).toBeNull();
  });
  it("nível Bronze ou desconhecido não vira aviso", () => {
    const [bronze, estranho] = lerVitrine({
      recompensas: [
        { nome: "A", nivel_minimo: "bronze" },
        { nome: "B", nivel_minimo: "diamante" },
      ],
    }).recompensas;
    expect(nivelDaRecompensa(bronze)).toBeNull();
    expect(estranho.nivelMinimo).toBeNull();
  });
  it("vitrine nula ou estranha vira vazia (a seção some)", () => {
    const vazia = { recompensas: [], planos: [], pacotes: [], promocoes: [] };
    expect(lerVitrine(null)).toEqual(vazia);
    expect(lerVitrine("x")).toEqual(vazia);
    expect(lerVitrine({ pacotes: [null, 3, { nome: "Sem preço" }] }).pacotes).toEqual([]);
  });
  it("lê promoções: desconto, dias e serviços públicos; descarta fora do formato", () => {
    const v = lerVitrine({
      promocoes: [
        {
          nome: "Todos10",
          tipo: "percent",
          valor: 10,
          dias: [],
          todos_servicos: true,
          servicos: null,
        },
        {
          nome: "Quartas",
          tipo: "fixed",
          valor: 5,
          dias: [3, 5],
          todos_servicos: false,
          servicos: ["Corte"],
        },
        { nome: "", tipo: "percent", valor: 10 },
        { nome: "Sem tipo", tipo: "x", valor: 10 },
      ],
    });
    expect(v.promocoes).toHaveLength(2);
    expect(descontoDaPromocao(v.promocoes[0])).toBe("10% de desconto");
    expect(servicosDaPromocao(v.promocoes[0])).toBe("em todos os serviços");
    expect(diasDaPromocao(v.promocoes[0])).toBeNull();
    expect(nbsp(descontoDaPromocao(v.promocoes[1]))).toBe("R$ 5,00 de desconto");
    expect(servicosDaPromocao(v.promocoes[1])).toBe("em Corte");
    expect(diasDaPromocao(v.promocoes[1])).toBe("nas quartas e sextas");
  });
  it("custo em cashback", () => {
    const [r] = lerVitrine({
      recompensas: [{ nome: "Desconto", custo_cashback_centavos: 1500, custo_pontos: 50 }],
    }).recompensas;
    expect(nbsp(custoDaRecompensa(r) ?? "")).toBe("50 pontos ou R$ 15,00 de cashback");
  });
});

describe("perfilUnico (slug publicado precisa ser único)", () => {
  it("um perfil: ele; zero ou dois: nenhum (página 404, não 500)", () => {
    expect(perfilUnico([{ id: 1 }])).toEqual({ id: 1 });
    expect(perfilUnico([])).toBeNull();
    expect(perfilUnico([{ id: 1 }, { id: 2 }])).toBeNull();
    expect(perfilUnico(null)).toBeNull();
  });
  it("a busca do perfil público usa a regra (até 2 linhas, sem maybeSingle)", () => {
    const fonte = readFileSync(
      resolve(process.cwd(), "src/lib/loja/barber-catalog.server.ts"),
      "utf8",
    );
    const trecho = fonte.slice(
      fonte.indexOf("export const getBarberCatalogProfile"),
      fonte.indexOf("export const getVitrineDaLoja"),
    );
    expect(trecho).toContain(".limit(2)");
    expect(trecho).toContain("perfilUnico(rows)");
    expect(trecho).not.toContain("maybeSingle");
  });
});

describe("redes do pré-cadastro (social_links)", () => {
  it("lê texto ou {url|href}; rótulo pelo domínio, nunca pelo texto do dado", () => {
    expect(
      redesDaLoja({
        social_links: [
          "https://www.instagram.com/barbearia",
          { rede: "instagram", url: "https://golpe.com/instagram" },
          { href: "https://tiktok.com/@barbearia" },
          "javascript:alert(1)",
          { url: "http://sem-https.com" },
          42,
        ],
      }),
    ).toEqual([
      { rotulo: "Instagram", url: "https://www.instagram.com/barbearia" },
      { rotulo: "Site", url: "https://golpe.com/instagram" },
      { rotulo: "TikTok", url: "https://tiktok.com/@barbearia" },
    ]);
  });
  it("sem repetir link e no máximo 8", () => {
    const muitos = Array.from({ length: 12 }, (_, i) => `https://site${i}.com.br/`);
    expect(redesDaLoja({ social_links: [...muitos, muitos[0]] })).toHaveLength(8);
    expect(
      redesDaLoja({ website_url: "https://loja.com.br/", social_links: ["https://loja.com.br/"] }),
    ).toEqual([{ rotulo: "Site", url: "https://loja.com.br/" }]);
  });
});
