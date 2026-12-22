import path from "node:path";
import { describe, expect, it } from "vitest";
import { acharBotoesSemNome, varrerSrc } from "../support/botoes-so-com-icone";

const raiz = path.resolve(__dirname, "../..");

describe("botões e links só com ícone têm nome acessível", () => {
  it("nenhum botão ou link do src tem só o ícone e nenhum nome", () => {
    const sem = varrerSrc(raiz).map((b) => `${b.arquivo}:${b.linha} <${b.etiqueta}>`);
    expect(sem).toEqual([]);
  });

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
