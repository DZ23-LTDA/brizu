// Prévias de WhatsApp que a ferramenta send_whatsapp_message da Sofia devolveu
// numa mensagem (só a saída pronta da ferramenta, nunca texto do chat).
import type { UIMessage } from "ai";

export type PreviaWhatsapp = {
  nonce: string;
  to: string;
  text: string;
  expiresAt: string;
};

/** Prévias de WhatsApp que a ferramenta da Sofia gerou nesta mensagem. */
export function previasDaMensagem(m: UIMessage): PreviaWhatsapp[] {
  const saida: PreviaWhatsapp[] = [];
  for (const p of m.parts) {
    if (p.type !== "tool-send_whatsapp_message") continue;
    const parte = p as { state?: string; output?: unknown };
    if (parte.state !== "output-available") continue;
    const o = parte.output as {
      status?: string;
      preview?: { to?: string; text?: string };
      confirmation?: { nonce?: string; expires_at?: string };
    } | null;
    if (
      o?.status === "pending_confirmation" &&
      o.confirmation?.nonce &&
      typeof o.preview?.to === "string" &&
      typeof o.preview?.text === "string"
    ) {
      if (saida.some((x) => x.nonce === o.confirmation?.nonce)) continue;
      saida.push({
        nonce: o.confirmation.nonce,
        to: o.preview.to,
        text: o.preview.text,
        expiresAt: o.confirmation.expires_at ?? "",
      });
    }
  }
  return saida;
}

/**
 * Prévias por mensagem, com UM cartão por nonce em toda a conversa (a mesma
 * prévia pode aparecer em mais de uma mensagem: o banco reaproveita o nonce
 * pendente). Fica no primeiro lugar em que aparece.
 */
export function previasDaConversa(mensagens: UIMessage[]): Map<string, PreviaWhatsapp[]> {
  const vistos = new Set<string>();
  const saida = new Map<string, PreviaWhatsapp[]>();
  for (const m of mensagens) {
    if (m.role !== "assistant") continue;
    const daqui = previasDaMensagem(m).filter((p) => !vistos.has(p.nonce));
    for (const p of daqui) vistos.add(p.nonce);
    if (daqui.length > 0) saida.set(m.id, daqui);
  }
  return saida;
}
