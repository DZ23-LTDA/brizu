/**
 * "Sim" do cliente no WhatsApp (R64): esta mensagem é SÓ uma confirmação?
 *
 * Quem decide é esta lista, e não o modelo de IA. Qualquer palavra fora dela
 * ("sim, mas às 15h", "pode ser", "sim?") não confirma nada: a conversa segue com
 * a Sofia, que propõe de novo. Se a confirmação vale para a proposta aberta
 * (última pergunta, prazo, conversa) quem diz é o banco, em
 * brizu_sofia_proposta_consumir.
 */

/** Vale para tudo, inclusive cancelar. */
const EXPLICITAS = ["sim", "confirmo"];
/** Só para marcar e remarcar: um "ok" solto não desmarca ninguém. */
const PARA_MARCAR = [
  "confirmado",
  "pode marcar",
  "pode agendar",
  "pode remarcar",
  "pode confirmar",
  "ok",
  "isso",
  "isso mesmo",
  "beleza",
  "pode",
  "👍",
];
const PARA_CANCELAR = ["pode cancelar"];
/** Acompanham a confirmação sem mudar o pedido. */
const CORTESIAS = ["por favor", "obrigado", "obrigada"];

function limpar(texto: string): string {
  return (
    texto
      .replace(/^🎙️\s*/u, "")
      // tom de pele e seletor de variação do 👍
      .replace(/[\p{Emoji_Modifier}\u{FE0F}]/gu, "")
      .replace(/👍+/gu, " 👍 ")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[.,!\s]+/g, " ")
      .trim()
  );
}

/** O texto inteiro é formado por estas frases, com pelo menos uma que confirma? */
function soTem(texto: string, frases: readonly string[]): boolean {
  const todas = [...frases, ...CORTESIAS].sort((a, b) => b.length - a.length);
  let resto = texto;
  let confirmou = false;
  while (resto) {
    const frase = todas.find((f) => resto === f || resto.startsWith(`${f} `));
    if (!frase) return false;
    confirmou ||= frases.includes(frase);
    resto = resto.slice(frase.length).trimStart();
  }
  return confirmou;
}

/** Para que ações esta mensagem, sozinha, vale como confirmação. */
export function oQueConfirma(texto: string | null | undefined): {
  marcar: boolean;
  cancelar: boolean;
} {
  const limpo = limpar(texto ?? "");
  return {
    marcar: soTem(limpo, [...EXPLICITAS, ...PARA_MARCAR]),
    cancelar: soTem(limpo, [...EXPLICITAS, ...PARA_CANCELAR]),
  };
}
