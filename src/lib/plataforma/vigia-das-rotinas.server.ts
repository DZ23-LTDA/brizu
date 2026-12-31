/**
 * E-mail da vigia das rotinas (migração 20261124003660). Quem decide o que está atrasado e põe o aviso no sino é o
 * banco; aqui só sai um e-mail por rodada, com as paradas ainda não enviadas, para a super administração.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { DEFAULT_TZ } from "@/lib/comum/datetime";
import { origemDoSite } from "@/lib/config/publico";
import { blocoDeLink, escapeHtml, layoutDoEmail, linhaDeLinkEmTexto } from "@/lib/email/layout";
import { sendEmail } from "@/lib/email/send.server";

const SEM_CAIXA = "@dz23.local";
const ASSUNTO = "Rotina automática do Brizu atrasada";

type Parada = { nome: string; perde: string; terminou_em: string | null };

const ultimaVez = (p: Parada) =>
  p.terminou_em
    ? new Date(p.terminou_em).toLocaleString("pt-BR", {
        timeZone: DEFAULT_TZ,
        dateStyle: "short",
        timeStyle: "short",
      })
    : "nunca";

async function mandar(paradas: Parada[]): Promise<number> {
  const { data: equipe, error } = await supabaseAdmin
    .from("user_roles")
    .select("user_id")
    .eq("role", "super_admin");
  if (error) throw new Error("vigia_leitura_da_equipe");
  const linhas = paradas.map(
    (p) => `${p.perde} Última vez que terminou bem: ${ultimaVez(p)} (${p.nome}).`,
  );
  const link = `${origemDoSite()}/platform/notifications`;
  const rotulo = "Ver as rotinas";
  const text = `${linhas.join("\n")}\n\n${linhaDeLinkEmTexto(link, rotulo)}`;
  const html = layoutDoEmail({
    titulo: ASSUNTO,
    corpo: `${linhas.map((l) => `<p class="texto">${escapeHtml(l)}</p>`).join("")}${blocoDeLink(link, rotulo)}`,
  });
  let enviados = 0;
  for (const { user_id } of equipe) {
    const { data } = await supabaseAdmin.auth.admin.getUserById(user_id);
    const email = data?.user?.email;
    if (!email || email.endsWith(SEM_CAIXA)) continue;
    const envio = await sendEmail({ to: email, subject: ASSUNTO, html, text });
    if (envio.ok) enviados++;
  }
  return enviados;
}

/** Lança quando há parada e o e-mail não saiu para ninguém: a rota responde 503 e a rodada seguinte tenta de novo. */
export async function enviarAvisosDaVigia(): Promise<{ rotinas: number; enviados: number }> {
  // confere também por aqui: se a rotina só SQL da vigia parar, os avisos continuam nascendo
  const conferida = await supabaseAdmin.rpc("brizu_rotinas_situacao");
  if (conferida.error) throw new Error("vigia_conferencia");
  const { data, error } = await supabaseAdmin.rpc("brizu_rotinas_reservar_email");
  if (error || !data) throw new Error("vigia_leitura_da_fila");
  if (data.length === 0) return { rotinas: 0, enviados: 0 };
  let enviados = 0;
  try {
    enviados = await mandar(data);
  } finally {
    if (enviados === 0) {
      await supabaseAdmin.rpc("brizu_rotinas_devolver_email", { _nomes: data.map((p) => p.nome) });
    }
  }
  if (enviados === 0) throw new Error("vigia_email_nao_saiu");
  return { rotinas: data.length, enviados };
}
