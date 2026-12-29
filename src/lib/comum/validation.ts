import { z } from "zod";
import { MENSAGEM_TELEFONE_INVALIDO, telefoneNacional } from "@/lib/comum/phone";
import { apelidoValido, normalizarApelido } from "@/lib/comum/apelido";
import { senhaNova } from "@/lib/conta/senha-nova";
import {
  DECLARACAO_DO_RESPONSAVEL,
  type DeclaracaoDoResponsavel,
} from "@/lib/atendimento/declaracao-do-responsavel";

export const signupSchema = z.object({
  shopName: z.string().trim().min(2, "Informe o nome da empresa").max(80),
  contactName: z.string().trim().min(2, "Informe seu nome").max(80),
  phone: z.string().trim().min(10, "Telefone inválido").max(20),
  email: z.string().trim().email("E-mail inválido").max(160),
  password: senhaNova,
});

export const loginSchema = z.object({
  email: z.string().trim().email("E-mail inválido"),
  password: z.string().min(6, "Senha inválida"),
});
export type LoginInput = z.infer<typeof loginSchema>;
/** A tela de login no modo "criar conta". */
export const cadastroNoLoginSchema = loginSchema.extend({ password: senhaNova });

export const MENSAGEM_ATENDIDO_VAZIO = "Informe o nome de quem será atendido.";
export const MENSAGEM_ATENDIDO_INVALIDO =
  "Use só letras, de 2 a 40, sem números nem pontos (espaço, hífen e apóstrofo valem).";
export const MENSAGEM_DECLARACAO = "Marque a confirmação para agendar para outra pessoa.";
export const MENSAGEM_DECLARACAO_MUDOU =
  "O texto da confirmação mudou. Leia de novo e marque para agendar para outra pessoa.";

/**
 * Dados do passo final do /agendar. R61: "para outra pessoa" pede o nome de quem
 * será atendido, na regra do banco (src/lib/comum/apelido.ts); a declaração do
 * responsável só é exigida quando a dona a definir com caixa de marcar.
 */
/** D1: depois de uma reserva, o novo agendamento não supõe "para mim": a pessoa escolhe. */
export const MENSAGEM_PARA_QUEM = "Diga para quem é este horário.";

export function criarBookingClientSchema(opcoes: {
  exigeDeclaracao: boolean;
  /** D1: "Para mim" ou "Para outra pessoa" precisa ser escolhido (nenhum vem marcado) */
  exigeParaQuem?: boolean;
}) {
  return z
    .object({
      name: z.string().trim().min(2, "Informe seu nome").max(80),
      // F23 (20261124002390): só telefone do Brasil com DDD, a mesma regra do banco
      phone: z
        .string()
        .trim()
        .max(20)
        .refine((v) => telefoneNacional(v) !== null, MENSAGEM_TELEFONE_INVALIDO),
      createAccount: z.boolean().optional(),
      email: z.string().trim().email("E-mail inválido").max(160).optional().or(z.literal("")),
      password: senhaNova.optional().or(z.literal("")),
      paymentMethod: z.enum(["CARD", "PIX", "LOCAL"]),
      paraOutraPessoa: z.boolean().optional(),
      atendidoNome: z.string().max(120).optional(),
      declaracaoAceita: z.boolean().optional(),
      // para a equipe ler no horário (003405); o banco repete o limite
      observacao: z.string().trim().max(280, "Use até 280 caracteres").optional(),
    })
    .refine((v) => !v.createAccount || (!!v.email && !!v.password), {
      message: "Preencha e-mail e senha.",
      path: ["password"],
    })
    .superRefine((v, ctx) => {
      if (opcoes.exigeParaQuem && v.paraOutraPessoa === undefined) {
        ctx.addIssue({ code: "custom", message: MENSAGEM_PARA_QUEM, path: ["paraOutraPessoa"] });
        return;
      }
      if (!v.paraOutraPessoa) return;
      const apelido = normalizarApelido(v.atendidoNome);
      if (apelido === null) {
        ctx.addIssue({ code: "custom", message: MENSAGEM_ATENDIDO_VAZIO, path: ["atendidoNome"] });
      } else if (!apelidoValido(apelido)) {
        ctx.addIssue({
          code: "custom",
          message: MENSAGEM_ATENDIDO_INVALIDO,
          path: ["atendidoNome"],
        });
      }
      // a caixa só aparece com o nome preenchido: sem nome, o erro é o do nome
      if (apelido !== null && opcoes.exigeDeclaracao && v.declaracaoAceita !== true) {
        ctx.addIssue({ code: "custom", message: MENSAGEM_DECLARACAO, path: ["declaracaoAceita"] });
      }
    });
}

export const bookingClientSchema = criarBookingClientSchema({
  exigeDeclaracao: DECLARACAO_DO_RESPONSAVEL.exigeConfirmacao,
});
export type BookingClientInput = z.infer<typeof bookingClientSchema>;

/** O nome de quem será atendido, como vai ao servidor; null quando o horário é para quem agenda. */
export function atendidoDoEnvio(v: Pick<BookingClientInput, "paraOutraPessoa" | "atendidoNome">) {
  return v.paraOutraPessoa ? normalizarApelido(v.atendidoNome) : null;
}

/**
 * A versão da declaração do responsável, como vai ao servidor: só quando o horário
 * é para outra pessoa e a caixa foi marcada (ou, sem caixa, o aviso foi mostrado);
 * null nos outros casos. `declaracao` é a do texto que a página mostra (a vigente,
 * ou a que o servidor mandou depois).
 */
export function declaracaoDoEnvio(
  v: Pick<BookingClientInput, "paraOutraPessoa" | "atendidoNome" | "declaracaoAceita">,
  declaracao: Pick<
    DeclaracaoDoResponsavel,
    "versao" | "exigeConfirmacao"
  > = DECLARACAO_DO_RESPONSAVEL,
) {
  if (atendidoDoEnvio(v) === null) return null;
  // com a caixa, só marcada; só com o aviso (sem caixa), a versão do aviso mostrado
  return !declaracao.exigeConfirmacao || v.declaracaoAceita === true ? declaracao.versao : null;
}

export const professionalSchema = z.object({
  name: z.string().trim().min(2).max(80),
  specialty: z.string().trim().max(80).optional().or(z.literal("")),
  commission_pct: z.number().min(0).max(100),
  active: z.boolean(),
  /**
   * Acesso ao sistema é OPCIONAL: um profissional pode existir sem login DZ23.
   * Vazio = "profissional sem acesso ao sistema". Nenhum usuário ou membership
   * é criado automaticamente a partir deste formulário.
   */
  user_id: z.string().uuid("Informe um ID de usuário válido").optional().or(z.literal("")),
});
export type ProfessionalInput = z.infer<typeof professionalSchema>;

export const serviceSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    category: z.string().trim().max(60).optional().or(z.literal("")),
    price: z
      .number("Informe o preço (use 0 se o serviço for gratuito).")
      .min(0, "O preço não pode ser negativo."),
    preco_tipo: z.enum(["fixo", "a_partir_de", "a_combinar"]),
    duration_minutes: z.number().int().min(5).max(480),
    commission_pct: z.number().min(0).max(100).optional(),
    // em quantos dias a pessoa costuma voltar; vazio = sem retorno sugerido (3484)
    return_after_days: z
      .number({ error: "Use um número de dias." })
      .int("Use um número inteiro de dias.")
      .min(1, "Use de 1 a 365 dias.")
      .max(365, "Use de 1 a 365 dias.")
      .nullish(),
    active: z.boolean(),
    public_visible: z.boolean(),
  })
  .refine((s) => s.preco_tipo !== "a_partir_de" || s.price > 0, {
    path: ["price"],
    message: "Informe o menor preço, ou escolha “A combinar”.",
  });
export type ServiceInput = z.infer<typeof serviceSchema>;
