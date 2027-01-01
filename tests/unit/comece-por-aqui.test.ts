import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { passosDoComeco, PERGUNTAS_DO_COMECO } from "@/lib/loja/comece-por-aqui";

const nada = { temClientes: false, temEquipe: false, temFoto: false, naVitrine: false };
const ids = (r: Parameters<typeof passosDoComeco>[0], f = nada) =>
  passosDoComeco(r, f).map((p) => p.id);

describe("ordem do Comece por aqui", () => {
  it("quem usa outro sistema vê primeiro a importação de clientes", () => {
    expect(ids({ agenda: "outro_sistema", problema: "faltas" })[0]).toBe("importar");
    expect(ids({ agenda: "caderno" })).not.toContain("importar");
  });

  it("mensagens demais leva primeiro ao link, que não depende do WhatsApp", () => {
    expect(ids({ problema: "mensagens" }).slice(0, 2)).toEqual(["link", "whatsapp"]);
  });

  it("nunca mais que 4, sem repetir", () => {
    const r = ids({ agenda: "outro_sistema", problema: "mensagens", pessoas: "de_2_a_5" });
    expect(r).toHaveLength(4);
    expect(new Set(r).size).toBe(4);
  });

  it("some o que já foi feito, e quem atende sozinho não vê equipe", () => {
    const tudo = { temClientes: true, temEquipe: true, temFoto: true, naVitrine: true };
    expect(ids({ agenda: "outro_sistema", problema: "poucos_clientes" }, tudo)).toEqual(["link"]);
    expect(ids({ pessoas: "so_eu" })).not.toContain("equipe");
  });

  it("os códigos são os mesmos que o banco aceita", () => {
    const sql = readFileSync(
      resolve(__dirname, "../../supabase/migrations/20261124003770_brizu_primeiras_respostas.sql"),
      "utf8",
    );
    for (const { chave, opcoes } of PERGUNTAS_DO_COMECO) {
      const lista = new RegExp(`_${chave} NOT IN \\(([^)]*)\\)`).exec(sql)?.[1];
      expect(lista?.match(/'([a-z0-9_]+)'/g)?.map((c) => c.slice(1, -1))).toEqual(
        opcoes.map(([valor]) => valor),
      );
    }
  });
});
