/**
 * Convite por link que precisa passar pelo login. O token fica guardado neste navegador e a URL de volta leva só
 * "continuar" no lugar dele: o endereço do login e o da confirmação vão ao Auth e ao e-mail, e o token não pode
 * ir junto. Vale por um dia, o prazo de confirmar o e-mail e voltar, e sai no resgate, na recusa e ao sair da conta. Aberto
 * em outro navegador, não há token guardado: a pessoa abre de novo o link original.
 */
export type TipoDeConvite = "posse" | "equipe";

/** O que ocupa o lugar do token na URL de volta. */
export const CONTINUAR_CONVITE = "continuar";

const VALIDADE_MS = 24 * 60 * 60 * 1000;
const chave = (tipo: TipoDeConvite) => `brizu.convite.${tipo}`;

/** false = o navegador não guardou (modo restrito): na volta será preciso o link original. */
export function guardarConvite(tipo: TipoDeConvite, token: string): boolean {
  try {
    localStorage.setItem(chave(tipo), JSON.stringify({ token, ate: Date.now() + VALIDADE_MS }));
    return true;
  } catch {
    return false;
  }
}

/** O token a usar: o da URL, ou o guardado quando a URL diz "continuar"; null = falta abrir o link original. */
export function tokenDoConvite(tipo: TipoDeConvite, daUrl: string): string | null {
  if (daUrl !== CONTINUAR_CONVITE) return daUrl;
  try {
    const { token, ate } = JSON.parse(localStorage.getItem(chave(tipo)) ?? "{}") as {
      token?: unknown;
      ate?: unknown;
    };
    if (typeof token === "string" && typeof ate === "number" && Date.now() < ate) return token;
    esquecerConvite(tipo);
    return null;
  } catch {
    return null;
  }
}

export function esquecerConvite(tipo: TipoDeConvite): void {
  try {
    localStorage.removeItem(chave(tipo));
  } catch {
    /* sem armazenamento: não há o que apagar */
  }
}
