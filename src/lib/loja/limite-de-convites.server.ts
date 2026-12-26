/**
 * Limite dos convites por e-mail (R64-A). Sem ele, quem tem uma empresa usa o Brizu para encher a caixa de
 * qualquer pessoa, gasta a reputação do domínio e descobre em massa quem tem conta. Vale antes de
 * perguntar se a conta existe. O endereço entra na chave só como hash.
 */
import { createHash } from "node:crypto";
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

export async function exigirLimiteDeConvites(convite: {
  quemConvida: string;
  shopId: string;
  email: string;
}): Promise<void> {
  const { quemConvida, shopId } = convite;
  const endereco = createHash("sha256").update(caixaDe(convite.email)).digest("hex");
  // um de cada vez: quem já passou do próprio limite não gasta o do endereço dos outros
  const permitido =
    (await checkRateLimit(`convite:de:${quemConvida}`, POR_PESSOA_NA_HORA, 3600)).allowed &&
    (
      await checkRateLimit(
        `convite:de:${shopId}:para:${endereco}`,
        POR_ESTABELECIMENTO_E_ENDERECO_NO_DIA,
        86_400,
      )
    ).allowed &&
    (await checkRateLimit(`convite:para:${endereco}`, POR_ENDERECO_NO_DIA, 86_400)).allowed;
  if (!permitido) throw new Error("Muitos convites em pouco tempo. Tente de novo mais tarde.");
}
