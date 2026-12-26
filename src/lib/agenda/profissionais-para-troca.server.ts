import { supabaseAdmin } from "@/integrations/supabase/client.server";

/**
 * Quem pode receber um atendimento no lugar do profissional atual (A1b): ativo, da loja do atendimento e com o
 * vínculo em professional_services com o serviço dele (a regra das reservas e de brizu_mover_atendimento).
 * SÓ para quem opera a agenda da loja (a dona e owner/admin/manager/reception): a regra é a do banco
 * (brizu_escopo_do_ator_na_agenda); o profissional não troca. Quem não tem o direito recebe `forbidden`, igual a
 * "o atendimento não existe". A decisão final é sempre do banco ao mover.
 */
export async function profissionaisParaTroca(
  ator: string,
  apt: { shop_id: string; professional_id: string | null; service_id: string },
): Promise<Array<{ id: string; name: string }>> {
  if (!apt.professional_id) throw new Error("forbidden");
  const { data: escopo, error: erroEscopo } = await supabaseAdmin.rpc(
    "brizu_escopo_do_ator_na_agenda",
    { _actor_id: ator, _shop_id: apt.shop_id, _professional_id: apt.professional_id },
  );
  // falha de leitura é erro de servidor, nunca "pode"
  if (erroEscopo) throw new Error(erroEscopo.message);
  if (escopo !== "operator") throw new Error("forbidden");
  // sem nenhum vínculo cadastrado para o serviço, ninguém atende (a regra das reservas)
  const { data: vinculos, error: erroVinculos } = await supabaseAdmin
    .from("professional_services")
    .select("professional_id")
    .eq("shop_id", apt.shop_id)
    .eq("service_id", apt.service_id);
  if (erroVinculos) throw new Error(erroVinculos.message);
  const vinculados = (vinculos ?? []).map((v) => v.professional_id);
  if (vinculados.length === 0) return [];
  const { data, error } = await supabaseAdmin
    .from("professionals")
    .select("id, name")
    .eq("shop_id", apt.shop_id)
    .eq("active", true)
    .neq("id", apt.professional_id)
    .in("id", vinculados)
    .order("name", { ascending: true });
  if (error) throw new Error(error.message);
  return (data ?? []).map((p) => ({ id: p.id, name: p.name }));
}
