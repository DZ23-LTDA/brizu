import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { lerAmbiente } from "@/lib/config/ambiente.server";
import { logger } from "@/lib/infra/logger";
import {
  esquemaDaDenuncia,
  type EntradaDaDenuncia,
  type RespostaDaDenuncia,
} from "@/lib/marketplace/denuncia";
import { normalizarContato } from "@/lib/marketplace/indicacao";

/**
 * 1.206: qualquer pessoa denuncia um perfil público. Sem conta; captcha e limite de envios por chave
 * pseudonimizada (HMAC do IP com o dia) ficam aqui; a função do banco (só service_role) não recusa por volume e
 * responde igual para perfil inexistente ou repetido.
 */
export const denunciarPerfil = createServerFn({ method: "POST" })
  .validator((d: EntradaDaDenuncia) => esquemaDaDenuncia.parse(d))
  .handler(async ({ data }): Promise<RespostaDaDenuncia> => {
    const contato = normalizarContato(data.contato);
    if (!contato.ok) return { ok: false, motivo: "contato_invalido" };
    if (contato.contato && !data.consentimento) return { ok: false, motivo: "sem_consentimento" };

    const segredo = lerAmbiente("OTP_HMAC_SECRET") || lerAmbiente("CRON_SECRET");
    if (!segredo) {
      logger.error("[denuncia] sem OTP_HMAC_SECRET/CRON_SECRET para o limite");
      return { ok: false, motivo: "falha" };
    }
    const { getRequest } = await import("@tanstack/react-start/server");
    const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
    const { pseudonimoDoIpPorDia } = await import("@/lib/seguranca/assinatura.server");
    const ip = getClientIp(getRequest());
    const chave = `denuncia:${pseudonimoDoIpPorDia(ip, new Date(), segredo)}`;

    const { verificarTurnstile } = await import("@/lib/conta/turnstile.server");
    const captcha = await verificarTurnstile(data.captcha, "denunciar", ip);
    if (!captcha.ok) {
      return {
        ok: false,
        motivo: captcha.motivo === "indisponivel" ? "captcha_indisponivel" : "captcha",
      };
    }

    // a cota só conta envio com captcha aprovado: quem divide o mesmo IP não perde o canal por tentativa vazia
    const rl = await checkRateLimit(chave, 5, 3600);
    if (!rl.allowed) return { ok: false, motivo: "limite" };

    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: resposta, error } = await supabaseAdmin.rpc("brizu_denunciar_perfil", {
      _slug: data.slug,
      _motivo: data.motivo,
      _texto: data.texto?.trim() || null,
      _contato: contato.contato,
      _chave: chave,
    });
    if (error) {
      // só o código: a mensagem do banco pode repetir o que a pessoa escreveu
      logger.error("[denuncia] não gravou", { code: error.code });
      return { ok: false, motivo: "falha" };
    }
    return {
      ok: true,
      emAnalise: (resposta as { em_analise?: boolean } | null)?.em_analise === true,
    };
  });

/**
 * O perfil foi escondido pela plataforma? Só sim ou não, para a página dizer "não disponível no momento" em vez
 * de "não existe". Falha na consulta vale como não: a página cai no "não encontrada" de sempre.
 */
export const perfilIndisponivel = createServerFn({ method: "GET" })
  .validator((d: unknown) =>
    z
      .object({ slug: z.string().regex(/^[a-z0-9-]{1,160}$/) })
      .strict()
      .parse(d),
  )
  .handler(async ({ data }): Promise<boolean> => {
    const { supabase } = await import("@/integrations/supabase/client");
    const { data: sim, error } = await supabase.rpc("brizu_perfil_indisponivel", {
      _slug: data.slug,
    });
    if (error) logger.error("[denuncia] indisponível não respondeu", { code: error.code });
    return sim === true;
  });
