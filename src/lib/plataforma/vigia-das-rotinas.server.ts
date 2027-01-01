/**
 * E-mail da vigia das rotinas (migração 20261124003660). Quem decide o que está atrasado e põe o aviso no sino é o
 * banco; aqui só sai um e-mail por rodada, com as paradas ainda não enviadas, para a super administração.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { DEFAULT_TZ } from "@/lib/comum/datetime";
import { origemDoSite } from "@/lib/config/publico";
import { blocoDeLink, escapeHtml, layoutDoEmail, linhaDeLinkEmTexto } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/send.server";
import { idFixo } from "@/lib/infra/id-fixo.server";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

const SEM_CAIXA = "@dz23.local";
const ASSUNTO = "Rotina automática do Brizu atrasada";

type Parada = { nome: string; titulo: string; perde: string; terminou_em: string | null };

const ultimaVez = (p: Parada) =>
  p.terminou_em
    ? new Date(p.terminou_em).toLocaleString("pt-BR", {
        timeZone: DEFAULT_TZ,
        dateStyle: "short",
        timeStyle: "short",
      })
    : "nunca";

/** Recusa do provedor que repetir não muda (configuração, limite e pedido em andamento passam). */
const definitiva = (status: number | undefined) =>
  status !== undefined && status >= 400 && status < 500 && ![401, 403, 409, 429].includes(status);

/** `pendentes`: quem falhou de passagem e precisa de nova tentativa. */
async function mandar(paradas: Parada[]): Promise<{ enviados: number; pendentes: number }> {
  const { data: equipe, error } = await supabaseAdmin
    .from("user_roles")
    .select("user_id")
    .eq("role", "super_admin");
  if (error) throw new Error("vigia_leitura_da_equipe");
  const linhas = paradas.map(
    (p) => `${p.titulo}: ${p.perde} Última vez que terminou bem: ${ultimaVez(p)} (${p.nome}).`,
  );
  const link = `${origemDoSite()}/platform/notifications#rotinas`;
  const rotulo = "Ver as rotinas";
  const text = `${linhas.join("\n")}\n\n${linhaDeLinkEmTexto(link, rotulo)}`;
  const html = layoutDoEmail({
    titulo: ASSUNTO,
    corpo: `${linhas.map((l) => `<p class="texto">${escapeHtml(l)}</p>`).join("")}${blocoDeLink(link, rotulo)}`,
  });
  let enviados = 0;
  let pendentes = 0;
  for (const { user_id } of equipe) {
    try {
      const { data, error: semConta } = await supabaseAdmin.auth.admin.getUserById(user_id);
      if (semConta) throw semConta;
      const email = data?.user?.email;
      if (!email || email.toLowerCase().endsWith(SEM_CAIXA)) continue;
      const envio = await sendEmail({
        to: email,
        subject: ASSUNTO,
        html,
        text,
        // a nova tentativa do mesmo texto não vira outro e-mail para quem já recebeu
        chaveDeIdempotencia: `vigia/${idFixo(`${user_id}:${text}`)}`,
      });
      if (envio.ok) {
        enviados++;
        continue;
      }
      logger.warn("[vigia] e-mail não saiu", { usuario: user_id, status: envio.status ?? null });
      if (!definitiva(envio.status)) pendentes++;
    } catch (e) {
      logger.warn("[vigia] e-mail não saiu", { usuario: user_id, erro: resumoDoErro(e) });
      pendentes++;
    }
  }
  return { enviados, pendentes };
}

/** Lança quando há parada e o e-mail não saiu para ninguém: a rota responde 503 e a rodada seguinte tenta de novo. */
export async function enviarAvisosDaVigia(): Promise<{ rotinas: number; enviados: number }> {
  // confere também por aqui: se a rotina só SQL da vigia parar, os avisos continuam nascendo
  const conferida = await supabaseAdmin.rpc("brizu_rotinas_situacao");
  if (conferida.error) throw new Error("vigia_conferencia");
  const { data, error } = await supabaseAdmin.rpc("brizu_rotinas_reservar_email");
  if (error || !data) throw new Error("vigia_leitura_da_fila");
  if (data.length === 0) return { rotinas: 0, enviados: 0 };
  // a identidade de cada atraso, não o nome: o envio pode terminar quando ele já é outro
  const _avisos = data.map((p) => p.aviso_id);
  let saiu = { enviados: 0, pendentes: 0 };
  try {
    saiu = await mandar(data);
  } finally {
    // se o processo cair antes daqui, a reserva vence sozinha no banco
    const completo = saiu.enviados > 0 && saiu.pendentes === 0;
    const fn = completo ? "brizu_rotinas_email_enviado" : "brizu_rotinas_devolver_email";
    const { error: semMarca } = await supabaseAdmin.rpc(fn, { _avisos });
    if (semMarca) logger.error("[vigia] envio não marcado", { erro: resumoDoErro(semMarca) });
  }
  if (saiu.enviados === 0 || saiu.pendentes > 0) throw new Error("vigia_email_nao_saiu");
  return { rotinas: data.length, enviados: saiu.enviados };
}
