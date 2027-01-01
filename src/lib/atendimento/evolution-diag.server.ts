/**
 * Diagnóstico do webhook da Evolution, usado pela rota protegida
 * /api/public/diag/evolution-webhook (chave de operador). SERVER-ONLY.
 * GET mostra a configuração; POST regrava pela mesma regravação do botão
 * "Status" (sob o lease da operação, migração 20261124002060). Erros só como
 * categoria: a resposta do provedor pode ecoar a chave ou o segredo do webhook.
 */
export async function diagnosticarWebhookEvolution(instance: string, reset: boolean) {
  const { findWebhook, buildWebhookUrl, getConnectionState } =
    await import("@/lib/atendimento/evolution.server");
  const { categoriaFalhaWebhook, conferirWebhookEvolution } =
    await import("@/lib/atendimento/whatsapp.server");
  const out: Record<string, unknown> = { instance };
  // erros só como categoria: a resposta do provedor pode ecoar a chave ou o
  // segredo do webhook (o pedido leva Authorization: Bearer <segredo>)
  try {
    out.expectedUrl = buildWebhookUrl(instance);
  } catch (e) {
    out.expectedUrlError = categoriaFalhaWebhook(e);
  }
  try {
    out.connection = await getConnectionState(instance);
  } catch (e) {
    out.connectionError = categoriaFalhaWebhook(e);
  }
  try {
    const atual = (await findWebhook(instance)) as {
      enabled?: boolean;
      url?: string;
      headers?: Record<string, unknown> | null;
    } | null;
    // só o que diagnostica; os cabeçalhos gravados (com o segredo) não saem
    // daqui. authHeaderPresent diz SE há Authorization (sem ele a instância fica
    // em 401 permanente), nunca o valor
    const headers = atual?.headers ?? {};
    const authHeaderPresent = Object.entries(headers).some(
      ([k, v]) => k.toLowerCase() === "authorization" && typeof v === "string" && v.trim() !== "",
    );
    out.current = atual
      ? { enabled: atual.enabled ?? null, url: atual.url ?? null, authHeaderPresent }
      : null;
  } catch (e) {
    out.findError = categoriaFalhaWebhook(e);
  }
  if (reset) {
    // a mesma regravação do botão "Status": sob o lease da operação (recusa com
    // conectar/desconectar/apagar em curso) e só para a loja vinculada a esta
    // instância. Antes gravava direto, fora do lease
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    const { data: loja, error } = await supabaseAdmin
      .from("shops")
      .select("id")
      .eq("whatsapp_instance_name", instance)
      .maybeSingle();
    if (error) {
      out.setError = "loja_indisponivel";
    } else if (!loja) {
      out.setError = "sem_loja_vinculada";
    } else {
      try {
        const r = await conferirWebhookEvolution((loja as { id: string }).id);
        if (r.ok) out.reset = true;
        else out.setError = r.categoria;
      } catch (e) {
        out.setError = categoriaFalhaWebhook(e);
      }
    }
  }
  return out;
}
