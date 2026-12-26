/**
 * A vigia do teste de voz da Sofia (R64, V21). O teste grava uma fala fingida e a Sofia leva segundos para
 * responder; se um cliente escrever para o número nesse meio, a resposta do teste não pode sair para ele.
 */
import { logger } from "@/lib/infra/logger";
import type { ConferirPrazo, ReservarEnvio } from "@/lib/sofia/sofia-prazo";

type Admin = typeof import("@/integrations/supabase/client.server").supabaseAdmin;

export const CLIENTE_ESCREVEU_NO_TESTE =
  "Alguém escreveu para esse número durante o teste, e o teste parou. A mensagem segue no Atendimento.";
const NAO_CONFERIU_NO_TESTE =
  "Não foi possível conferir a conversa durante o teste, e ele parou. Tente de novo.";

/**
 * A fala fingida leva o rótulo na origem: se a limpeza falhar, ela continua na conversa, e toda tela da equipe
 * a mostra como teste.
 *
 * Ela fica SEM external_id, e isso não pode mudar: para o banco, recebida com external_id prova que o dono do
 * número escreveu (migração 20261124002930, telefone comprovado pela conversa). É também o que impede um
 * cliente de se passar por teste escrevendo o rótulo: a mensagem do WhatsApp sempre tem o código.
 */
const ROTULO_DA_FALA = "[Teste da Sofia] ";

export const falaFingida = (id: string, texto: string) => ({
  id,
  external_id: null,
  body: `${ROTULO_DA_FALA}${texto}`,
});

type Recebida = { external_id: string | null; body: string | null };
const ehFalaDoTeste = (m: Recebida): boolean =>
  !m.external_id && (m.body?.startsWith(ROTULO_DA_FALA) ?? false);

/**
 * O histórico que a Sofia lê: fala de teste só entra se for a que está sendo respondida, e sem o rótulo. A que
 * sobrou de outro teste nunca vira pedido do cliente.
 */
export function semFalasDeTeste<M extends Recebida & { id: string }>(
  mensagens: M[],
  alvo: string | undefined,
): M[] {
  return mensagens
    .filter((m) => m.id === alvo || !ehFalaDoTeste(m))
    .map((m) =>
      ehFalaDoTeste(m) ? { ...m, body: m.body?.replace(ROTULO_DA_FALA, "") ?? null } : m,
    );
}

/** Mais que os testes de um dia inteiro (10 por hora): a mensagem que chega agora está sempre entre elas. */
const RECEBIDAS_CONFERIDAS = 300;

/**
 * Confere, numa leitura só, que a fala do teste ainda está na conversa e que nenhuma recebida é de verdade.
 * A Sofia chama isto antes de cada ação na agenda e colado a cada envio, pelos mesmos ganchos do item da fila.
 * Na dúvida (erro do banco), para.
 *
 * Quando para, não volta: a fala fingida sai da conversa na hora, pelo id que este teste gravou, e a mensagem
 * do cliente segue pela fila normal.
 */
export function vigiarTesteDeVoz(admin: Admin, conversa: string, fala: string) {
  let parou: string | null = null;

  const livre = async (): Promise<boolean> => {
    if (parou) return false;
    const { data, error } = await admin
      .from("whatsapp_messages")
      .select("id, external_id, body")
      .eq("conversation_id", conversa)
      .eq("direction", "inbound")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(RECEBIDAS_CONFERIDAS);
    if (!error && data.some((m) => m.id === fala) && data.every(ehFalaDoTeste)) return true;

    parou = error ? NAO_CONFERIU_NO_TESTE : CLIENTE_ESCREVEU_NO_TESTE;
    const { error: erroAoTirar } = await admin.from("whatsapp_messages").delete().eq("id", fala);
    if (erroAoTirar)
      logger.warn("[sofia] a fala do teste de voz não saiu da conversa", { conversa });
    return false;
  };

  const noPrazo: ConferirPrazo = () => livre();
  const reservarEnvio: ReservarEnvio = async () => ((await livre()) ? "reservado" : "sem_vez");

  return { livre, noPrazo, reservarEnvio, motivoDaParada: () => parou };
}
