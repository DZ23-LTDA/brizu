import { supabase } from "@/integrations/supabase/client";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

/**
 * Cancelar um pacote vendido sem devolver o valor (migração 20261124003583). O banco decide quem pode e o que segura;
 * aqui a resposta dele vira frase.
 */

export const TEXTOS_DO_CANCELAMENTO = {
  soDona: "Só a dona ou a sócia cancela pacote pago.",
  motivo: "Escreva o motivo, com pelo menos 3 letras.",
};

const RECUSAS: Record<string, string> = {
  HORARIO_MARCADO:
    "Há horário marcado com este pacote. Conclua ou cancele na Agenda antes de cancelar o pacote.",
  JA_CANCELADO: "Este pacote já estava cancelado.",
  ESGOTADO: "As sessões deste pacote acabaram: não há o que cancelar.",
  MOTIVO_OBRIGATORIO: TEXTOS_DO_CANCELAMENTO.motivo,
};

/** Não cancelou = erro com a frase pronta, que o ConfirmarAcao mostra. */
export async function cancelarOPacote(pacoteId: string, motivo: string): Promise<void> {
  const escrito = motivo.trim();
  if (escrito.length < 3) throw new ErroComMensagemPronta(TEXTOS_DO_CANCELAMENTO.motivo);
  const { data, error } = await supabase.rpc("brizu_cancelar_pacote", {
    _client_package_id: pacoteId,
    _motivo: escrito,
  });
  if (error) {
    throw new ErroComMensagemPronta(
      error.message === "forbidden"
        ? "Seu acesso não permite cancelar este pacote."
        : mensagemDeErroParaTela(error, "Não foi possível cancelar o pacote. Tente de novo."),
    );
  }
  const r = data as { ok: boolean; code?: string };
  if (!r.ok) {
    throw new ErroComMensagemPronta(
      RECUSAS[r.code ?? ""] ?? "Não foi possível cancelar o pacote. Tente de novo.",
    );
  }
}

export type CancelamentoDoPacote = { em: string; por: string | null; motivo: string | null };

/** Os cancelados sem devolução, pelo id do pacote. Só a gestão lê. */
export async function lerCancelamentosDosPacotes(
  shopId: string,
): Promise<Map<string, CancelamentoDoPacote>> {
  const { data, error } = await supabase.rpc("brizu_cancelamentos_dos_pacotes", {
    _shop_id: shopId,
  });
  if (error) throw error;
  return new Map(
    data.map((c) => [
      c.client_package_id,
      { em: c.cancelado_em, por: c.cancelado_por, motivo: c.motivo },
    ]),
  );
}
