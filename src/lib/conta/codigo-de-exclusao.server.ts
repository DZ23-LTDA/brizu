/**
 * O código do WhatsApp que prova o celular de quem pede para apagar os dados sem ter conta (migração 20261124003392).
 * Mesmas regras do código de entrada (auth-otp.functions.ts), com finalidade, cota, resumo e texto próprios: um não serve
 * no lugar do outro, e ninguém gasta por aqui a cota de login de outra pessoa.
 */
import { codigoDeExclusao, codigoDoNumeroNovo } from "@/lib/atendimento/mensagens-whatsapp";
import { pareceInstanciaDeLoja } from "@/lib/atendimento/nome-de-instancia-de-loja";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { novoCodigo, resumoDoCodigo } from "@/lib/conta/codigo-com-segredo.server";
import { logger } from "@/lib/infra/logger";

const OTP_TTL_SECONDS = 5 * 60; // 5 minutos
const MAX_ATTEMPTS = 5;
const MAX_SENDS_PER_PHONE_10MIN = 3;
const MAX_SENDS_PER_IP_10MIN = 10;

/** Prefixo próprio: o resumo guardado só confere com um código pedido para isto. */
const resumo = (code: string, phone: string) => resumoDoCodigo(code, `exclusao:${phone}`);

async function rateLimit(key: string, limit: number, windowSeconds: number) {
  try {
    const { checkRateLimit } = await import("@/lib/infra/rate-limit.server");
    return await checkRateLimit(key, limit, windowSeconds);
  } catch {
    // Fail-closed for OTP
    return { allowed: false, count: 0, retryAfter: 60 };
  }
}

type Envio =
  | { ok: true }
  | { ok: false; motivo: "limite" | "robo" | "robo_indisponivel" | "servico" | "gravar" | "envio" };

/** `phone`: já no formato 55 + DDD + número. */
export async function enviarCodigo(
  phone: string,
  turnstileToken: string | undefined,
  ip: string,
  para: "pedido" | "numero_novo" = "pedido",
): Promise<Envio> {
  // limite por IP primeiro (barato): o siteverify é uma chamada externa.
  // O limite por TELEFONE só conta depois do captcha — senão um robô sem
  // token esgotaria a cota da vítima e a impediria de receber o código.
  // orçamento próprio para tentativas de captcha (mais folgado): recusas de
  // robô não gastam a cota de ENVIO do IP (redes compartilhadas, NAT)
  const tentativasIp = await rateLimit(
    `otp-exclusao:captcha:ip:${ip}`,
    MAX_SENDS_PER_IP_10MIN * 3,
    600,
  );
  if (!tentativasIp.allowed) return { ok: false, motivo: "limite" };
  // "não sou robô" antes de gastar uma mensagem de WhatsApp
  const { verificarTurnstile } = await import("@/lib/conta/turnstile.server");
  const humano = await verificarTurnstile(turnstileToken, "pedir_exclusao", ip);
  if (!humano.ok)
    return { ok: false, motivo: humano.motivo === "indisponivel" ? "robo_indisponivel" : "robo" };
  const [byPhone, byIp] = await Promise.all([
    rateLimit(`otp-exclusao:send:phone:${phone}`, MAX_SENDS_PER_PHONE_10MIN, 600),
    rateLimit(`otp-exclusao:send:ip:${ip}`, MAX_SENDS_PER_IP_10MIN, 600),
  ]);
  if (!byPhone.allowed || !byIp.allowed) return { ok: false, motivo: "limite" };

  // a instância é conferida antes de gravar qualquer código
  const instance = lerAmbiente("OTP_WA_INSTANCE");
  if (!instance) {
    logger.error("[otp-exclusao] OTP_WA_INSTANCE não configurada");
    return { ok: false, motivo: "servico" };
  }
  // O código prova o telefone (R48): pela instância de uma loja, a equipe o leria. A regra é o formato do
  // nome, e não uma busca em shops: um valor gravado por uma loja não pode parar o envio de todos.
  if (pareceInstanciaDeLoja(instance)) {
    logger.error("[otp-exclusao] OTP_WA_INSTANCE tem o nome da instância de uma loja");
    return { ok: false, motivo: "servico" };
  }

  const code = novoCodigo();
  const code_hash = await resumo(code, phone);

  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  // throttle adicional defensivo via tabela (caso rate-limit RPC indisponível)
  const since = new Date(Date.now() - 10 * 60 * 1000).toISOString();
  const { count } = await supabaseAdmin
    .from("wa_otp_codes")
    .select("id", { count: "exact", head: true })
    .eq("phone", phone)
    .eq("finalidade", "exclusao")
    .gte("created_at", since);
  if ((count ?? 0) >= MAX_SENDS_PER_PHONE_10MIN) return { ok: false, motivo: "limite" };

  const expires_at = new Date(Date.now() + OTP_TTL_SECONDS * 1000).toISOString();
  const { error: insErr } = await supabaseAdmin
    .from("wa_otp_codes")
    .insert({ phone, code_hash, expires_at, finalidade: "exclusao" });
  if (insErr) {
    logger.error("[otp-exclusao] insert falhou", insErr);
    return { ok: false, motivo: "gravar" };
  }

  const { sendText } = await import("@/lib/atendimento/evolution.server");
  try {
    await sendText(
      instance,
      phone,
      para === "numero_novo" ? codigoDoNumeroNovo(code) : codigoDeExclusao(code),
    );
  } catch (e) {
    logger.error("[otp-exclusao] envio falhou", e);
    return { ok: false, motivo: "envio" };
  }
  return { ok: true };
}

type Conferencia =
  | { ok: true }
  | { ok: false; motivo: "limite" | "invalido" | "vencido" | "excedido" };

/** Confere o código e o consome: vale uma vez só, e só para a finalidade com que foi pedido. */
export async function conferirCodigo(
  phone: string,
  code: string,
  ip: string,
): Promise<Conferencia> {
  const [byPhone, byIp] = await Promise.all([
    rateLimit(`otp-exclusao:verify:phone:${phone}`, 10, 600),
    rateLimit(`otp-exclusao:verify:ip:${ip}`, 30, 600),
  ]);
  if (!byPhone.allowed || !byIp.allowed) return { ok: false, motivo: "limite" };

  const code_hash = await resumo(code, phone);
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");

  // Busca o OTP mais recente ainda válido para o telefone (independente do código),
  // para conseguir incrementar tentativas mesmo quando o código está errado.
  const { data: latest } = await supabaseAdmin
    .from("wa_otp_codes")
    .select("id, attempts, expires_at, consumed_at, code_hash")
    .eq("phone", phone)
    .eq("finalidade", "exclusao")
    .is("consumed_at", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (!latest) return { ok: false, motivo: "invalido" };
  if (new Date(latest.expires_at as string) < new Date()) return { ok: false, motivo: "vencido" };
  if ((latest.attempts ?? 0) >= MAX_ATTEMPTS) return { ok: false, motivo: "excedido" };

  // Reserva a tentativa ANTES de comparar: pedidos ao mesmo tempo leem o mesmo
  // número, e só um consegue passar dele (o limite vale de verdade).
  const tentativas = latest.attempts ?? 0;
  const { data: reservada, error: erroReserva } = await supabaseAdmin
    .from("wa_otp_codes")
    .update({ attempts: tentativas + 1 })
    .eq("id", latest.id)
    .eq("attempts", tentativas)
    .select("id");
  if (erroReserva || !reservada?.length) return { ok: false, motivo: "invalido" };
  if ((latest.code_hash as string) !== code_hash) return { ok: false, motivo: "invalido" };

  // Invalida o OTP imediatamente para impedir replay: só quem muda a linha de
  // "não consumido" para consumido segue (dois pedidos ao mesmo tempo).
  const { data: consumido, error: erroConsumo } = await supabaseAdmin
    .from("wa_otp_codes")
    .update({ consumed_at: new Date().toISOString() })
    .eq("id", latest.id)
    .is("consumed_at", null)
    .select("id");
  if (erroConsumo || !consumido?.length) return { ok: false, motivo: "invalido" };
  return { ok: true };
}
