import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { pedirConfirmacao } from "@/lib/conta/pedir-confirmacao";

export type Canal =
  | "email"
  | "telefone"
  | "aparelhos"
  | "tela"
  | "socia"
  | "plataforma"
  | "email_saiu";

export type Candidata = {
  id: string;
  nome: string | null;
  email: string | null;
  telefone_final: string | null;
  criada_em: string;
  ultimo_uso: string | null;
  pelo_que_escreveu: boolean;
  lojas: string[];
  plataforma: boolean;
  sem_papel: boolean;
  /** guardada por número parado (20261124003378) */
  guardada: boolean;
  /** guardada, só com o número e sem uso desde então: não há quem avisar, e a segunda pessoa libera na hora */
  sem_espera: boolean;
  em_resgate: boolean;
  canais: Canal[];
};

export type Resgate = {
  id: string;
  estado: "pedido" | "em_espera" | "liberado" | "concluido" | "recusado" | "cancelado" | "vencido";
  informado: string;
  estabelecimento: string;
  email_novo: string;
  email_novo_ocupado: boolean;
  contato: string;
  criado_em: string;
  motivo: string | null;
  decidido_em: string | null;
  decidido_por: string | null;
  /** a segunda pessoa da super administração, quando há mais de uma */
  confirmado_por: string | null;
  confirmado_em: string | null;
  falta_segunda: boolean;
  fui_eu_que_aprovei: boolean;
  ha_outra_pessoa: boolean;
  libera_em: string | null;
  ninguem_avisado: boolean;
  link_enviado_em: string | null;
  link_expira: string | null;
  link_falhas: number;
  link_a_enviar: boolean;
  trava_ate: string | null;
  conta: string | null;
  avisos: { rodada: number; canal: Canal; estado: "pendente" | "enviado" | "falhou" }[];
  candidatas: Candidata[] | null;
};

export const ESTADOS: Record<Resgate["estado"], string> = {
  pedido: "A conferir",
  em_espera: "Em espera",
  liberado: "Esperando a pessoa criar a senha",
  concluido: "Concluído",
  recusado: "Recusado",
  cancelado: "Cancelado",
  vencido: "Vencido",
};

export const CANAIS: Record<Canal, string> = {
  email: "E-mail antigo",
  email_saiu: "Aviso final ao e-mail que saiu",
  telefone: "WhatsApp da conta",
  aparelhos: "Aparelhos da pessoa",
  tela: "Aviso dentro do app",
  socia: "Outra dona do estabelecimento",
  plataforma: "Super administração",
};

/** Toda função desta tela confere, no banco, o segundo fator e a entrada de até 15 minutos. */
export async function chamar<T>(
  pedido: PromiseLike<{ data: unknown; error: { message: string } | null }>,
): Promise<T> {
  const { data, error } = await pedido;
  if (error?.message.includes("LOGIN_RECENTE_NECESSARIO")) {
    pedirConfirmacao();
    throw new Error("Por segurança, entre de novo para continuar.");
  }
  if (error) throw new Error(mensagemDeErroParaTela(error));
  return data as T;
}

export type Conferido = { itens: string[]; motivo: string };
export const NADA_CONFERIDO: Conferido = { itens: [], motivo: "" };

/** O banco recusa aprovar com menos (20261124003445). */
export const MINIMO_DA_LISTA = 3;

export const conferenciaCompleta = (lista: string[], c: Conferido) =>
  lista.length >= MINIMO_DA_LISTA &&
  lista.every((i) => c.itens.includes(i)) &&
  c.motivo.trim().length >= 10;
