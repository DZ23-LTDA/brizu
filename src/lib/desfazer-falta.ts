import type { RespostaDesfazerFalta } from "@/lib/financeiro/revenue-protection.functions";

/** Tamanho mínimo do motivo (o banco exige o mesmo em brizu_desfazer_falta). */
export const MOTIVO_MINIMO_DESFAZER = 3;

/** Texto para cada resposta da função do banco (brizu_desfazer_falta). */
export function mensagemDoDesfazer(r: RespostaDesfazerFalta): { ok: boolean; texto: string } {
  if (r.ok) {
    if (r.ja_desfeita) return { ok: true, texto: "Esta falta já tinha sido desfeita." };
    const volta = r.status === "pending" ? "pendente" : "confirmado";
    return {
      ok: true,
      texto: `Falta desfeita. O atendimento voltou para ${volta} e a falta não será cobrada.`,
    };
  }
  switch (r.code) {
    case "MOTIVO_OBRIGATORIO":
      return { ok: false, texto: "Escreva o motivo para desfazer a falta." };
    case "NAO_ENCONTRADO":
      return {
        ok: false,
        texto: "Só a dona ou a gerência do estabelecimento pode desfazer uma falta.",
      };
    case "NAO_ESTA_EM_FALTA":
      return { ok: false, texto: "Este atendimento não está mais marcado como falta." };
    case "COBRANCA_EM_ANDAMENTO":
      return {
        ok: false,
        texto:
          "A cobrança desta falta está em andamento ou já foi feita. Se ela foi cobrada, o estorno é feito na Stripe, fora da agenda.",
      };
    case "HORARIO_OCUPADO":
      return {
        ok: false,
        texto: "O horário já foi ocupado por outro atendimento. Remarque antes de desfazer.",
      };
    case "STATUS_ANTERIOR_ENCERRADO":
      return {
        ok: false,
        texto:
          "Este atendimento já estava encerrado (cancelado ou concluído) quando foi marcado como falta. Ele não volta pela agenda: fale com a dona.",
      };
    case "ORIGEM_DESCONHECIDA":
      return {
        ok: false,
        texto:
          "Não se sabe o status deste atendimento antes da falta (registro antigo). Ele não volta pela agenda: fale com a dona.",
      };
    case "SEM_SESSAO":
      return { ok: false, texto: "Sua sessão expirou. Entre de novo para desfazer a falta." };
    default:
      return { ok: false, texto: "Não foi possível desfazer a falta." };
  }
}
