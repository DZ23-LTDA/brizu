/**
 * Quando convidar a pessoa a instalar o Brizu (conta do cliente): só depois de ela marcar um
 * horário neste aparelho; "Agora não" silencia por 30 dias; instalado, nunca mais.
 */
const CHAVE_MARCOU = "brizu-marcou-horario";
const CHAVE_SILENCIO = "brizu-convite-instalar-ate";
const TRINTA_DIAS = 30 * 24 * 60 * 60 * 1000;

// com o armazenamento bloqueado (aba privada), o silêncio vale até recarregar
let silencioNaMemoria = 0;

function gravar(chave: string, valor: string) {
  try {
    localStorage.setItem(chave, valor);
  } catch {
    // sem armazenamento: nada a guardar
  }
}

export function registrarHorarioMarcado() {
  gravar(CHAVE_MARCOU, "1");
}

export function silenciarConvite(ate: number = Date.now() + TRINTA_DIAS) {
  silencioNaMemoria = ate;
  gravar(CHAVE_SILENCIO, String(ate));
}

export function calarConviteDeVez() {
  silenciarConvite(Number.MAX_SAFE_INTEGER);
}

export function podeConvidar(agora: number = Date.now()): boolean {
  if (agora < silencioNaMemoria) return false;
  try {
    if (localStorage.getItem(CHAVE_MARCOU) !== "1") return false;
    return agora >= Number(localStorage.getItem(CHAVE_SILENCIO) ?? 0);
  } catch {
    // sem saber se ela já recusou, não insiste
    return false;
  }
}
