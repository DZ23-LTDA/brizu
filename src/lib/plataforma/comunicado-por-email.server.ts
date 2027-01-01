/**
 * Comunicado da plataforma por e-mail (3469), à dona e à sócia, uma vez por pessoa. O banco monta a lista e reserva; aqui se
 * envia. A mensagem é gravada ANTES de chamar o provedor, e só sai se o banco disser que o comunicado ainda vale; resposta
 * incerta repete o MESMO corpo com a mesma Idempotency-Key. É aviso do serviço: não leva oferta.
 * Nenhum dado pessoal vai para o log.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  LI_NAO_E_ACEITE,
  quandoDoComunicado,
  ROTULO_DO_TIPO,
  type Comunicado,
} from "@/lib/comum/comunicado";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { escapeHtml, layoutDoEmail } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/send.server";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { nomeDoFuso } from "@/lib/loja/fuso-da-loja";
import { EMAILS_POR_MINUTO } from "@/lib/plataforma/comunicado-formulario";

/**
 * O Resend aceita 10 pedidos por segundo, somando tudo o que a conta manda (resend.com/docs/api-reference/rate-limit). O
 * comunicado usa no máximo 5: a outra metade fica para lembrete, comprovante, convite e código. Sem envio em lote: lá a chave de
 * repetição vale para o pedido inteiro, não para cada mensagem.
 */
const INTERVALO_MS = 200;
/** Um segundo a mais do que a página leva: folga para o banco. O que não sair nesta janela fica para depois. */
const SEGUNDOS_DA_PAGINA = (EMAILS_POR_MINUTO * INTERVALO_MS) / 1000 + 1;
/** Depois disto a rodada não começa outra página: a próxima, de minuto em minuto, continua. */
const TEMPO_DA_RODADA_MS = 50_000;
const esperar = (ms: number) => new Promise<void>((pronto) => setTimeout(pronto, ms));

let saida = Promise.resolve();
/** Colada ao pedido ao provedor. Cada um conta do anterior: banco lento ou servidor travado não juntam pedidos. */
function esperarOIntervalo(): Promise<void> {
  const minhaVez = saida;
  saida = minhaVez.then(() => esperar(INTERVALO_MS));
  return minhaVez;
}

type Mensagem = { to: string; from: string; subject: string; html: string; text: string };
type Item = Omit<Comunicado, "id"> & {
  id: string;
  mensagem: Mensagem | null;
  destino: string | null;
  fusos: string[];
};

export function montarEmailDoComunicado(c: Omit<Comunicado, "id">, fusos: string[]) {
  const titulo = `${ROTULO_DO_TIPO[c.tipo]}: ${c.titulo}`;
  // quem tem estabelecimentos em relógios diferentes lê a hora de cada um
  const horas = [
    ...new Set(
      fusos.flatMap((fuso) => {
        const quando = quandoDoComunicado(c, fuso);
        if (!quando) return [];
        return c.tipo === "contrato" ? [quando] : [`${quando.slice(0, -1)} (${nomeDoFuso(fuso)}).`];
      }),
    ),
  ];
  const partes = [
    c.texto,
    ...horas,
    c.tipo === "contrato" ? `Este aviso também está no seu painel. ${LI_NAO_E_ACEITE}` : "",
  ].filter(Boolean);
  const rodape = "Você recebeu este aviso porque é responsável por um estabelecimento no Brizu.";
  return {
    subject: `Brizu. ${titulo}`,
    html: layoutDoEmail({
      titulo,
      corpo: partes.map((p) => `<p>${escapeHtml(p).replace(/\r?\n/g, "<br>")}</p>`).join("\n    "),
      rodape,
    }),
    text: [titulo, ...partes, rodape].join("\n\n"),
  };
}

async function registrar(
  id: string,
  resultado: "tentando" | "enviado" | "desistido",
  extra: { mensagem?: Mensagem; motivo?: string } = {},
): Promise<boolean> {
  const { data, error } = await supabaseAdmin.rpc("brizu_registrar_envio_do_comunicado", {
    _id: id,
    _resultado: resultado,
    _mensagem: extra.mensagem,
    _motivo: extra.motivo,
  });
  if (error) throw new Error("comunicado_email_record_failed");
  return data === true;
}

/** Quem pode tentar de novo: configuração, limite, pedido em andamento, erro do provedor ou rede. */
const repete = (status: number | undefined) =>
  status === undefined || status >= 500 || [401, 403, 409, 429].includes(status);

async function enviarUm(
  item: Item,
  parou: () => boolean,
): Promise<"enviado" | "desistido" | "depois" | "pare"> {
  let mensagem = item.mensagem;
  // conferido também na repetição: quem deixou de ser responsável não recebe mais
  if (!item.destino) {
    await registrar(item.id, "desistido", { motivo: "sem_destinatario" });
    return "desistido";
  }
  if (!mensagem) {
    const from = lerAmbiente("EMAIL_FROM");
    if (!from) {
      logger.warn("[comunicado-email] EMAIL_FROM ausente: nada enviado");
      return "pare";
    }
    mensagem = { to: item.destino, from, ...montarEmailDoComunicado(item, item.fusos) };
  }
  if (!(await registrar(item.id, "tentando", { mensagem }))) return "desistido";
  await esperarOIntervalo();
  if (parou()) return "depois";
  const r = await sendEmail({
    ...mensagem,
    semResposta: true,
    chaveDeIdempotencia: `comunicado/${item.id}`,
    tags: [{ name: "tipo", value: "comunicado" }],
  });
  if (r.ok) {
    await registrar(item.id, "enviado");
    return "enviado";
  }
  // provedor no limite ou sem configuração: insistir nesta rodada só gasta tentativa
  if (r.semEnvio || r.status === 429) return "pare";
  if (repete(r.status)) return "depois";
  await registrar(item.id, "desistido", { motivo: `recusado_${r.status}` });
  return "desistido";
}

/**
 * Uma página por vez em todo o sistema: duas rodadas juntas, ou dois servidores, não dobram o ritmo. Devolve até quando esta
 * página pode mandar, contado de antes do pedido: a janela seguinte nunca começa antes disso.
 */
async function esperarAVez(limite: number): Promise<number | null> {
  while (Date.now() < limite) {
    const fim = Date.now() + SEGUNDOS_DA_PAGINA * 1000;
    const { data, error } = await supabaseAdmin.rpc("rate_limit_check", {
      _key: "comunicado-email",
      _limit: 1,
      _window_seconds: SEGUNDOS_DA_PAGINA,
    });
    if (error) throw new Error("comunicado_email_pace_failed");
    if (data[0]?.allowed) return fim;
    await esperar(Math.max(1, data[0]?.retry_after ?? 1) * 1000);
  }
  return null;
}

/** Começa um envio a cada INTERVALO_MS, sem esperar o anterior responder. */
async function enviarPagina(
  lista: Item[],
  fim: number,
  resumo: Record<"enviados" | "desistidos" | "depois", number>,
) {
  let noLimite = false;
  const parou = () => noLimite || Date.now() >= fim;
  const emCurso: Promise<void>[] = [];
  for (const [i, item] of lista.entries()) {
    if (i > 0) await esperar(INTERVALO_MS);
    if (parou()) {
      resumo.depois += lista.length - i;
      break;
    }
    emCurso.push(
      enviarUm(item, parou).then(
        (r) => {
          if (r === "enviado") resumo.enviados++;
          else if (r === "desistido") resumo.desistidos++;
          else resumo.depois++;
          if (r === "pare") noLimite = true;
        },
        (erro: unknown) => {
          // um item com problema não segura os outros; volta quando a reserva vencer
          logger.error("[comunicado-email] item falhou", { erro: resumoDoErro(erro) });
          resumo.depois++;
        },
      ),
    );
  }
  await Promise.all(emCurso);
  return !noLimite;
}

export async function enviarComunicadosPendentes() {
  const resumo = { enviados: 0, desistidos: 0, depois: 0 };
  const limite = Date.now() + TEMPO_DA_RODADA_MS;
  let fim = await esperarAVez(limite);
  while (fim) {
    const { data, error } = await supabaseAdmin.rpc("brizu_comunicados_a_enviar", {
      _limite: EMAILS_POR_MINUTO,
    });
    if (error || !Array.isArray(data)) throw new Error("comunicado_email_queue_read_failed");
    const lista = data as unknown as Item[];
    const aceito = await enviarPagina(lista, fim, resumo);
    // só parada enche o minuto: a fila a põe na frente, então página cheia só de parada pode ter mais atrás
    const temMais =
      aceito && lista.length === EMAILS_POR_MINUTO && lista.every((x) => x.tipo === "parada");
    fim = temMais ? await esperarAVez(limite) : null;
  }
  return resumo;
}
