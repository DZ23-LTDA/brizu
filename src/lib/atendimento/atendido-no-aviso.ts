/**
 * R61 (20261124003165): quando o horário é de outra pessoa (appointments.atendido_nome),
 * os avisos e o painel dizem para quem é. Só o primeiro nome, só com letras (nada de
 * formatação do WhatsApp nem de texto colado no nome), até 20 letras.
 *
 * Não sai nome nenhum quando:
 * - o horário pode ser de quem usava o número antes (a conferir, 3278/3279);
 * - o primeiro nome é o mesmo do dono da ficha (é o próprio dono);
 * - o nome não tem letra (o telefone como nome, por exemplo).
 */

function primeiroNome(nome: string | null | undefined): string | null {
  const primeiro = (nome ?? "").match(/\p{L}+(?:['’-]\p{L}+)*/u)?.[0];
  if (!primeiro) return null;
  return primeiro.length > 20 ? `${primeiro.slice(0, 19)}…` : primeiro;
}

const semAcento = (texto: string) =>
  texto
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();

export function atendidoNoAviso(entrada: {
  atendido: string | null | undefined;
  /** o nome da ficha (quem agendou e recebe o aviso) */
  dono?: string | null;
  aConferir?: boolean;
}): string | null {
  if (entrada.aConferir) return null;
  const nome = primeiroNome(entrada.atendido);
  if (!nome) return null;
  const dono = primeiroNome(entrada.dono);
  return dono && semAcento(dono) === semAcento(nome) ? null : nome;
}
