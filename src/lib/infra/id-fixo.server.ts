import { createHash } from "node:crypto";

/** UUID sempre igual para a mesma chave: quem grava com ele duas vezes grava uma linha só. */
export function idFixo(chave: string): string {
  const h = createHash("sha256").update(chave).digest("hex");
  return h.replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, "$1-$2-4$3-8$4-$5");
}
