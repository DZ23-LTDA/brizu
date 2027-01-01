import { createHash } from "node:crypto";

/** A caixa em que o e-mail cai: "+qualquer" não muda o destino, e o Gmail também ignora os pontos. */
function caixaDe(email: string): string {
  const [local = "", dominio = ""] = email.trim().toLowerCase().split("@");
  const nome = local.replace(/\+.*$/, "");
  const casa = dominio.replace(/\.$/, "");
  return casa === "gmail.com" || casa === "googlemail.com"
    ? `${nome.replaceAll(".", "")}@gmail.com`
    : `${nome}@${casa}`;
}

/** Para a chave dos limites por caixa: o endereço entra só como resumo. */
export const resumoDaCaixa = (email: string) =>
  createHash("sha256").update(caixaDe(email)).digest("hex");
