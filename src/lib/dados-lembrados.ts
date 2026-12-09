/**
 * G6, Parte C (a): "Lembrar meus dados neste aparelho" no agendamento.
 *
 * Só com o opt-in explícito do cliente, nome e telefone ficam no localStorage
 * DESTE navegador, para não digitar de novo no próximo agendamento. Nada vai a
 * mais para o servidor; o botão "Esquecer meus dados" apaga na hora. Leitura
 * tolerante: valor corrompido ou fora do formato é descartado e apagado. Guardado
 * há mais de 90 dias (ou sem data) também some: aparelho esquecido não fica com
 * os dados de alguém para sempre.
 */
const CHAVE = "brizu:dados-lembrados:v1";
const VALIDADE_MS = 90 * 24 * 60 * 60 * 1000;
const FOLGA_RELOGIO_MS = 24 * 60 * 60 * 1000;

export type DadosLembrados = { nome: string; telefone: string };

function armazenamento(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null; // navegação privada com o armazenamento bloqueado
  }
}

export function lerDadosLembrados(agoraMs = Date.now()): DadosLembrados | null {
  const s = armazenamento();
  if (!s) return null;
  try {
    const guardado = s.getItem(CHAVE);
    if (guardado === null) return null;
    const bruto = JSON.parse(guardado) as unknown;
    if (bruto === null || typeof bruto !== "object") throw new Error("formato");
    const { nome, telefone, em } = bruto as Record<string, unknown>;
    if (typeof nome !== "string" || typeof telefone !== "string") throw new Error("formato");
    // folga de 1 dia para relógio do aparelho ajustado para trás
    if (typeof em !== "number" || em > agoraMs + FOLGA_RELOGIO_MS || agoraMs - em > VALIDADE_MS) {
      throw new Error("vencido");
    }
    const n = nome.trim().slice(0, 80);
    const t = telefone.trim().slice(0, 20);
    if (n.length < 2 || t.replace(/\D/g, "").length < 10) throw new Error("formato");
    return { nome: n, telefone: t };
  } catch {
    esquecerDadosLembrados();
    return null;
  }
}

export function lembrarDados(dados: DadosLembrados, agoraMs = Date.now()): void {
  const s = armazenamento();
  if (!s) return;
  try {
    s.setItem(
      CHAVE,
      JSON.stringify({
        nome: dados.nome.trim().slice(0, 80),
        telefone: dados.telefone.trim().slice(0, 20),
        em: agoraMs,
      }),
    );
  } catch {
    // armazenamento cheio ou bloqueado: só não lembra
  }
}

export function esquecerDadosLembrados(): void {
  const s = armazenamento();
  if (!s) return;
  try {
    s.removeItem(CHAVE);
  } catch {
    // nada a fazer
  }
}
