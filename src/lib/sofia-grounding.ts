export type CatalogService = {
  name: string;
  price: number | string | null;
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

function formatPrice(value: CatalogService["price"]): string {
  const number = Number(value);
  if (!Number.isFinite(number)) return "preço sob consulta";
  return number.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: Number.isInteger(number) ? 0 : 2,
  });
}

export function buildGroundedServiceCatalogReply(
  services: CatalogService[],
  // Brizu: tipo do lugar vindo do ramo principal ("barbearia", "salão", "academia"...)
  businessKind: string,
): string {
  if (services.length === 0) {
    return "Ainda não tenho o catálogo de serviços cadastrado aqui. Quer que eu chame um atendente?";
  }

  const list = services
    .map((service) => `${service.name} (${formatPrice(service.price)})`)
    .join(", ");
  const emoji = businessKind === "barbearia" ? "✂️" : "✨";
  return `Temos ${list} ${emoji}\n\nQual deles você quer agendar e pra qual dia?`;
}
