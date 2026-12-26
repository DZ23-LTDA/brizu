/**
 * R62: cada ramo lê e ouve as palavras dele. Percorre os 15 ramos; a palavra própria de um ramo não aparece no
 * texto de outro, e o nome do estabelecimento sai como foi cadastrado.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { RAMO_IDS, vocabularioDaEmpresa } from "@/lib/loja/ramos";
import { textoBaseDaSofia } from "@/lib/sofia/sofia-texto-base";
import { RAMOS_SEM_PALAVRA, palavrasDeOutroRamo } from "../support/palavras-dos-ramos";

const DADOS = {
  SHOP_NAME: "Studio X",
  SERVICES: "(serviços)",
  PROFESSIONALS: "(profissionais)",
  HOURS: "(horário)",
  AGENDA_SNAPSHOT: "(agenda)",
  SHOP_INFO: "(sobre)",
  TODAY: "02/12/2026",
  TODAY_WEEKDAY: "quarta-feira",
  NOW: "02/12/2026 10:00",
};
const FUSO = "America/Manaus";

describe("palavras do ramo", () => {
  it("todo ramo tem palavra na lista de conferência", () => {
    expect(RAMOS_SEM_PALAVRA).toEqual([]);
  });

  it("o lugar e a pessoa de cada ramo", () => {
    expect(
      Object.fromEntries(
        RAMO_IDS.map((id) => {
          const { lugar, pessoa } = vocabularioDaEmpresa([id]);
          return [id, `${lugar}, ${pessoa}`];
        }),
      ),
    ).toEqual({
      barbearia: "a barbearia, cliente",
      salao: "o salão, cliente",
      nails: "o espaço, cliente",
      cilios: "o estúdio, cliente",
      estetica: "o espaço, cliente",
      tattoo: "o estúdio, cliente",
      massagem: "o espaço, cliente",
      maquiagem: "o estúdio, cliente",
      depilacao: "o espaço, cliente",
      micro: "o estúdio, cliente",
      clinica: "a clínica, paciente",
      podologia: "o consultório, paciente",
      bronze: "o espaço, cliente",
      academia: "a academia, aluno",
      holistico: "o espaço, cliente",
    });
  });

  it("mais de um ramo: a palavra que serve a todos, ou a neutra", () => {
    const neutro = { lugar: "o estabelecimento", pessoa: "cliente" };
    expect(vocabularioDaEmpresa(["barbearia", "salao"])).toEqual(neutro);
    expect(vocabularioDaEmpresa(["cilios", "micro"])).toEqual({
      lugar: "o estúdio",
      pessoa: "cliente",
    });
    expect(vocabularioDaEmpresa(["clinica", "podologia"])).toEqual({
      ...neutro,
      pessoa: "paciente",
    });
    expect(vocabularioDaEmpresa(["clinica", "salao"])).toEqual(neutro);
    for (const vazio of [null, undefined, [], ["padaria"]])
      expect(vocabularioDaEmpresa(vazio)).toEqual(neutro);
  });
});

describe("texto da Sofia", () => {
  it.each(RAMO_IDS)("%s: só palavras dele, e nenhuma marca sobra", (id) => {
    const texto = textoBaseDaSofia(null, [id], FUSO, DADOS);
    const { lugar, pessoa } = vocabularioDaEmpresa([id]);
    expect(palavrasDeOutroRamo(texto, [id])).toEqual([]);
    expect(texto).toContain(`Sobre ${lugar}:`);
    expect(texto).toContain(`diga "${lugar}"; de quem é atendido, "${pessoa}"`);
    expect(texto).toContain(`Fuso: ${FUSO}.`);
    expect(texto).not.toMatch(/\{[A-Z_]+\}/);
  });

  it.each(RAMO_IDS)("%s: o nome sai como foi cadastrado, mesmo com palavra de outro ramo", (id) => {
    for (const nome of [
      "Barbearia do Zé",
      "BARBEARIA & Salão da Ana",
      "Espaço Clínica Navalha",
      "O estabelecimento",
      "Sobre a barbearia:",
      "America/Sao_Paulo Hair",
      "$& $1 {LUGAR}",
    ]) {
      const texto = textoBaseDaSofia(null, [id], FUSO, { ...DADOS, SHOP_NAME: nome });
      expect(texto).toContain(`Você é a Sofia, recepcionista de ${nome}. Fala`);
    }
  });

  it("serviço, profissional e endereço também não são trocados", () => {
    const texto = textoBaseDaSofia(null, ["salao"], FUSO, {
      ...DADOS,
      SERVICES: "Barba na barbearia {HOURS}",
      PROFESSIONALS: "Barbearia Ramos",
      SHOP_INFO: "Rua da Barbearia, 10",
    });
    for (const dado of ["Barba na barbearia {HOURS}", "Barbearia Ramos", "Rua da Barbearia, 10"])
      expect(texto).toContain(dado);
  });

  it("texto personalizado: troca só o título antigo; o que foi escrito de propósito fica", () => {
    const proprio =
      "Atende na {SHOP_NAME}, a barbearia do bairro.\nSobre a barbearia:\n{SHOP_INFO}\nSobre a barbearia:";
    expect(
      textoBaseDaSofia(proprio, ["salao"], FUSO, { ...DADOS, SHOP_NAME: "Barbearia do Zé" }),
    ).toBe(
      "Atende na Barbearia do Zé, a barbearia do bairro.\nSobre o salão:\n(sobre)\nSobre o salão:",
    );
  });
});

describe("promessa que o estabelecimento não fez", () => {
  it("nenhum texto do sistema traz desconto em número", () => {
    const raiz = join(__dirname, "../../src");
    const arquivos = readdirSync(raiz, { recursive: true, encoding: "utf8" }).filter((a) =>
      /\.tsx?$/.test(a),
    );
    expect(arquivos.length).toBeGreaterThan(500);
    const promessas = arquivos.filter((a) =>
      /\d ?% ?(off\b|de desconto)|desconto de (R\$ ?)?\d|R\$ ?[\d.,]+ de desconto/i.test(
        readFileSync(join(raiz, a), "utf8"),
      ),
    );
    expect(promessas).toEqual([]);
  });
});
