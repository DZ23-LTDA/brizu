import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

import { flatten, menuDoRamo, NAV } from "@/components/admin-nav-items";
import { textoDoAviso } from "@/lib/financeiro/billing/aviso-pagamento-desfeito.server";
import { textoDoRecibo } from "@/lib/financeiro/recibo-da-comanda";
import { RAMO_IDS, textoDoRamo, type RamoId } from "@/lib/loja/ramos";
import { NIVEIS_AINDA_NAO_SOBEM } from "@/lib/clientes/loyalty-mensagens";
import { exemploDePremio, exemploDeServicos } from "@/lib/loja/servicos-sugeridos";

/*
 * Item 1.191: numa clínica o painel fala em paciente, no pilates em aluno, e nos outros ramos em cliente. E nenhum ramo
 * vê exemplo de barbearia no lugar do seu.
 */
const maiuscula = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** A tabela aprovada em 28/12. O tipo obriga a dizer a palavra de um ramo novo. */
const TABELA: Record<RamoId, "cliente" | "paciente" | "aluno"> = {
  barbearia: "cliente",
  salao: "cliente",
  nails: "cliente",
  cilios: "cliente",
  maquiagem: "cliente",
  depilacao: "cliente",
  micro: "cliente",
  bronze: "cliente",
  tattoo: "cliente",
  estetica: "cliente",
  clinica: "paciente",
  podologia: "paciente",
  massagem: "cliente",
  academia: "aluno",
  holistico: "cliente",
};

describe("a palavra de quem é atendido", () => {
  it.each(RAMO_IDS)("%s: frase, plural, maiúscula, menu e lista vazia", (ramo) => {
    const p = TABELA[ramo];
    const doRamo = textoDoRamo([ramo]);
    expect(doRamo("Nenhum cliente encontrado.")).toBe(`Nenhum ${p} encontrado.`);
    expect(doRamo("Clientes: o cliente e os clientes")).toBe(`${maiuscula(p)}s: o ${p} e os ${p}s`);
    const menu = flatten(menuDoRamo(NAV, doRamo));
    const nome = (to: string) => menu.find((i) => i.to === to)?.label;
    expect(nome("/admin/clientes")).toBe(`${maiuscula(p)}s`);
    expect(nome("/admin/grupos")).toBe(`Grupos de ${p}s`);
    // só o nome muda: endereço, ícone e ordem são os mesmos
    expect(menu.map(({ to, icon }) => ({ to, icon }))).toEqual(
      flatten(NAV).map(({ to, icon }) => ({ to, icon })),
    );
  });

  it.each(Object.entries(TABELA))(
    "tabela: %s diz %s no recibo e no e-mail à dona; atendimento e profissional não mudam",
    (ramo, palavra) => {
      const doRamo = textoDoRamo([ramo]);
      const recibo = textoDoRecibo({
        estabelecimento: "Studio Cliente",
        comanda: {
          id: "abcdef12",
          agendamentoId: null,
          fechadaEm: null,
          cliente: "Ana Cliente",
          profissional: "Bia",
          itens: [],
          totalCentavos: 0,
          descontoCentavos: 0,
          pagoOnlineCentavos: 0,
          forma: null,
        },
        linhas: [],
        fechamento: null,
        emissao: "",
        doRamo,
      });
      const rotulo = palavra[0]!.toUpperCase() + palavra.slice(1);
      expect(recibo).toContain(`${rotulo}: Ana Cliente\nAtendimento com Bia`);
      expect(recibo).toContain("Studio Cliente");
      const { mensagem } = textoDoAviso("contestacao_aberta", "Studio Cliente", doRamo);
      expect(mensagem).toContain(`devolver valores aos ${palavra}s e exportar`);
      expect(mensagem).toContain("de Studio Cliente.");
      expect(doRamo("O profissional concluiu o atendimento do cliente")).toBe(
        `O profissional concluiu o atendimento do ${palavra}`,
      );
    },
  );

  it("vários ramos só mudam a palavra se concordam; sem ramo, ou com um que não existe mais, é cliente", () => {
    expect(textoDoRamo(["clinica", "podologia"])("cliente")).toBe("paciente");
    expect(textoDoRamo(["clinica", "salao"])("cliente")).toBe("cliente");
    expect(textoDoRamo(["clinica", "academia"])("cliente")).toBe("cliente");
    for (const nada of [null, undefined, [], ["aulas"]])
      expect(textoDoRamo(nada)("cliente")).toBe("cliente");
  });

  it("não mexe na variável {cliente}, em nome de código nem no valor encaixado", () => {
    const doRamo = textoDoRamo(["clinica"]);
    expect(doRamo("Olá, {cliente}! Veja /admin/clientes ou client_id")).toBe(
      "Olá, {cliente}! Veja /admin/clientes ou client_id",
    );
    expect(doRamo`O cliente ${"Bar do Cliente"} chegou`).toBe("O paciente Bar do Cliente chegou");
  });

  it("troca palavras vizinhas e não usa (?<…), que o Safari anterior ao 16.4 não lê", () => {
    expect(textoDoRamo(["clinica"])("cliente cliente, (cliente) “cliente”")).toBe(
      "paciente paciente, (paciente) “paciente”",
    );
    const semComentarios = readFileSync("src/lib/loja/ramos.ts", "utf8").replace(
      /^\s*\/\/.*$/gm,
      "",
    );
    expect(semComentarios).not.toMatch(/\(\?<[!=]/);
  });

  it("a mesma palavra devolve a mesma função: não refaz busca de quem depende dela", () => {
    expect(textoDoRamo(["clinica"])).toBe(textoDoRamo(["podologia"]));
  });
});

/** Cada exceção guarda a marca dos seus textos: um texto novo, trocado ou retirado nela também reprova. */
const RECUSA = "recusa e erro continuam dizendo cliente";
const EXCECOES: Record<string, [marca: string, motivo: string]> = {
  "src/components/lgpd/corrigir-pelo-pedido.tsx": ["a60b85d4", "pedido da LGPD: texto legal"],
  "src/components/comunicados/formulario-do-comunicado.tsx": [
    "fc996da3",
    "tela da plataforma: comunicado aos estabelecimentos",
  ],
  "src/components/conta/faixa-do-suporte.tsx": ["054cbbf3", "texto do suporte da plataforma"],
  "src/components/conta/fichas-abertas-pelo-suporte.tsx": [
    "b4c0f6bb",
    "tela da conta: a pessoa pode ter estabelecimentos de ramos diferentes",
  ],
  "src/components/admin-nav-dados.ts": ["67ec54e8", "o menu passa por menuDoRamo"],
  "src/components/agenda/repetir-atendimento.tsx": ["a0b8ebe5", RECUSA],
  "src/components/agenda/selos-agendamento.ts": [
    "4d014640",
    "a tabela passa por doRamo ao mostrar",
  ],
  "src/components/sofia/previa-acao.tsx": ["0616210a", RECUSA],
  "src/routes/_authenticated/professional.agenda.tsx": ["4c8f3483", RECUSA],
  "src/routes/_authenticated/admin/automacoes.tsx": [
    "cc0d60f9",
    "a tabela passa por doRamo ao mostrar",
  ],
  "src/routes/_authenticated/admin/clientes.tsx": ["7e112b36", "a aba passa por doRamo ao mostrar"],
  "src/routes/_authenticated/admin/configuracoes/integracoes.tsx": [
    "0ff892d1",
    "passa por doRamo ao mostrar",
  ],
  "src/routes/_authenticated/admin/financeiro.recebimentos.tsx": [
    "23a06e31",
    "título da aba, montado antes de o ramo ser lido",
  ],
  "src/routes/_authenticated/admin/pedidos-lgpd.tsx": ["2146d0ff", "pedido da LGPD: texto legal"],
  "src/components/sofia/previa-whatsapp.tsx": ["885eab92", RECUSA],
  "src/components/agenda/contestacoes-de-pagamento.tsx": [
    "6727ed50",
    "o texto da situação passa por doRamo ao mostrar",
  ],
};
// o que a equipe vê: ficam de fora o site, o agendamento e o app de quem é atendido, e as telas da plataforma
const PAINEL =
  /^src\/(routes\/_authenticated\/(admin|professional|configurar)|components\/(?!(?:plataforma|platform|ui|app|booking-wizard|marketing|public|marketplace|vitrine|blog)\/))/;
const CLIENTE = /(?<![\p{L}\w{./_-])clientes?(?![\p{L}\w}_/-])/iu;
const BARBEARIA = /(?<![\p{L}\w])(cortes?|barbas?|barbeir[oa]s?|cabelos?)(?![\p{L}\w])/iu;

const ATRIBUTO_LIDO = /^(placeholder|title|label|aria-label|alt)$/;
const marcaDe = (achados: string[]) =>
  achados.length ? createHash("sha256").update(achados.join("\n")).digest("hex").slice(0, 8) : "";

/** Textos do código que casam com `padrao`, fora de registro e do que já passa por doRamo. */
function textos(arquivo: string, codigo: string, padrao: RegExp): string[] {
  const achados: string[] = [];
  const visitar = (no: ts.Node) => {
    if (ts.isCallExpression(no) && /^((logger|console)\.\w+|doRamo)$/.test(no.expression.getText()))
      return;
    if (ts.isTaggedTemplateExpression(no) && no.tag.getText() === "doRamo") return;
    const texto =
      ts.isJsxText(no) ||
      ts.isStringLiteralLike(no) ||
      ts.isTemplateHead(no) ||
      ts.isTemplateMiddle(no) ||
      ts.isTemplateTail(no)
        ? no.text.trim()
        : "";
    const lido =
      ts.isJsxText(no) ||
      /\s/.test(texto) ||
      /^\p{Lu}/u.test(texto) ||
      (ts.isJsxAttribute(no.parent) && ATRIBUTO_LIDO.test(no.parent.name.getText())) ||
      // a palavra no lugar do nome que falta, ou no singular e plural de uma contagem
      (ts.isBinaryExpression(no.parent) &&
        no.parent.right === no &&
        /^(\?\?|\|\|)$/.test(no.parent.operatorToken.getText())) ||
      (ts.isConditionalExpression(no.parent) && no.parent.condition !== no);
    if (padrao.test(texto) && lido) achados.push(texto.replace(/\s+/g, " "));
    ts.forEachChild(no, visitar);
  };
  ts.forEachChild(ts.createSourceFile(arquivo, codigo, ts.ScriptTarget.Latest, true), visitar);
  return achados;
}
const doPainel = () =>
  readdirSync("src", { recursive: true, encoding: "utf8" })
    .map((f) => `src/${f.replaceAll("\\", "/")}`)
    .filter((f) => PAINEL.test(f) && /\.tsx?$/.test(f))
    .map((f) => [f, readFileSync(f, "utf8")] as const);

describe("os textos do painel", () => {
  it('todo "cliente" que a equipe lê passa pela palavra do ramo, fora das exceções com motivo', () => {
    const painel = doPainel();
    const fora = painel.flatMap(([f, codigo]) => {
      const achados = /cliente/i.test(codigo) ? textos(f, codigo, CLIENTE) : [];
      const marca = marcaDe(achados);
      return marca === (EXCECOES[f]?.[0] ?? "") ? [] : [{ arquivo: f, marca, achados }];
    });
    expect(fora).toEqual([]);
    const arquivos = painel.map(([f]) => f);
    expect(Object.keys(EXCECOES).filter((f) => !arquivos.includes(f))).toEqual([]);
    expect(textos("a.tsx", '<Input placeholder="cliente" />', CLIENTE)).toHaveLength(1);
    expect(textos("a.tsx", 'const a = <p title="Cliente">Novo cliente</p>', CLIENTE)).toHaveLength(
      2,
    );
    expect(textos("a.tsx", 'const a = nome ?? "cliente"', CLIENTE)).toHaveLength(1);
    expect(textos("a.tsx", 'const a = n === 1 ? "cliente" : "clientes"', CLIENTE)).toHaveLength(2);
    expect(textos("a.tsx", 'doRamo("Novo cliente")', CLIENTE)).toEqual([]);
  }, 60_000);

  it("as mensagens montadas fora da tela recebem a palavra como parâmetro, e erro ou recusa não passa por ela", () => {
    const montam = [
      "src/lib/agenda/historico-texto.ts",
      "src/lib/agenda/pedir-avaliacao-de-novo.ts",
      "src/lib/clientes/loyalty-mensagens.ts",
      "src/lib/financeiro/billing/aviso-pagamento-desfeito.server.ts",
    ];
    const fixos = montam.flatMap((f) => textos(f, readFileSync(f, "utf8"), CLIENTE));
    // a tela passa esta por doRamo, e o servidor a usa como recusa
    expect(fixos).toEqual([NIVEIS_AINDA_NAO_SOBEM]);
    const depoisDePronta = /doRamo\(\s*\w*(?:mensagem|recusa|aviso|erro)\w*\s*\(/i;
    expect(doPainel().filter(([, codigo]) => depoisDePronta.test(codigo))).toEqual([]);
    expect(depoisDePronta.test("toast.error(doRamo(mensagemDeErroParaTela(e)))")).toBe(true);
  }, 60_000);

  it("só barbearia e salão veem corte ou barba: nem texto fixo, nem exemplo de campo", () => {
    const fixos = doPainel().flatMap(([f, codigo]) =>
      textos(f, codigo, BARBEARIA).map((t) => [f, t]),
    );
    expect(fixos).toEqual([]);
    expect(textos("a.tsx", '<Input placeholder="Corte, Barba" />', BARBEARIA)).toHaveLength(1);
    for (const ramo of RAMO_IDS) {
      const servicos = exemploDeServicos([ramo]);
      const premio = exemploDePremio([ramo]);
      const deBarbearia = BARBEARIA.test(`${servicos} ${premio}`);
      expect(deBarbearia, `${ramo}: ${servicos} | ${premio}`).toBe(
        ramo === "barbearia" || ramo === "salao",
      );
    }
    expect(exemploDePremio(["tattoo", "barbearia"])).toBe(exemploDePremio(["tattoo"]));
    expect(exemploDePremio(null)).toBe("10% no próximo atendimento");
  }, 60_000);
});
