import { raizDoStorage } from "@/lib/conta/foto-de-perfil-url";
import { MARCA } from "@/lib/infra/marca";

/**
 * Só imagem do próprio site ou do nosso Storage. O navegador recusa as de fora (img-src, em src/server.ts), e quem
 * visita veria uma foto quebrada: `null` faz a tela mostrar o que mostra a quem não tem foto.
 */
export function imagemDaCasa(endereco: unknown): string | null {
  if (typeof endereco !== "string" || !endereco.trim()) return null;
  try {
    const { origin } = new URL(endereco, MARCA.origem);
    const storage = raizDoStorage();
    const nossa = origin === MARCA.origem || (storage && origin === new URL(storage).origin);
    return nossa ? endereco : null;
  } catch {
    return null;
  }
}
