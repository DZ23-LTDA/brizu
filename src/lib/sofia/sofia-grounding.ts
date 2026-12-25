type CatalogService = {
  name: string;
  price: number | string | null;
  preco_tipo?: string;
  /** o preço de cada profissional que faz o serviço */
  precos?: number[];
};

export function looksLikeServiceCatalogIntent(text: string): boolean {
  const normalized = text.toLocaleLowerCase("pt-BR").replace(/\s+/g, " ").trim();
  return [
    /quais (?:são os )?servi[cç]os/,
    /que servi[cç]os (?:voc[eê]s|vcs?) (?:t[eê]m|oferecem|fazem)/,
    /servi[cç]os (?:dispon[ií]veis|oferecidos|que (?:voc[eê]s|vcs?) (?:t[eê]m|fazem))/,
    /o que (?:voc[eê]s|vcs?) fazem/,
  ].some((pattern) => pattern.test(normalized));
}

function formatPrice({ price, preco_tipo, precos = [] }: CatalogService): string {
  if (preco_tipo === "a_combinar") return "valor a combinar";
  // como a vitrine: anuncia o menor preço de quem faz
  const number = precos.length ? Math.min(...precos) : Number(price);
  if (!Number.isFinite(number)) return "preço sob consulta";
  const valor = number.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: Number.isInteger(number) ? 0 : 2,
  });
  if (precos.some((p) => p !== number)) return `a partir de ${valor}, conforme o profissional`;
  return preco_tipo === "a_partir_de" ? `a partir de ${valor}` : valor;
}

export function buildGroundedServiceCatalogReply(services: CatalogService[]): string {
  if (services.length === 0) {
    return "Ainda não tenho o catálogo de serviços cadastrado aqui. Quer que eu chame um atendente?";
  }

  const list = services.map((service) => `${service.name} (${formatPrice(service)})`).join(", ");
  return `Temos ${list}.\n\nQual deles você quer agendar e pra qual dia?`;
}
