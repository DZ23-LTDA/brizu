/**
 * Grava a saída dos lembretes por e-mail pelo token do link (R62, F2 da 3275). O cliente administrativo
 * fica só aqui, em arquivo de servidor; a rota apenas decide o que mostrar.
 */
import { supabaseAdmin } from "@/integrations/supabase/client.server";

/** Lança se o banco falhar; o resultado (true/false) NÃO deve chegar à pessoa: a página é a mesma. */
export async function sairPeloLink(token: string): Promise<void> {
  const { error } = await supabaseAdmin.rpc("brizu_sair_pelo_link", { _token: token });
  // só o código do erro: a mensagem do banco poderia repetir o argumento (o token) no log
  if (error) throw new Error(error.code ?? "erro_no_banco");
}
