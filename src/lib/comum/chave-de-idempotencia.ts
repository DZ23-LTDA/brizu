/**
 * Chave de idempotência de um envio de formulário (migração 20261124002070,
 * criação de loja pela plataforma): a MESMA enquanto os dados forem os mesmos,
 * guardada no sessionStorage para sobreviver a recarregar a página depois de
 * uma resposta perdida; dados mudados ganham chave nova. Sem armazenamento
 * (modo privado, bloqueado), a chave fica na memória da página: reenviar sem
 * recarregar ainda usa a mesma chave (auditoria 002070, rodada 4).
 */
type Guardado = { dados: string; chave: string };

const memoria = new Map<string, Guardado>();

function lerGuardado(nome: string): Guardado | null {
  // a memória é sempre a mais recente desta página (inclusive quando o
  // sessionStorage lê mas não grava); o sessionStorage vale depois de recarregar
  const naMemoria = memoria.get(nome);
  if (naMemoria) return naMemoria;
  try {
    const bruto = sessionStorage.getItem(nome);
    if (bruto !== null) {
      const salvo = JSON.parse(bruto) as { dados?: unknown; chave?: unknown } | null;
      if (salvo && typeof salvo.dados === "string" && typeof salvo.chave === "string") {
        return { dados: salvo.dados, chave: salvo.chave };
      }
    }
  } catch {
    /* armazenamento indisponível ou corrompido: chave nova */
  }
  return null;
}

export function chaveDoEnvioGuardada(nome: string, dadosJson: string): string {
  const salvo = lerGuardado(nome);
  if (salvo && salvo.dados === dadosJson && salvo.chave) return salvo.chave;
  const novo = { dados: dadosJson, chave: novaChave() };
  memoria.set(nome, novo);
  try {
    sessionStorage.setItem(nome, JSON.stringify(novo));
  } catch {
    /* sem armazenamento: fica só a memória */
  }
  return novo.chave;
}

/**
 * UUID v4: crypto.randomUUID quando existe; senão (contexto não seguro, como
 * http por IP na rede) monta com crypto.getRandomValues.
 */
function novaChave(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** Depois do sucesso: o próximo envio, mesmo com os mesmos dados, é outro. */
export function esquecerChaveDoEnvio(nome: string): void {
  memoria.delete(nome);
  try {
    sessionStorage.removeItem(nome);
  } catch {
    /* sem armazenamento */
  }
}
