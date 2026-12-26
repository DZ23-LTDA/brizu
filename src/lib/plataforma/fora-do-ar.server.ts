type Medida = "suspensao" | "ocultacao";

/**
 * Suspender e ocultar em nome da plataforma. As funções do banco dão erro quando nada muda, então quem chama só diz
 * que deu certo, e só grava a auditoria, se a linha mudou mesmo. Quem chama já passou por assertSuperAdmin.
 */
export async function tirarDoAr(shopId: string, medida: Medida, motivo: string): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.rpc("brizu_tirar_do_ar", {
    _shop_id: shopId,
    _medida: medida,
    _motivo: motivo,
  });
  if (error) throw erroParaATela(error);
}

export async function devolverAoAr(shopId: string, medida: Medida): Promise<void> {
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { error } = await supabaseAdmin.rpc("brizu_devolver_ao_ar", {
    _shop_id: shopId,
    _medida: medida,
  });
  if (error) throw erroParaATela(error);
}

function erroParaATela(error: { message: string }): Error {
  return new Error(
    error.message.includes("nada_a_mudar")
      ? "Nada foi alterado: o estabelecimento não existe ou já está assim. Atualize a página."
      : error.message,
  );
}
