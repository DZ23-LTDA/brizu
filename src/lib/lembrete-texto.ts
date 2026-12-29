/**
 * Texto dos lembretes automáticos de 24 h e 2 h (G6, item 10): além do horário,
 * o cliente recebe como chegar (link do mapa da loja) e como remarcar.
 *
 * - Mapa: o mesmo link de rota da página pública (`contatosDaLoja`), pelas
 *   coordenadas da loja ou pelo endereço escrito; sem nenhum dos dois, a linha
 *   não aparece.
 * - Remarcar: quem tem conta no Brizu remarca ou cancela em "Próximos
 *   agendamentos" (/app, AppointmentActions), ou responde a mensagem (perto do
 *   horário a política da loja pode bloquear o app). Quem foi cadastrado pela
 *   loja sem conta não teria como entrar lá: recebe só "responda esta mensagem",
 *   e o lembrete sai do WhatsApp da própria loja, então a resposta chega a ela.
 */
import { noLugar } from "@/lib/atendimento/mensagens-whatsapp";
import { primeiroNome } from "@/lib/conta/saudacao";
import { contatosDaLoja } from "@/lib/loja/contato-loja";

export type LojaDoLembrete = {
  name?: string | null;
  address?: string | null;
  neighborhood?: string | null;
  city?: string | null;
  state?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

export function textoDoLembrete(entrada: {
  cliente: string | null | undefined;
  /** pode ser de quem usava o número antes (3278): sem nome, sem link e sem o app */
  aConferir?: boolean;
  loja: LojaDoLembrete | null | undefined;
  /** "amanhã" ou "em ~2h" */
  quando: string;
  /** data e hora já formatadas no fuso da loja */
  dataHora: string;
  /** o cliente tem conta ligada à ficha (clients.user_id ou auth_user_id) */
  temConta: boolean;
  /** origem do site (https://…), ou null se não estiver configurada */
  origem: string | null;
  /** link para ver, remarcar ou cancelar sem conta (criarLinkDoHorario) */
  linkDoHorario?: string | null;
  /** ainda não confirmou que vai: o lembrete pede a resposta */
  pedirConfirmacao?: boolean;
  /** linha de "Agendar de novo" (linhaDeAgendarDeNovo), quando houver */
  deNovo?: string | null;
  /** R61: o primeiro nome de quem vai ser atendido, quando não é o dono da ficha (atendidoNoAviso) */
  atendido?: string | null;
}): string {
  // só o primeiro nome: o número pode ter mudado de dono sem ninguém saber
  const cliente = entrada.aConferir ? null : primeiroNome(entrada.cliente);
  const atendido = entrada.aConferir ? null : entrada.atendido;
  const origem = entrada.origem?.replace(/\/+$/, "") || null;
  // dois horários no mesmo dia (a mãe e o filho): cada lembrete diz de quem é
  const quem = atendido ? `${atendido} tem` : "você tem";
  const linhas = [
    `${cliente ? `Olá ${cliente}!` : "Olá!"} Lembrete: ${quem} horário ${noLugar(entrada.loja?.name)} ${entrada.quando} (${entrada.dataHora}).`,
  ];
  // a conferir, o "1" não diz quem respondeu: a resposta vai para a equipe
  if (entrada.pedirConfirmacao && !entrada.aConferir)
    linhas.push("Responda 1 para confirmar que vai.");
  const rota = entrada.loja ? contatosDaLoja(entrada.loja).rota : null;
  if (rota) linhas.push(`Como chegar: ${rota}`);
  // perto do horário a política da loja pode não deixar remarcar (a tela manda
  // falar com a loja): por isso responder a mensagem vale sempre
  if (entrada.aConferir) {
    linhas.push("Para confirmar, remarcar ou cancelar, responda esta mensagem.");
  } else if (entrada.linkDoHorario) {
    linhas.push(
      `Ver, remarcar ou cancelar ${atendido ? `o horário de ${atendido}` : "seu horário"}: ${entrada.linkDoHorario}`,
    );
    linhas.push(
      entrada.temConta && origem
        ? `Pelo app: ${origem}/app, ou responda esta mensagem.`
        : "Ou responda esta mensagem.",
    );
  } else {
    linhas.push(
      entrada.temConta && origem
        ? `Precisa remarcar ou cancelar? Pelo app: ${origem}/app, ou responda esta mensagem.`
        : "Precisa remarcar ou cancelar? Responda esta mensagem.",
    );
  }
  if (entrada.deNovo && !entrada.aConferir) linhas.push(entrada.deNovo);
  linhas.push("Te esperamos!");
  return linhas.join("\n");
}
