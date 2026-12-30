/**
 * A chave do emissor, cifrada com o endereço dela por dentro: estabelecimento, emissor e ambiente. O envelope do cofre
 * (AES-256-GCM) não sabe de quem é; sem isto, copiar a linha de um estabelecimento para outro abriria a chave alheia.
 */
import { decryptSecret, encryptSecret } from "@/lib/infra/secrets.server";

type EnderecoDaChave = { loja: string; emissor: string; ambiente: string };

export function fecharChave(e: EnderecoDaChave, chave: string): Promise<string> {
  return encryptSecret(JSON.stringify([e.loja, e.emissor, e.ambiente, chave]));
}

/** null: o envelope não abre, ou abre e é de outro endereço. */
export async function abrirChave(e: EnderecoDaChave, envelope: string): Promise<string | null> {
  const aberto = await decryptSecret(envelope);
  if (aberto === null) return null;
  let partes: unknown;
  try {
    partes = JSON.parse(aberto);
  } catch {
    return null; // segredo de outra parte do sistema: o texto dele não vai para erro nem registro
  }
  if (!Array.isArray(partes) || partes.length !== 4) return null;
  const [loja, emissor, ambiente, chave] = partes as unknown[];
  return loja === e.loja &&
    emissor === e.emissor &&
    ambiente === e.ambiente &&
    typeof chave === "string"
    ? chave
    : null;
}
