/** O código de seis dígitos do WhatsApp: a mesma regra para entrar e para começar uma conta nova (20261124003565). */
import { pareceInstanciaDeLoja } from "@/lib/atendimento/nome-de-instancia-de-loja";
import { codigoDeAcesso } from "@/lib/atendimento/mensagens-whatsapp";
import { logger } from "@/lib/infra/logger";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { getRequest } from "@tanstack/react-start/server";
import { novoCodigo, resumoDoCodigo } from "@/lib/conta/codigo-com-segredo.server";
import { getClientIp as getTrustedClientIp } from "@/lib/infra/rate-limit.server";
import { telefoneLoginBR } from "@/lib/comum/phone";

const OTP_TTL_SECONDS = 5 * 60; // 5 minutos
const MAX_ATTEMPTS = 5;
const MAX_SENDS_PER_PHONE_10MIN = 3;
const MAX_SENDS_PER_IP_10MIN = 10;

export async function rateLimit(key: string, limit: number, windowSeconds: number) {
  try {
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    return await checkRateLimit(key, limit, windowSeconds);
  } catch {
    // Fail-closed for OTP
    return { allowed: false, count: 0, retryAfter: 60 };
  }
}

export async function enviarCodigoDoWhatsapp(telefone: string, turnstileToken: string | undefined) {
  // mesma regra da tela (@/lib/comum/phone): 55 pelo tamanho, só número brasileiro
  const phone = telefoneLoginBR(telefone);
  if (!phone) return { ok: false, error: "telefone inválido" };

  const ip = getTrustedClientIp(getRequest());
  // limite por IP primeiro (barato): o siteverify é uma chamada externa.
  // O limite por TELEFONE só conta depois do captcha — senão um robô sem
  // token esgotaria a cota da vítima e a impediria de receber o código.
  // orçamento próprio para tentativas de captcha (mais folgado): recusas de
  // robô não gastam a cota de ENVIO do IP (redes compartilhadas, NAT)
  const tentativasIp = await rateLimit(`otp:captcha:ip:${ip}`, MAX_SENDS_PER_IP_10MIN * 3, 600);
  if (!tentativasIp.allowed) {
    return { ok: false, error: "muitas solicitações, aguarde" };
  }
  // "não sou robô" antes de gastar uma mensagem de WhatsApp
  const { verificarTurnstile } = await import("@/lib/conta/turnstile.server");
  const humano = await verificarTurnstile(turnstileToken, "login_whatsapp", ip);
  if (!humano.ok) {
    const indisponivel = humano.motivo === "indisponivel";
    return {
      ok: false,
      code: indisponivel ? ("CAPTCHA_UNAVAILABLE" as const) : ("CAPTCHA_REQUIRED" as const),
      error: indisponivel
        ? "verificação indisponível, tente de novo"
        : "confirme que você não é um robô",
    };
  }
  const [byPhone, byIp] = await Promise.all([
    rateLimit(`otp:send:phone:${phone}`, MAX_SENDS_PER_PHONE_10MIN, 600),
    rateLimit(`otp:send:ip:${ip}`, MAX_SENDS_PER_IP_10MIN, 600),
  ]);
  if (!byPhone.allowed || !byIp.allowed) {
    return { ok: false, error: "muitas solicitações, aguarde" };
  }

  // a instância é conferida antes de gravar qualquer código
  const instance = lerAmbiente("OTP_WA_INSTANCE");
  if (!instance) {
    logger.error("[otp] OTP_WA_INSTANCE não configurada");
    return { ok: false, error: "serviço de OTP indisponível" };
  }
  // O código prova o telefone (R48): pela instância de uma loja, a equipe o leria. A regra é o formato do
  // nome, e não uma busca em shops: um valor gravado por uma loja não pode parar o login de todos.
  if (pareceInstanciaDeLoja(instance)) {
    logger.error("[otp] OTP_WA_INSTANCE tem o nome da instância de uma loja");
    return { ok: false, error: "serviço de OTP indisponível" };
  }

  const code = novoCodigo();
  const code_hash = await resumoDoCodigo(code, phone);

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  // throttle adicional defensivo via tabela (caso rate-limit RPC indisponível)
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { count } = await supabaseAdmin
    .from("wa_otp_codes")
    .select("id", { count: "exact", head: true })
    .eq("phone", phone)
    .eq("finalidade", "login")
    .gte("created_at", since);
  if ((count ?? 0) >= MAX_SENDS_PER_PHONE_10MIN) {
    return { ok: false, error: "muitas solicitações, aguarde" };
  }

  const expires_at = new Date(Date.now() + OTP_TTL_SECONDS * 1000).toISOString();
  const { error: insErr } = await supabaseAdmin
    .from("wa_otp_codes")
    .insert({ phone, code_hash, expires_at });
  if (insErr) {
    logger.error("[otp] insert falhou", insErr);
    return { ok: false, error: "falha ao gerar código" };
  }

  const { sendText } = await import("@/lib/atendimento/evolution.server");
  try {
    await sendText(instance, phone, codigoDeAcesso(code));
  } catch (e) {
    logger.error("[otp] envio falhou", e);
    return { ok: false, error: "falha ao enviar código" };
  }
  return { ok: true };
}

/** O motivo da recusa, ou null. Código certo é gasto aqui. `phone` já no formato de telefoneLoginBR. */
export async function recusaDoCodigo(phone: string, codigo: string): Promise<string | null> {
  const ip = getTrustedClientIp(getRequest());
  const [byPhone, byIp] = await Promise.all([
    rateLimit(`otp:verify:phone:${phone}`, 10, 600),
    rateLimit(`otp:verify:ip:${ip}`, 30, 600),
  ]);
  if (!byPhone.allowed || !byIp.allowed) {
    return "muitas tentativas, aguarde";
  }

  const code_hash = await resumoDoCodigo(codigo, phone);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  // Busca o OTP mais recente ainda válido para o telefone (independente do código),
  // para conseguir incrementar tentativas mesmo quando o código está errado.
  const { data: latest } = await supabaseAdmin
    .from("wa_otp_codes")
    .select("id, attempts, expires_at, consumed_at, code_hash")
    .eq("phone", phone)
    .eq("finalidade", "login")
    .is("consumed_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!latest) return "código inválido";
  if (new Date(latest.expires_at as string) < new Date()) {
    return "código expirado";
  }
  if ((latest.attempts ?? 0) >= MAX_ATTEMPTS) {
    return "tentativas excedidas";
  }

  // Reserva a tentativa ANTES de comparar: pedidos ao mesmo tempo leem o mesmo
  // número, e só um consegue passar dele (o limite vale de verdade).
  const tentativas = latest.attempts ?? 0;
  const { data: reservada, error: erroReserva } = await supabaseAdmin
    .from("wa_otp_codes")
    .update({ attempts: tentativas + 1 })
    .eq("id", latest.id)
    .eq("attempts", tentativas)
    .select("id");
  if (erroReserva || !reservada?.length) return "código inválido";

  const matches = (latest.code_hash as string) === code_hash;
  if (!matches) return "código inválido";

  // Invalida o OTP imediatamente para impedir replay: só quem muda a linha de
  // "não consumido" para consumido segue (dois pedidos ao mesmo tempo).
  const { data: consumido, error: erroConsumo } = await supabaseAdmin
    .from("wa_otp_codes")
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", latest.id)
    .is("consumed_at", null)
    .select("id");
  if (erroConsumo || !consumido?.length) return "código inválido";
  return null;
}
