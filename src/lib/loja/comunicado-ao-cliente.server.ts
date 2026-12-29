import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { formaDoComunicado } from "@/lib/comum/comunicado";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";

const formaDoAviso = z.array(formaDoComunicado.omit({ tipo: true }));
export type AvisoAoCliente = {
  /** relógio do estabelecimento; nulo no app, que não é de um só */
  fuso: string | null;
  paradas: z.infer<typeof formaDoAviso>;
};

const VALIDADE_MS = 60_000;
const MAXIMO = 500;
const guardados = new Map<string, { ate: number; aviso: AvisoAoCliente }>();
const NADA: AvisoAoCliente = { fuso: null, paradas: [] };

async function dentroDoLimite(): Promise<boolean> {
  const { getRequest } = await import("@tanstack/react-start/server");
  const { checkRateLimit, getClientIp } = await import("@/lib/infra/rate-limit.server");
  const ip = getClientIp(getRequest());
  return (await checkRateLimit(`aviso-ao-cliente:${ip}`, 120, 300)).allowed;
}

async function lerDoBanco(slug: string | null): Promise<AvisoAoCliente> {
  let loja: { id: string; timezone: string } | null = null;
  if (slug) {
    const { data, error } = await supabaseAdmin
      .from("shops")
      .select("id, timezone")
      .eq("slug", slug)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!data) return NADA;
    loja = data;
  }
  const { data, error } = await supabaseAdmin.rpc("brizu_comunicados_ao_cliente", {
    _shop_id: loja?.id,
  });
  if (error) throw new Error(error.message);
  return { fuso: loja?.timezone ?? null, paradas: formaDoAviso.parse(data) };
}

export async function lerAvisoAoCliente(slug: string | null): Promise<AvisoAoCliente> {
  const chave = slug ?? "";
  const guardado = guardados.get(chave);
  if (guardado && Date.now() < guardado.ate) return guardado.aviso;
  try {
    if (!(await dentroDoLimite())) return NADA;
    const aviso = await lerDoBanco(slug);
    if (guardados.size >= MAXIMO) guardados.delete(guardados.keys().next().value!);
    guardados.set(chave, { ate: Date.now() + VALIDADE_MS, aviso });
    return aviso;
  } catch (e) {
    logger.warn("[aviso-ao-cliente] leitura falhou", { erro: resumoDoErro(e) });
    return NADA;
  }
}
