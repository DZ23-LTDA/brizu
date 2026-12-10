// Configuração do Lighthouse usada por medir-lcp.mjs: além das métricas, guarda
// o texto visível da MESMA navegação medida, para o coletor descartar a amostra
// que mediu uma tela de erro ou de carregamento.
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// o Lighthouse é instalado fora do projeto: carregado a partir do próprio CLI
const nucleo = join(dirname(process.env.LIGHTHOUSE_CLI), "..", "core", "index.js");
const { Audit, Gatherer } = await import(pathToFileURL(nucleo).href);

class ConteudoDaPagina extends Gatherer {
  meta = { supportedModes: ["navigation"] };

  getArtifact(passo) {
    return passo.driver.executionContext.evaluate(() => document.body?.innerText ?? "", {
      args: [],
    });
  }
}

class TextoVisivel extends Audit {
  static get meta() {
    return {
      id: "texto-visivel",
      title: "Texto visível na página medida",
      description: "Texto usado para conferir que a página carregou.",
      scoreDisplayMode: Audit.SCORING_MODES.INFORMATIVE,
      requiredArtifacts: ["ConteudoDaPagina"],
    };
  }

  static audit(artefatos) {
    return {
      score: 1,
      details: { type: "debugdata", texto: artefatos.ConteudoDaPagina.slice(0, 20_000) },
    };
  }
}

export default {
  extends: "lighthouse:default",
  artifacts: [{ id: "ConteudoDaPagina", gatherer: { implementation: ConteudoDaPagina } }],
  audits: [{ implementation: TextoVisivel }],
  categories: {
    conteudo: { title: "Conteúdo", auditRefs: [{ id: "texto-visivel", weight: 0 }] },
  },
};
