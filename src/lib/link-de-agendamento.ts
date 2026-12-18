/**
 * "Agendar de novo" (F27-1): o link abre o /agendar já com serviço e
 * profissional escolhidos, parando na data. Os ids da URL são só um pedido: a
 * rota confere os dois contra o que a loja oferece hoje antes de usar.
 */

export type EscolhaDoLink = { servico: string; profissional: string };

/**
 * Lê `?servico=&profissional=`. Null = o endereço não pede nada. Pedido pela
 * metade volta com o campo vazio: a rota o descarta e começa do zero.
 */
export function lerEscolhaDoLink(busca: string): EscolhaDoLink | null {
  const parametros = new URLSearchParams(busca);
  const servico = parametros.get("servico");
  const profissional = parametros.get("profissional");
  if (servico === null && profissional === null) return null;
  return { servico: servico ?? "", profissional: profissional ?? "" };
}

/** Endereço pronto, ou null quando falta a loja, o serviço ou o profissional. */
export function linkDeAgendarDeNovo(entrada: {
  /** origem do site (https://…); vazio = caminho relativo, para links no próprio app */
  origem: string;
  slug: string | null | undefined;
  servicoId: string | null | undefined;
  profissionalId: string | null | undefined;
  /** link que segue por WhatsApp: a tela final oferece voltar para lá */
  via?: "whatsapp";
}): string | null {
  const { slug, servicoId, profissionalId, via } = entrada;
  if (!slug || !servicoId || !profissionalId) return null;
  const parametros = new URLSearchParams({ servico: servicoId, profissional: profissionalId });
  if (via) parametros.set("via", via);
  return `${entrada.origem.replace(/\/+$/, "")}/agendar/${encodeURIComponent(slug)}?${parametros}`;
}

/**
 * Linha das mensagens de confirmação e de lembrete, todas por WhatsApp (por
 * isso o `via`); null sem origem ou sem dados.
 */
export function linhaDeAgendarDeNovo(entrada: {
  origem: string | null;
  slug: string | null | undefined;
  servicoId: string | null | undefined;
  profissionalId: string | null | undefined;
}): string | null {
  if (!entrada.origem) return null;
  const link = linkDeAgendarDeNovo({ ...entrada, origem: entrada.origem, via: "whatsapp" });
  return link ? `Para marcar o mesmo de novo depois: ${link}` : null;
}
