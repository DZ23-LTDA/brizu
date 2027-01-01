/**
 * Diz ao banco que navegador é este, uma vez por sessão (migração 20261124003434). Se a conta já o conhecia, o e-mail de
 * "entrada por um aparelho novo" é cancelado; senão, ele sai e o navegador passa a ser conhecido. O segredo fica só neste
 * navegador, sorteado, sem nada do aparelho ou da pessoa. Sair da conta não o apaga: é ele que evita o aviso na volta.
 * Falha aqui nunca aparece para a pessoa: no pior caso, chega um aviso a mais.
 */
import { emSuporte } from "@/lib/conta/aba-do-suporte";
import { conteudoDoToken } from "@/lib/conta/login-recente";

const CHAVE_DO_APARELHO = "brizu:aparelho";
const CHAVE_DA_SESSAO = "brizu:aparelho-sessao";

type Cliente = {
  rpc: (
    nome: "brizu_reconhecer_aparelho",
    args: { _segredo: string },
  ) => PromiseLike<{ error: unknown }>;
};

function segredoDesteNavegador(): string {
  const guardado = localStorage.getItem(CHAVE_DO_APARELHO);
  if (guardado && /^[0-9a-f]{64}$/.test(guardado)) return guardado;
  const novo = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  localStorage.setItem(CHAVE_DO_APARELHO, novo);
  return novo;
}

/** Vai com o código do WhatsApp (20261124003447): em aparelho que a conta conhece, ele basta. Armazenamento bloqueado: novo. */
export function segredoSePuder(): string | undefined {
  try {
    return segredoDesteNavegador();
  } catch {
    return undefined;
  }
}

let emAndamento: { sessao: string; fim: Promise<void> } | null = null;

/** Termina quando o banco já sabe que aparelho é este: antes disso, a conta só de WhatsApp lê como num aparelho a confirmar. */
export function reconhecerAparelho(cliente: Cliente, tokenDeAcesso: string): Promise<void> {
  // o navegador é de quem atende, não da pessoa (item 1.165)
  if (emSuporte()) return Promise.resolve();
  const sessao = conteudoDoToken(tokenDeAcesso).session_id;
  if (typeof sessao !== "string") return Promise.resolve();
  if (emAndamento?.sessao === sessao) return emAndamento.fim;
  const fim = apresentar(cliente, sessao).finally(() => {
    if (emAndamento?.fim === fim) emAndamento = null;
  });
  emAndamento = { sessao, fim };
  return fim;
}

/**
 * Para quem acabou de receber do Auth uma sessão nova e vai ler em seguida (a troca de telefone cria uma): sem isso o banco ainda
 * trata o aparelho como a confirmar e esconde o que é de antes. No máximo 3 segundos: rede ruim não segura a tela.
 */
export async function esperarAparelhoNaSessaoNova(
  cliente: Cliente,
  tokenDeAcesso: string,
): Promise<void> {
  let prazo: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    reconhecerAparelho(cliente, tokenDeAcesso),
    new Promise<void>((pronto) => {
      prazo = setTimeout(pronto, 3000);
    }),
  ]);
  clearTimeout(prazo);
}

async function apresentar(cliente: Cliente, sessao: string): Promise<void> {
  try {
    if (localStorage.getItem(CHAVE_DA_SESSAO) === sessao) return;
    const { error } = await cliente.rpc("brizu_reconhecer_aparelho", {
      _segredo: segredoDesteNavegador(),
    });
    if (!error) localStorage.setItem(CHAVE_DA_SESSAO, sessao);
  } catch {
    // armazenamento bloqueado ou rede: tenta de novo na próxima página
  }
}
