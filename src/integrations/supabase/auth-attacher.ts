// Mantido à mão desde a fatia 3 da hidratação do /agendar: o cliente vem de
// client-sob-demanda (tests/unit/cliente-fora-da-carga-inicial.test.ts confere).
import { createMiddleware } from "@tanstack/react-start";
import { CHAVE_DO_SUPORTE, emSuporte } from "@/lib/conta/aba-do-suporte";
import {
  FALTA_SEGUNDO_FATOR,
  sessaoAcabouNoAuth,
  TOKEN_RECUSADO,
} from "@/lib/conta/erro-de-sessao";
import { CONFIRMACAO_NECESSARIA, pedirConfirmacao } from "@/lib/conta/pedir-confirmacao";
import { irParaSegundoFator } from "@/lib/conta/segundo-fator-na-entrada";
import { carregarSupabase } from "./client-sob-demanda";

/** Quanto a chamada de quem tem sessão guardada espera o token antes de falhar. */
export const PRAZO_DO_TOKEN_MS = 10_000;

/**
 * Token da sessão atual, ou null sem sessão. O cliente tem o prazo dele
 * (client-sob-demanda); a leitura tem PRAZO_DO_TOKEN_MS, contado depois que o
 * cliente chega (o download não come o prazo da leitura). Rejeita se o cliente
 * não vier, se a leitura passar do prazo ou falhar, inclusive quando o
 * getSession RESOLVE com erro (renovação do token que não deu certo).
 */
async function tokenDaSessao(): Promise<string | null> {
  const supabase = await carregarSupabase();
  let prazo: ReturnType<typeof setTimeout> | undefined;
  const { data, error } = await Promise.race([
    supabase.auth.getSession(),
    new Promise<never>((_, recusar) => {
      prazo = setTimeout(() => recusar(new Error("prazo do token esgotado")), PRAZO_DO_TOKEN_MS);
    }),
  ]).finally(() => clearTimeout(prazo));
  if (error) throw error;
  return data.session?.access_token ?? null;
}

/**
 * Chave em que o cliente (client.ts: localStorage, storageKey padrão) guarda a
 * sessão DESTE projeto: sb-<projeto>-auth-token, ou fatiada em .0, .1, ...
 * quando a sessão é grande. Sem a URL do build não há projeto, e nenhuma chave
 * conta.
 */
function chaveDaSessao(): RegExp {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  try {
    const projeto = new URL(url ?? "").hostname.split(".")[0];
    const escapado = projeto.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`^sb-${escapado}-auth-token(\\.\\d+)?$`);
  } catch {
    return /(?!)/;
  }
}

/** Há sessão deste projeto guardada no navegador? "ilegivel" se o armazenamento falhar. */
export function sessaoGuardada(): "sim" | "nao" | "ilegivel" {
  try {
    // na aba do suporte só vale a sessão dela: nunca a de quem abriu
    if (emSuporte()) return window.sessionStorage.getItem(CHAVE_DO_SUPORTE) ? "sim" : "nao";
    const chave = chaveDaSessao();
    for (let i = 0; i < window.localStorage.length; i++) {
      if (chave.test(window.localStorage.key(i) ?? "")) return "sim";
    }
    return "nao";
  } catch {
    return "ilegivel";
  }
}

/**
 * O servidor recusou este token (requireSupabaseAuth). Conta bloqueada e sessão apagada
 * têm token que ainda parece bom no navegador: sem isto, a pessoa ficava na tela com erro
 * até ele expirar. Quem decide é o Auth: só se ele também disser que a sessão acabou ela
 * sai deste aparelho, e a guarda das telas (useRequireAuth) leva ao login. Limite de
 * pedidos, Auth fora e rede não derrubam ninguém, e a sessão que entrou no lugar enquanto
 * isso (outra aba, outra conta) fica.
 */
async function sairSeASessaoAcabou(tokenRecusado: string): Promise<void> {
  try {
    const { auth } = await carregarSupabase();
    const atual = async () => (await auth.getSession()).data.session?.access_token;
    if ((await atual()) !== tokenRecusado) return;
    const { error } = await auth.refreshSession();
    if (!sessaoAcabouNoAuth(error) || (await atual()) !== tokenRecusado) return;
    const saida = await auth.signOut({ scope: "local" });
    if (saida.error) throw saida.error;
  } catch (erro) {
    console.warn("[attachSupabaseAuth] sessão recusada, e não deu para sair:", erro);
  }
}

/** Tokens em conferência: uma tela com várias chamadas recusadas confere cada token uma vez só. */
const conferindo = new Set<string>();

// Must be registered as a global `functionMiddleware` in `src/start.ts`; otherwise
// the browser never attaches the bearer token to serverFn RPCs.
export const attachSupabaseAuth = createMiddleware({ type: "function" }).client(
  async ({ next }) => {
    // Retrato ANTES de qualquer espera: uma renovação que falha pode apagar a
    // chave no meio do caminho, e quem tinha entrado não pode virar visitante.
    const guardada = sessaoGuardada();
    // Visitante (o caso comum do /agendar): não há token para esperar nem
    // cliente para baixar; a chamada sai na hora.
    if (guardada === "nao") return next({ headers: {} });
    // Armazenamento ilegível (navegador bloqueando): o cliente também não guarda
    // sessão ali, então só há token se a pessoa entrou nesta mesma página. Tenta;
    // sem token, segue como visitante, com aviso, em vez de travar o site.
    if (guardada === "ilegivel") {
      const token = await tokenDaSessao().catch((erro: unknown) => {
        console.warn("[attachSupabaseAuth] armazenamento ilegível e sem token:", erro);
        return null;
      });
      return next({ headers: token ? { Authorization: `Bearer ${token}` } : {} });
    }
    // Quem tem sessão guardada nunca segue anônimo, e também não espera para
    // sempre: sem o token a tempo (cliente ou leitura), a chamada falha e pode
    // ser repetida.
    const token = await tokenDaSessao();
    // havia sessão guardada e a leitura não trouxe token (sessão expirada,
    // saída em outra aba): esta chamada falha; a próxima, já sem a chave, sai
    // como visitante
    if (!token) throw new Error("sessão guardada sem token");

    try {
      return await next({ headers: { Authorization: `Bearer ${token}` } });
    } catch (erro) {
      // a conta ligou o segundo fator em outro aparelho: esta sessão precisa passar por ele
      if (erro instanceof Error && erro.message === FALTA_SEGUNDO_FATOR) irParaSegundoFator();
      if (erro instanceof Error && erro.message === CONFIRMACAO_NECESSARIA) pedirConfirmacao();
      // sem esperar: quem chamou recebe o erro na hora e mostra o aviso dele
      if (erro instanceof Error && erro.message === TOKEN_RECUSADO && !conferindo.has(token)) {
        conferindo.add(token);
        void sairSeASessaoAcabou(token).finally(() => conferindo.delete(token));
      }
      throw erro;
    }
  },
);
