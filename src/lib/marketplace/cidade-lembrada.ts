/**
 * A cidade que a pessoa escolheu na busca, lembrada NO APARELHO (R58 F0.2c).
 *
 * O que fica guardado: uma chave no armazenamento local do navegador, com a sigla do estado
 * e o nome da cidade. Nada mais: nenhuma posição (nem arredondada), nenhum identificador,
 * nada ligado à conta, nada enviado ao servidor por causa disto. Some ao limpar os dados
 * do site. Sem armazenamento disponível (modo privado restrito), tudo segue igual e a
 * tela só não lembra.
 *
 * A cidade é gravada quando a pessoa a ESCOLHE na tela (sugestão, atalho ou "Continuar"), e
 * esquecida se a lista dela voltar sem nenhum estabelecimento. Nunca a partir da localização.
 */
import type { CidadeDoCatalogo } from "@/lib/marketplace/cidades-do-catalogo";
import { SIGLAS_DOS_ESTADOS, ehSiglaDeEstado } from "@/lib/marketplace/escolha-de-cidade";

export const CHAVE_DA_CIDADE_LEMBRADA = "brizu:cidade-da-busca";
const MAIOR_NOME = 100;

type Guarda = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function guarda(): Guarda | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    // armazenamento bloqueado pelo navegador
    return null;
  }
}

/** Só o que tem a forma certa vale: sigla de estado e nome curto, sem mais nada. */
function validar(valor: unknown): CidadeDoCatalogo | null {
  if (typeof valor !== "object" || valor === null) return null;
  const { uf, cidade } = valor as { uf?: unknown; cidade?: unknown };
  if (typeof uf !== "string" || !ehSiglaDeEstado(uf)) return null;
  if (typeof cidade !== "string") return null;
  const nome = cidade.trim();
  if (!nome || nome.length > MAIOR_NOME) return null;
  return { uf: uf.toUpperCase(), cidade: nome };
}

export function lerCidadeLembrada(onde: Guarda | null = guarda()): CidadeDoCatalogo | null {
  try {
    const bruto = onde?.getItem(CHAVE_DA_CIDADE_LEMBRADA);
    return bruto ? validar(JSON.parse(bruto)) : null;
  } catch {
    return null;
  }
}

export function lembrarCidade(cidade: CidadeDoCatalogo, onde: Guarda | null = guarda()): void {
  const valida = validar(cidade);
  if (!valida) return;
  try {
    onde?.setItem(CHAVE_DA_CIDADE_LEMBRADA, JSON.stringify(valida));
  } catch {
    // sem espaço ou bloqueado: a tela só não lembra
  }
}

/** Esquece a cidade lembrada se for esta (a lista dela voltou sem nenhum estabelecimento). */
export function esquecerCidade(cidade: CidadeDoCatalogo, onde: Guarda | null = guarda()): void {
  const lembrada = lerCidadeLembrada(onde);
  if (!lembrada) return;
  const mesma =
    lembrada.uf === cidade.uf.toUpperCase() &&
    lembrada.cidade.toLowerCase() === cidade.cidade.trim().toLowerCase();
  if (!mesma) return;
  try {
    onde?.removeItem(CHAVE_DA_CIDADE_LEMBRADA);
  } catch {
    // bloqueado: fica como está
  }
}

/**
 * O script que mostra "Continuar em X" ANTES da primeira pintura, para nada se mexer depois.
 * Vai no HTML logo depois do bloco do campo (id `idDoBloco`): lê a cidade lembrada, marca o
 * bloco (o CSS mostra o link e troca o rótulo do campo), escreve o nome e monta o endereço
 * com a busca que o servidor escreveu em `data-continuar` (termo, bairro, serviço, agendamento
 * online e dia, já validados pela rota): a URL crua não é lida. O React refaz o mesmo depois
 * de hidratar. Sem cidade lembrada, ou com qualquer erro, não faz nada.
 */
export function scriptDaCidadeLembrada(idDoBloco: string): string {
  // "<" escapado: o texto vai dentro de um <script>, e um id com "</script>" o fecharia
  const texto = (valor: string) => JSON.stringify(valor).replace(/</g, "\\u003c");
  const chave = texto(CHAVE_DA_CIDADE_LEMBRADA);
  const bloco = texto(idDoBloco);
  // as mesmas 27 siglas que o React aceita: o script nunca mostra o que o React esconderia
  const siglas = `/^(${SIGLAS_DOS_ESTADOS.join("|")})$/i`;
  return `(function(){try{var v=JSON.parse(localStorage.getItem(${chave})||"null");if(!v||typeof v.uf!=="string"||typeof v.cidade!=="string"||!${siglas}.test(v.uf))return;var c=v.cidade.trim();if(!c||c.length>${MAIOR_NOME})return;var b=document.getElementById(${bloco});if(!b)return;var a=b.querySelector("[data-continuar]");var n=b.querySelector("[data-cidade-lembrada]");if(!a||!n)return;var de=new URLSearchParams(a.getAttribute("data-continuar")||""),p=new URLSearchParams(),uf=v.uf.toUpperCase();["q","uf","cidade","bairro","servico","disponibilidade","data"].forEach(function(k){var x=k==="uf"?uf:k==="cidade"?c:(de.get(k)||"").trim();if(x)p.set(k,x)});a.setAttribute("href","/sou-cliente?"+p.toString());n.textContent=c+", "+uf;b.setAttribute("data-lembrada","")}catch(e){}})();`;
}
