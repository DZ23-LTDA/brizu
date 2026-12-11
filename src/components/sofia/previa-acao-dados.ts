// Prévias de agendar, cancelar e remarcar que as ferramentas da Sofia
// devolveram (só a saída pronta da ferramenta, nunca texto do chat).
import type { UIMessage } from "ai";

export type AcaoAgenda = "agendar" | "cancelar" | "remarcar";

export type PreviaAcao = {
  nonce: string;
  acao: AcaoAgenda;
  resumo: Record<string, unknown>;
  expiresAt: string;
};

const FERRAMENTAS: Record<string, AcaoAgenda> = {
  "tool-book_appointment": "agendar",
  "tool-cancel_appointment": "cancelar",
  "tool-reschedule_appointment": "remarcar",
};

/** Prévias de ação que as ferramentas da Sofia geraram nesta mensagem. */
export function previasAcaoDaMensagem(m: UIMessage): PreviaAcao[] {
  const saida: PreviaAcao[] = [];
  for (const p of m.parts) {
    const acao = FERRAMENTAS[p.type];
    if (!acao) continue;
    const parte = p as { state?: string; output?: unknown };
    if (parte.state !== "output-available") continue;
    const o = parte.output as {
      status?: string;
      acao?: string;
      resumo?: unknown;
      confirmation?: { nonce?: string; expires_at?: string };
    } | null;
    if (
      o?.status === "pending_confirmation" &&
      o.acao === acao &&
      typeof o.confirmation?.nonce === "string" &&
      o.resumo !== null &&
      typeof o.resumo === "object"
    ) {
      if (saida.some((x) => x.nonce === o.confirmation?.nonce)) continue;
      saida.push({
        nonce: o.confirmation.nonce,
        acao,
        resumo: o.resumo as Record<string, unknown>,
        expiresAt: o.confirmation.expires_at ?? "",
      });
    }
  }
  return saida;
}

/** Prévias por mensagem, com UM cartão por nonce em toda a conversa. */
export function previasAcaoDaConversa(mensagens: UIMessage[]): Map<string, PreviaAcao[]> {
  const vistos = new Set<string>();
  const saida = new Map<string, PreviaAcao[]>();
  for (const m of mensagens) {
    if (m.role !== "assistant") continue;
    const daqui = previasAcaoDaMensagem(m).filter((p) => !vistos.has(p.nonce));
    for (const p of daqui) vistos.add(p.nonce);
    if (daqui.length > 0) saida.set(m.id, daqui);
  }
  return saida;
}
