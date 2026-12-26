import { describe, expect, it, vi } from "vitest";
import type { DadosDaEscolha } from "@/lib/marketplace/escolha-de-cidade.functions";
import { carregarSouCliente, type BuscaDaRota } from "@/lib/marketplace/sou-cliente-carga";

const SEM_FILTRO: BuscaDaRota = {
  q: "",
  uf: "",
  cidade: "",
  bairro: "",
  servico: "",
  disponibilidade: "",
  data: "",
};
const ESCOLHA: DadosDaEscolha = {
  disponivel: true,
  atalhos: [{ uf: "SP", cidade: "São Paulo" }],
  estados: ["GO", "SP"],
  doEstado: [],
  comONome: [],
  paginas: [],
};
const lista = (lojas: number) => ({
  items: Array.from({ length: lojas }, (_, i) => ({ profile_id: `p${i}` })) as never[],
  tem_mais: false,
  proximo_cursor: null,
});

function montar(resultado = lista(3), escolha: DadosDaEscolha = ESCOLHA) {
  return {
    buscar: vi.fn().mockResolvedValue(resultado),
    escolher: vi.fn().mockResolvedValue(escolha),
  };
}

describe("/sou-cliente: a busca no catálogo só acontece com estado e cidade", () => {
  it.each([
    ["sem nada", {}],
    ["só termo", { q: "corte" }],
    ["só serviço e dia", { servico: "Barba", data: "2027-01-10" }],
    ["só bairro e agendamento online", { bairro: "Centro", disponibilidade: "sim" as const }],
    ["estado que não existe", { uf: "ZZ" }],
  ])("%s: pergunta onde, sem consultar o catálogo", async (_caso, parte) => {
    const deps = montar();
    const carga = await carregarSouCliente({ ...SEM_FILTRO, ...parte }, deps);
    expect(carga).toEqual({ tela: "escolha", motivo: "sem-lugar", escolha: ESCOLHA });
    expect(deps.buscar).not.toHaveBeenCalled();
    expect(deps.escolher).toHaveBeenCalledWith({});
  });

  it("só o estado: as cidades dele, sem consultar o catálogo", async () => {
    const deps = montar();
    const carga = await carregarSouCliente({ ...SEM_FILTRO, uf: "sp", q: "corte" }, deps);
    expect(carga).toMatchObject({ tela: "escolha", motivo: "estado" });
    expect(deps.buscar).not.toHaveBeenCalled();
    expect(deps.escolher).toHaveBeenCalledWith({ uf: "sp" });
  });

  it("estado + cidade: a lista, com a busca inteira", async () => {
    const deps = montar(lista(3));
    const busca = { ...SEM_FILTRO, uf: "SP", cidade: "Campinas", servico: "Corte" };
    expect(await carregarSouCliente(busca, deps)).toEqual({ tela: "lista", resultado: lista(3) });
    expect(deps.buscar).toHaveBeenCalledWith(busca);
    expect(deps.escolher).not.toHaveBeenCalled();
  });
});

describe("/sou-cliente: só a cidade, sem estado (links antigos e a busca da home)", () => {
  it("o nome existe em um estado só: vai direto, sem consultar o catálogo aqui", async () => {
    const deps = montar(lista(3), { ...ESCOLHA, comONome: [{ uf: "DF", cidade: "Brasília" }] });
    const carga = await carregarSouCliente({ ...SEM_FILTRO, cidade: "brasilia" }, deps);
    expect(carga).toEqual({ tela: "redirecionar", para: { uf: "DF", cidade: "Brasília" } });
    expect(deps.escolher).toHaveBeenCalledWith({ cidade: "brasilia" });
    expect(deps.buscar).not.toHaveBeenCalled();
  });

  it("o nome existe em mais de um estado, ou em nenhum: a tela pergunta", async () => {
    const duas = {
      ...ESCOLHA,
      comONome: [
        { uf: "GO", cidade: "Campinas" },
        { uf: "SP", cidade: "Campinas" },
      ],
    };
    for (const escolha of [duas, ESCOLHA]) {
      const deps = montar(lista(3), escolha);
      const carga = await carregarSouCliente({ ...SEM_FILTRO, cidade: "Campinas" }, deps);
      expect(carga).toEqual({ tela: "escolha", motivo: "qual-cidade", escolha });
      expect(deps.buscar).not.toHaveBeenCalled();
    }
  });

  it("estado inválido com cidade é tratado como só a cidade", async () => {
    const deps = montar(lista(3), { ...ESCOLHA, comONome: [{ uf: "SP", cidade: "Santos" }] });
    const carga = await carregarSouCliente({ ...SEM_FILTRO, uf: "ZZ", cidade: "Santos" }, deps);
    expect(carga).toEqual({ tela: "redirecionar", para: { uf: "SP", cidade: "Santos" } });
    expect(deps.buscar).not.toHaveBeenCalled();
  });
});

describe("/sou-cliente: cidade sem nenhum estabelecimento", () => {
  it("sem outro filtro: em vez da lista vazia, as cidades do mesmo estado", async () => {
    const doEstado = { ...ESCOLHA, doEstado: [{ uf: "SP", cidade: "Campinas" }] };
    const deps = montar(lista(0), doEstado);
    const carga = await carregarSouCliente({ ...SEM_FILTRO, uf: "SP", cidade: "Xis" }, deps);
    expect(carga).toEqual({ tela: "escolha", motivo: "cidade-vazia", escolha: doEstado });
    expect(deps.escolher).toHaveBeenCalledWith({ uf: "SP" });
  });

  it.each([
    ["termo", { q: "corte" }],
    ["bairro", { bairro: "Centro" }],
    ["serviço", { servico: "Barba" }],
    ["agendamento online", { disponibilidade: "sim" as const }],
    ["dia", { data: "2027-01-10" }],
  ])("com %s aplicado, lista vazia é só uma busca sem resultado", async (_caso, parte) => {
    const deps = montar(lista(0));
    const busca = { ...SEM_FILTRO, uf: "SP", cidade: "Campinas", ...parte };
    expect(await carregarSouCliente(busca, deps)).toEqual({ tela: "lista", resultado: lista(0) });
    expect(deps.escolher).not.toHaveBeenCalled();
  });
});
