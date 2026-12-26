/**
 * Os ids das mensagens que o cliente citou (respondeu "em cima"), em qualquer nível do evento da
 * Evolution. São a única parte da citação que a fila da Sofia guarda: sem texto, nome nem telefone.
 *
 * public.brizu_sofia_proposta_consumir compara estes ids com os da proposta: um "sim" que cita
 * outra mensagem não confirma nada. Por isso nada some calado: id fora do formato, mensagem
 * citada sem id, ou evento fundo ou grande demais para ler inteiro, vira "invalido", que não
 * confere com id nenhum.
 */
const FORMATO_DO_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const INVALIDO = "invalido";
// uma citação comum está no 4º nível; o conteúdo vem de fora, então há teto
const NIVEIS = 20;
const OBJETOS = 2_000;
const CITADAS = 10;

export function citadasDoEvento(mensagem: unknown): Array<{ stanzaId: string }> {
  const ids = new Set<string>();
  const fila = [{ valor: mensagem, nivel: 0 }];
  for (let i = 0; i < fila.length; i++) {
    const { valor, nivel } = fila[i]!;
    if (!valor || typeof valor !== "object") continue;
    if (nivel > NIVEIS || i >= OBJETOS || ids.size >= CITADAS) {
      ids.add(INVALIDO);
      break;
    }
    const { stanzaId, quotedMessage } = valor as { stanzaId?: unknown; quotedMessage?: unknown };
    if (stanzaId != null || quotedMessage != null)
      ids.add(typeof stanzaId === "string" && FORMATO_DO_ID.test(stanzaId) ? stanzaId : INVALIDO);
    for (const filho of Object.values(valor))
      if (filho && typeof filho === "object") fila.push({ valor: filho, nivel: nivel + 1 });
  }
  return [...ids].map((stanzaId) => ({ stanzaId }));
}
