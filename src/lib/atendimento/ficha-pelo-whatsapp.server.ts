import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { soDigitos } from "@/lib/comum/phone";

/**
 * Ficha da loja para um remetente do WhatsApp, a regra num lugar só (F23,
 * migração 20261124002390; entrada do WhatsApp e Sofia). Quem decide é o banco
 * (public.brizu_ficha_pelo_whatsapp, só service_role):
 *   - só "55" + número do Brasil vira ficha (o remetente vem com o DDI);
 *   - a ficha valendo, pela forma canônica (fora das marcadas para conciliação);
 *   - nada quando o número é ambíguo com uma ficha estrangeira de mesmos
 *     dígitos (conversa antiga com 55 posto por tamanho): fica para a equipe.
 * `podeCriar` só quando o número é do Brasil e não há ficha nem ambiguidade;
 * `ambiguo` avisa quem já tinha um vínculo antigo para descartá-lo.
 * O motivo de não achar fica registrado sem o número (só os 4 últimos dígitos).
 */
type FichaDoWhatsApp = {
  ficha: { id: string; name: string } | null;
  nacional: string | null;
  podeCriar: boolean;
  ambiguo: boolean;
  erro: string | null;
};

export const MOTIVO_AMBIGUO = "ambiguo_com_ficha_estrangeira";

/**
 * Resposta ao cliente quando o atendimento vai para a equipe (número ambíguo):
 * neutra, sem dizer que existe outra ficha (privacidade; decisão do
 * orquestrador, 2026-12-10).
 */
export const MENSAGEM_ENCAMINHADO_PARA_EQUIPE =
  "Vou passar seu atendimento para a equipe do estabelecimento, que te responde por aqui em breve.";

/** Resposta quando nem o encaminhamento pôde ser gravado: não promete nada. */
export const MENSAGEM_TENTE_DE_NOVO =
  "Não consegui concluir seu pedido agora. Pode tentar de novo em alguns minutos?";

export const MOTIVO_LOJA_SOMENTE_LEITURA = "loja_somente_leitura";

/**
 * Resposta ao cliente quando a loja está somente leitura (F26, etapa 5,
 * 20261124002450): neutra, sem plano, pagamento ou assinatura (privacidade da
 * dona). Não promete que a equipe responde, então vale mesmo se o
 * encaminhamento falhar.
 */
export const MENSAGEM_LOJA_SEM_AGENDAMENTO =
  "No momento o estabelecimento não está recebendo agendamentos por aqui. Fale direto com o estabelecimento.";

export async function fichaPeloWhatsApp(
  shopId: string,
  telefone: string | null | undefined,
): Promise<FichaDoWhatsApp> {
  let data: unknown = null;
  let erro: string | null = null;
  try {
    const resposta = await supabaseAdmin
      .rpc("brizu_ficha_pelo_whatsapp", { _shop_id: shopId, _telefone: telefone ?? "" })
      .maybeSingle();
    data = resposta.data;
    erro = resposta.error?.message ?? null;
  } catch (e) {
    // queda da rede ou prazo esgotado: falha fechada, como erro do banco
    erro = e instanceof Error ? e.message : "falha_na_consulta";
  }
  if (erro || !data) {
    return {
      ficha: null,
      nacional: null,
      podeCriar: false,
      ambiguo: false,
      erro: erro ?? "sem_resposta",
    };
  }
  const linha = data as {
    client_id: string | null;
    client_name: string | null;
    nacional: string | null;
    motivo: string | null;
  };
  if (linha.client_id) {
    return {
      ficha: { id: linha.client_id, name: linha.client_name ?? "" },
      nacional: linha.nacional,
      podeCriar: false,
      ambiguo: false,
      erro: null,
    };
  }
  if (linha.motivo && linha.motivo !== "sem_ficha") {
    logger.info("[ficha-pelo-whatsapp] sem ficha", {
      shopId,
      motivo: linha.motivo,
      final: soDigitos(telefone).slice(-4),
    });
  }
  return {
    ficha: null,
    nacional: linha.nacional,
    podeCriar: linha.motivo === "sem_ficha" && !!linha.nacional,
    ambiguo: linha.motivo === MOTIVO_AMBIGUO,
    erro: null,
  };
}

/**
 * Vínculo conversa → ficha que já existia (gravado automaticamente pela entrada
 * do WhatsApp ou pela Sofia antes da regra, por exemplo numa conversa com 55
 * posto por tamanho): se o número é ambíguo com uma ficha estrangeira de mesmos
 * dígitos, o vínculo sai, na conversa e para quem chamou. Se o número resolve
 * para outra ficha ou para nenhuma, o vínculo não vale neste turno, mas fica
 * gravado. Não há vínculo feito à mão pela equipe: a conversa só ganha
 * client_id pela entrada e pela Sofia (decisão do orquestrador, 2026-12-10).
 * Devolve o client_id que vale (null quando o vínculo saiu).
 */
export async function vinculoQueVale(
  shopId: string,
  conversaId: string,
  telefone: string | null | undefined,
  clientId: string | null,
): Promise<string | null> {
  if (!clientId) return null;
  const achada = await fichaPeloWhatsApp(shopId, telefone);
  // na dúvida, falha fechada (decisão do orquestrador, 2026-12-10): sem a
  // conferência (erro, prazo, resposta vazia) o turno segue SEM ficha; o
  // vínculo fica na conversa (não se apaga por indisponibilidade)
  if (achada.erro) {
    logger.info("[ficha-pelo-whatsapp] vínculo não conferido, turno sem ficha", {
      shopId,
      conversaId,
      motivo: "revalidacao_falhou",
      final: soDigitos(telefone).slice(-4),
    });
    return null;
  }
  // o vínculo só vale se o número ainda resolve para a MESMA ficha
  if (achada.ficha?.id === clientId) return clientId;
  if (!achada.ambiguo) {
    // resolve para outra ficha, ou para nenhuma (a ficha antiga entrou em
    // conciliação, mudou de número...): vínculo não confirmado. O turno segue
    // sem ficha e o vínculo fica gravado (decisão do orquestrador, 2026-12-11)
    logger.info("[ficha-pelo-whatsapp] vínculo não confirmado, turno sem ficha", {
      shopId,
      conversaId,
      motivo: achada.ficha ? "resolve_outra_ficha" : "resolve_nenhuma_ficha",
      final: soDigitos(telefone).slice(-4),
    });
    return null;
  }
  // o turno segue sem ficha de qualquer jeito; o log só diz "descartado" se o
  // banco gravou (F23, rodadas 5 a 8)
  let erroAoDescartar: string | null = null;
  try {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_conversations")
      .update({ client_id: null })
      .eq("id", conversaId)
      .eq("shop_id", shopId)
      // só se a conversa ainda aponta para a ficha conferida: outro caminho
      // pode ter gravado um vínculo novo entre a leitura e este update
      .eq("client_id", clientId)
      .select("id");
    if (error) erroAoDescartar = error.message;
    else if (!data || data.length === 0) erroAoDescartar = "nenhuma conversa atualizada";
  } catch (e) {
    erroAoDescartar = e instanceof Error ? e.message : String(e);
  }
  if (erroAoDescartar) {
    logger.error("[ficha-pelo-whatsapp] vínculo ambíguo NÃO descartado, turno sem ficha", {
      shopId,
      conversaId,
      motivo: MOTIVO_AMBIGUO,
      final: soDigitos(telefone).slice(-4),
      erro: erroAoDescartar,
    });
    return null;
  }
  logger.info("[ficha-pelo-whatsapp] vínculo antigo descartado", {
    shopId,
    conversaId,
    motivo: MOTIVO_AMBIGUO,
    final: soDigitos(telefone).slice(-4),
  });
  return null;
}

/**
 * Número ambíguo na hora de agendar pela Sofia: não cria ficha nem agenda; a
 * conversa vai para o atendimento humano (Atendimento) e o cliente recebe
 * MENSAGEM_ENCAMINHADO_PARA_EQUIPE. É o mesmo desfecho de
 * book_appointment_whatsapp ("telefone_ambiguo") no conector. Também serve à
 * loja somente leitura (motivo MOTIVO_LOJA_SOMENTE_LEITURA), que só muda o log.
 */
export async function encaminharParaEquipe(
  shopId: string,
  conversaId: string,
  motivo: string = MOTIVO_AMBIGUO,
): Promise<boolean> {
  // só conta como encaminhado se a linha da conversa voltou marcada: erro,
  // queda da rede ou zero linhas (conversa apagada, de outra loja) = false
  let marcou = false;
  try {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_conversations")
      .update({ human_requested: true, human_requested_at: new Date().toISOString() })
      .eq("id", conversaId)
      .eq("shop_id", shopId)
      .select("human_requested")
      .maybeSingle();
    marcou = !error && (data as { human_requested?: boolean } | null)?.human_requested === true;
  } catch {
    marcou = false;
  }
  logger.info("[ficha-pelo-whatsapp] atendimento passado para a equipe", {
    shopId,
    conversaId,
    motivo,
    marcou,
  });
  // sem a marca no Atendimento, quem chamou não promete a equipe
  return marcou;
}

/**
 * Como `encaminharParaEquipe`, mas diz se outra mensagem já tinha chamado a equipe: de duas ao mesmo
 * tempo, só uma recebe "marcou". A conferência e a marca são o mesmo comando no banco.
 */
export async function encaminharUmaVez(
  shopId: string,
  conversaId: string,
  motivo: string,
): Promise<"marcou" | "ja_estava" | "falhou"> {
  let desfecho: "marcou" | "ja_estava" | "falhou" = "falhou";
  try {
    const { data, error } = await supabaseAdmin
      .from("whatsapp_conversations")
      .update({ human_requested: true, human_requested_at: new Date().toISOString() })
      .eq("id", conversaId)
      .eq("shop_id", shopId)
      .eq("human_requested", false)
      .select("id")
      .maybeSingle();
    if (!error) desfecho = data ? "marcou" : "ja_estava";
  } catch {
    // fica "falhou": quem chamou não promete a equipe
  }
  logger.info("[ficha-pelo-whatsapp] atendimento passado para a equipe", {
    shopId,
    conversaId,
    motivo,
    desfecho,
  });
  return desfecho;
}
