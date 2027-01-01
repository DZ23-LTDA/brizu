import path from "node:path";
import { describe, expect, it } from "vitest";
import { acharBotoesSemNome, ETIQUETAS_JULGADAS, varrerSrc } from "../support/botoes-so-com-icone";

const raiz = path.resolve(__dirname, "../..");

const PRAZO_DA_VARREDURA_MS = 30_000;

describe("botões e links só com ícone têm nome acessível", () => {
  // Varre o src inteiro com o compilador do TypeScript (só o parse, sem checagem de tipos):
  // sozinho leva de 2 a 4 s; com o brizu-unit ocupado passa dos 5 s do padrão.
  it(
    "nenhum botão ou link do src tem só o ícone e nenhum nome",
    () => {
      const sem = varrerSrc(raiz).map((b) => `${b.arquivo}:${b.linha} <${b.etiqueta}>`);
      expect(sem).toEqual([]);
    },
    PRAZO_DA_VARREDURA_MS,
  );

  describe("a varredura em si", () => {
    const comIcone = (corpo: string) =>
      `import { Trash2, Plus } from "lucide-react";\nexport const X = () => (${corpo});`;

    it("pega botão só com ícone, também dentro de condicional", () => {
      expect(acharBotoesSemNome("a.tsx", comIcone(`<Button><Trash2 /></Button>`))).toHaveLength(1);
      expect(
        acharBotoesSemNome("a.tsx", comIcone(`<button>{x ? <Trash2 /> : <Plus />}</button>`)),
      ).toHaveLength(1);
      expect(
        acharBotoesSemNome("a.tsx", comIcone(`<Button onClick={() => f()}><Plus /></Button>`)),
      ).toHaveLength(1);
    });

    it("pega o ícone com tag de fechamento, dentro de invólucro e com enfeite aria-hidden", () => {
      for (const corpo of [
        `<Button><Trash2></Trash2></Button>`,
        `<Button><span><Trash2 /></span></Button>`,
        `<Button><Trash2 /><span aria-hidden="true" /></Button>`,
        `<Button><Trash2 /><span aria-hidden>•</span></Button>`,
        `<Button><MeuIcon /></Button>`,
      ]) {
        expect(acharBotoesSemNome("a.tsx", comIcone(corpo)), corpo).toHaveLength(1);
      }
    });

    it("julga cada etiqueta da lista, inclusive depois do filtro que pula arquivo sem etiqueta", () => {
      for (const etiqueta of ETIQUETAS_JULGADAS) {
        expect(
          acharBotoesSemNome("a.tsx", comIcone(`<${etiqueta}><Plus /></${etiqueta}>`)),
          etiqueta,
        ).toHaveLength(1);
      }
    });

    it("julga a etiqueta com argumento de tipo e não confunde etiquetas de nome parecido", () => {
      expect(
        acharBotoesSemNome("a.tsx", comIcone(`<Button<string>><Plus /></Button>`)),
      ).toHaveLength(1);
      expect(acharBotoesSemNome("a.tsx", comIcone(`<aside><Plus /></aside>`))).toEqual([]);
    });

    it("pega link só com ícone", () => {
      expect(acharBotoesSemNome("a.tsx", comIcone(`<a href="/x"><Plus /></a>`))).toHaveLength(1);
    });

    it("aceita aria-label, title, aria-labelledby, texto, sr-only e expressão de texto", () => {
      for (const corpo of [
        `<Button aria-label="Excluir"><Trash2 /></Button>`,
        `<Button title="Excluir"><Trash2 /></Button>`,
        `<Button aria-labelledby="t"><Trash2 /></Button>`,
        `<Button><Trash2 /> Excluir</Button>`,
        `<Button><Trash2 /><span className="sr-only">Excluir</span></Button>`,
        `<Button>{rotulo}</Button>`,
        `<Button {...props}><Trash2 /></Button>`,
      ]) {
        expect(acharBotoesSemNome("a.tsx", comIcone(corpo)), corpo).toEqual([]);
      }
    });

    it("com asChild, o nome pode estar no Button ou no elemento filho", () => {
      expect(
        acharBotoesSemNome(
          "a.tsx",
          comIcone(`<Button asChild aria-label="Abrir"><a href="/x"><Plus /></a></Button>`),
        ),
      ).toEqual([]);
      expect(
        acharBotoesSemNome(
          "a.tsx",
          comIcone(`<Button asChild><a href="/x" aria-label="Abrir"><Plus /></a></Button>`),
        ),
      ).toEqual([]);
      expect(
        acharBotoesSemNome("a.tsx", comIcone(`<Button asChild><a href="/x"><Plus /></a></Button>`)),
      ).toHaveLength(1);
    });
  });
});
