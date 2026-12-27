import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";

/*
 * O Brizu atende 15 ramos: o que uma pessoa lê diz "estabelecimento", nunca "loja". Nome de arquivo, função, coluna e
 * comentário ficam como estão. Exceção só com motivo escrito e com a marca dos textos dela: texto novo, trocado ou retirado
 * num arquivo da lista reprova também.
 */
const LEGAL = "texto legal: só com aprovação da dona";
const MODELO = "instrução ou dado para o modelo da Sofia, não para a pessoa";
const INTERNO = "motivo ou erro interno: a tela mostra outra mensagem";
const APLICATIVOS = "loja de aplicativos";
const EXCECOES: Record<string, [marca: string, motivo: string]> = {
  "src/routes/politica.tsx": ["10f644b0", LEGAL],
  "src/routes/lgpd.tsx": ["f68e6a01", LEGAL],
  "src/lib/lgpd/exportacao.functions.ts": ["c4a0ed2a", LEGAL],
  "src/lib/lgpd/pedidos.functions.ts": ["8506bdcb", LEGAL],
  "src/lib/lgpd/prazos-da-sofia.ts": ["b1b81d47", LEGAL],
  "src/lib/lgpd/textos-dos-pedidos.ts": ["9a7ff38a", LEGAL],
  "src/lib/lgpd/textos-dos-prazos.ts": ["1f31f537", LEGAL],
  "src/components/conta/cartao-dados-nas-lojas.tsx": [
    "caf7488e",
    "o título do cartão é citado na política de privacidade: mudam juntos",
  ],
  "src/components/marketing/app-promo-section.tsx": ["1b174429", APLICATIVOS],
  "src/lib/conteudo/faq-publico.ts": ["b79ab0bd", APLICATIVOS],
  "src/lib/sofia/hora-do-modelo.ts": ["534faca6", MODELO],
  "src/lib/sofia/sofia-apresentacao.ts": ["95584d3f", MODELO],
  "src/lib/sofia/sofia-barber.server.ts": ["0a176d6a", MODELO],
  "src/lib/sofia/sofia-sales-hints.server.ts": ["c123abf4", MODELO],
  "src/routes/api/sofia/chat.ts": ["26ec0dac", MODELO],
  "src/data/planos.ts": ["20cfd003", INTERNO],
  "src/lib/atendimento/whatsapp-hub.server.ts": ["0922f721", INTERNO],
  "src/lib/financeiro/receivables.functions.ts": ["a9165272", INTERNO],
  "src/lib/marketplace/marketplace.functions.ts": ["5c5e71d8", INTERNO],
  "src/lib/realtime/erro-permanente.ts": ["20f68384", INTERNO],
};

const LOJA = /(?<![\p{L}\w./_-])lojas?(?![\p{L}\w_/-])/iu;
const REGISTRO = /^(logger|console)\./;

/** Textos com "loja" que alguém pode ler: frase, texto de JSX ou a palavra sozinha com maiúscula; registro não conta. */
function textosComLoja(arquivo: string, codigo: string): string[] {
  if (!/loja/i.test(codigo)) return [];
  const achados: string[] = [];
  const visitar = (no: ts.Node) => {
    if (ts.isCallExpression(no) && REGISTRO.test(no.expression.getText())) return;
    const texto =
      ts.isJsxText(no) ||
      ts.isStringLiteralLike(no) ||
      ts.isTemplateHead(no) ||
      ts.isTemplateMiddle(no) ||
      ts.isTemplateTail(no)
        ? no.text.trim()
        : "";
    if (LOJA.test(texto) && (ts.isJsxText(no) || /\s/.test(texto) || /^Lojas?\P{L}*$/u.test(texto)))
      achados.push(texto.replace(/\s+/g, " "));
    ts.forEachChild(no, visitar);
  };
  visitar(ts.createSourceFile(arquivo, codigo, ts.ScriptTarget.Latest, true));
  return achados;
}

const marcaDe = (textos: string[]) =>
  textos.length ? createHash("sha256").update(textos.join("\n")).digest("hex").slice(0, 8) : "";

describe('o que a pessoa lê diz "estabelecimento"', () => {
  it('nenhum texto do app diz "loja", fora das exceções com motivo', () => {
    const arquivos = readdirSync("src", { recursive: true, encoding: "utf8" })
      .map((f) => `src/${f.replaceAll("\\", "/")}`)
      .filter((f) => /\.tsx?$/.test(f));
    const reprovados = arquivos.flatMap((f) => {
      const textos = textosComLoja(f, readFileSync(f, "utf8"));
      const marca = marcaDe(textos);
      return marca === (EXCECOES[f]?.[0] ?? "") ? [] : [{ arquivo: f, marca, textos }];
    });
    expect(reprovados).toEqual([]);
    expect(Object.keys(EXCECOES).filter((f) => !arquivos.includes(f))).toEqual([]);
  }, 60_000);

  it("a própria trava acha o que deve achar, e só isso", () => {
    const achar = (codigo: string) => textosComLoja("prova.tsx", codigo);
    expect(achar('toast.error("A loja mudou.")')).toHaveLength(1);
    expect(achar("const a = `Fechar a loja em ${dia}`")).toHaveLength(1);
    expect(achar("const a = <p>Lojas</p>")).toHaveLength(1);
    expect(achar('const a = <p aria-label="Escolha a loja" />')).toHaveLength(1);
    expect(achar('const nome = achado ?? "Loja"')).toHaveLength(1);
    expect(achar('toast.error("Loja!")')).toHaveLength(1);
    expect(achar('logger.warn("a loja não respondeu")')).toEqual([]);
    expect(achar('// a loja\nconst loja = { tipo: "lojas", rota: "/lojas/nova" }')).toEqual([]);
  });
});
