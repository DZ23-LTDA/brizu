/**
 * Limite dos convites por e-mail (R64-A). Sem ele, quem tem uma empresa usa o Brizu para encher a caixa de
 * qualquer pessoa, gasta a reputação do domínio e descobre em massa quem tem conta. Vale antes de
 * perguntar se a conta existe. O endereço entra na chave só como hash.
 */
import { createHash } from "node:crypto";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { logger } from "@/lib/infra/logger";
import { checkRateLimit } from "@/lib/infra/rate-limit.server";

const POR_PESSOA_NA_HORA = 20;
/** Menor que o do endereço: um estabelecimento sozinho não pode impedir os outros de convidar a mesma pessoa. */
const POR_ESTABELECIMENTO_E_ENDERECO_NO_DIA = 2;
const POR_ENDERECO_NO_DIA = 5;

/** A caixa em que o e-mail cai: "+qualquer" não muda o destino, e o Gmail também ignora os pontos. */
function caixaDe(email: string): string {
  const [local = "", dominio = ""] = email.trim().toLowerCase().split("@");
  const nome = local.replace(/\+.*$/, "");
  const casa = dominio.replace(/\.$/, "");
  return casa === "gmail.com" || casa === "googlemail.com"
    ? `${nome.replaceAll(".", "")}@gmail.com`
    : `${nome}@${casa}`;
}

function chavesDoEndereco(shopId: string, email: string) {
  const endereco = createHash("sha256").update(caixaDe(email)).digest("hex");
  return {
    doEstabelecimento: `convite:de:${shopId}:para:${endereco}`,
    deTodos: `convite:para:${endereco}`,
  };
}

/** O provedor recusou e nada chegou à caixa: o endereço recupera a vez. O limite por hora da dona continua contando. */
export async function devolverVezDoEndereco(shopId: string, email: string): Promise<void> {
  const chaves = chavesDoEndereco(shopId, email);
  const { error } = await supabaseAdmin.rpc("brizu_devolver_tentativa", {
    _chaves: [chaves.doEstabelecimento, chaves.deTodos],
  });
  if (error) logger.error("[convite-de-equipe] limite não devolvido", { codigo: error.code });
}

export async function exigirLimiteDeConvites(convite: {
  quemConvida: string;
  shopId: string;
  email: string;
}): Promise<void> {
  const { quemConvida, shopId } = convite;
  const chaves = chavesDoEndereco(shopId, convite.email);
  // um de cada vez: quem já passou do próprio limite não gasta o do endereço dos outros
  const permitido =
    (await checkRateLimit(`convite:de:${quemConvida}`, POR_PESSOA_NA_HORA, 3600)).allowed &&
    (
      await checkRateLimit(
        chaves.doEstabelecimento,
        POR_ESTABELECIMENTO_E_ENDERECO_NO_DIA,
        86_400,
      )
    ).allowed &&
    (await checkRateLimit(chaves.deTodos, POR_ENDERECO_NO_DIA, 86_400)).allowed;
  if (!permitido) throw new Error("Muitos convites em pouco tempo. Tente de novo mais tarde.");
}
