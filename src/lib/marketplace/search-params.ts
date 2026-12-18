import { esquemaDeBusca, paginaOuUm, textoOuVazio } from "@/lib/comum/validar-busca";

/*
 * Busca do marketplace. Sem zod (G6 item 9, O4): este módulo entra no bundle
 * principal (validateSearch da home e de /sou-cliente). Mesmo contrato de antes:
 * texto ausente ou de outro tipo vira "", página inválida vira 1.
 */

const lerMarketplace = (b: Record<string, unknown>) => ({
  q: textoOuVazio(b.q),
  uf: textoOuVazio(b.uf),
  cidade: textoOuVazio(b.cidade),
});

export const marketplaceSearchSchema = esquemaDeBusca(lerMarketplace);

export const catalogSearchSchema = esquemaDeBusca((b) => ({
  ...lerMarketplace(b),
  bairro: textoOuVazio(b.bairro),
  servico: textoOuVazio(b.servico),
  disponibilidade: (b.disponibilidade === "sim" ? "sim" : "") as "" | "sim",
  pagina: paginaOuUm(b.pagina),
}));
