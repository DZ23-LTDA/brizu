import type { ExternalToast, toast as toastDoSonner } from "sonner";

/**
 * Avisos na tela (toast) sem o `sonner` no pacote de entrada.
 *
 * O `sonner` tem ~32 KB e ia para toda página só para existir o `<Toaster>` na raiz.
 * Aqui a API é a mesma do `toast` do sonner, mas o pacote só é baixado no primeiro
 * aviso (ou quando o `<AvisosSobDemanda>` da raiz monta, depois da hidratação).
 *
 * Nenhum aviso se perde nem se repete: cada chamada vira uma ação numa fila, que roda
 * uma vez só, na ordem, assim que o sonner chega (se o download falhar, a fila fica
 * guardada e a próxima chamada tenta de novo). O id volta na hora, como no sonner:
 * quando quem chamou não o passa, ele é gerado aqui e repassado ao sonner. Avisos
 * criados antes de o `<Toaster>` montar ficam no estado do sonner e o
 * `<AvisosSobDemanda>` os mostra ao montar.
 *
 * Interface coberta: toast, success, error, warning, info, message e dismiss (o que o
 * caminho do /agendar usa). loading, promise e custom ficam no sonner direto; o
 * TypeScript acusa quem tentar usá-los por aqui.
 */

type Sonner = typeof import("sonner");
type Mensagem = Parameters<typeof toastDoSonner>[0];
type Tipo = "success" | "error" | "warning" | "info" | "message";
type Id = string | number;

let sonner: Sonner | null = null;
let carregando: Promise<Sonner> | null = null;
/** A fila: cada aviso leva o id, para um dismiss antes de o sonner chegar o tirar dela. */
const pendentes: Array<{ id?: Id; acao: (s: Sonner) => void }> = [];
/**
 * Os dismiss(id) feitos antes de o sonner chegar: rodam quando ele chegar, antes da
 * fila, para alcançar também um aviso criado direto pelo sonner (que a reapresentação
 * do Toaster mostraria de novo). Ficar aqui não baixa nada nem mantém novas tentativas.
 */
const idsDispensados = new Set<Id>();
/**
 * Um dismiss geral feito antes de o sonner chegar: baixa o sonner e roda assim que ele
 * chegar, antes da fila, para não alcançar aviso posterior a ele. Limite: um aviso
 * criado direto pelo sonner enquanto esse download corre também sai (o sonner não diz
 * quando cada aviso nasceu). Nenhuma tela usa o dismiss geral hoje.
 */
let dispensaGeralPendente = false;
let pedirMontagem: (() => void) | null = null;
let houvePedido = false;
let sequencia = 0;
// prefixo por carga do módulo: o id gerado aqui não colide com outro já guardado no
// estado do sonner (de outra carga do módulo, ou de quem chama o sonner direto)
const PREFIXO = `aviso-${Math.random().toString(36).slice(2, 8)}`;

/**
 * Esperas entre as novas tentativas de download. Depois da última, segue tentando nesse
 * intervalo até dar certo; a volta da conexão (evento online) também tenta na hora.
 */
export const ESPERAS_PARA_TENTAR_DE_NOVO_MS = [1000, 3000, 10_000, 30_000];

/**
 * Tenta de novo, sozinho, um download que falhou (rede que caiu, deploy novo), até dar
 * certo: sem isso, um aviso guardado ficaria invisível até o próximo aviso. Uma
 * tentativa por vez (a espera pendente é cancelada quando uma tentativa começa) e um
 * listener só. Devolve a função que para tudo (espera e listener).
 */
export function tentarDeNovo(tentar: () => Promise<unknown>): () => void {
  if (typeof window === "undefined") return () => undefined;
  let rodada = 0;
  let parado = false;
  let emAndamento = false;
  let redeVoltouNoMeio = false;
  let espera: number | undefined;
  const cancelarEspera = () => {
    if (espera !== undefined) window.clearTimeout(espera);
    espera = undefined;
  };
  const agendar = () => {
    if (parado) return;
    const ultima = ESPERAS_PARA_TENTAR_DE_NOVO_MS.length - 1;
    espera = window.setTimeout(
      () => void proxima(),
      ESPERAS_PARA_TENTAR_DE_NOVO_MS[Math.min(rodada++, ultima)],
    );
  };
  const proxima = async () => {
    if (parado || emAndamento) return;
    cancelarEspera();
    emAndamento = true;
    let deuCerto = false;
    try {
      await tentar();
      deuCerto = true;
    } catch {
      // falhou: decide abaixo, depois de liberar a vez
    }
    // a vez é liberada antes de qualquer próxima tentativa (nunca duas ao mesmo tempo)
    emAndamento = false;
    if (deuCerto) {
      parar();
      return;
    }
    // a rede voltou durante esta tentativa: a próxima sai na hora
    if (redeVoltouNoMeio) {
      redeVoltouNoMeio = false;
      void proxima();
    } else agendar();
  };
  const aoVoltarARede = () => {
    if (emAndamento) redeVoltouNoMeio = true;
    else void proxima();
  };
  const parar = () => {
    parado = true;
    cancelarEspera();
    window.removeEventListener("online", aoVoltarARede);
  };
  window.addEventListener("online", aoVoltarARede);
  agendar();
  return parar;
}

/** O dismiss no sonner: pelo id, ou cada aviso vivo quando não há id. */
function dispensar(id?: Id) {
  return ({ toast }: Sonner) => {
    if (id !== undefined) {
      toast.dismiss(id);
      return;
    }
    // sem id, o sonner 2 só avisa a tela e não marca os avisos como dispensados: um
    // aviso guardado antes de o Toaster montar voltaria na reapresentação
    for (const aviso of toast.getToasts()) toast.dismiss(aviso.id);
  };
}

/** As novas tentativas do download do sonner, enquanto houver aviso esperando. */
let pararTentativas: (() => void) | null = null;

/** Baixa o sonner (uma vez) e roda a fila. Se falhar, tenta de novo sozinho. */
export function carregarSonner(): Promise<Sonner> {
  carregando ??= import("sonner").then(
    (modulo) => {
      sonner = modulo;
      pararTentativas?.();
      pararTentativas = null;
      // cada ação isolada: uma que falhe não leva as outras junto. Os dismiss
      // adiados vêm antes da fila: nenhum alcança aviso posterior a ele
      if (dispensaGeralPendente) rodarIsolada(dispensar(), modulo);
      for (const id of idsDispensados) rodarIsolada(dispensar(id), modulo);
      idsDispensados.clear();
      for (const { acao } of pendentes.splice(0)) rodarIsolada(acao, modulo);
      return modulo;
    },
    (erro: unknown) => {
      carregando = null;
      // sem o sonner carregado, nenhum aviso direto existia quando o dismiss geral foi
      // pedido: o que vier depois é posterior a ele e não deve ser dispensado
      dispensaGeralPendente = false;
      // há aviso esperando: não depende de outro aviso para tentar de novo
      if (pendentes.length > 0 && !pararTentativas) pararTentativas = tentarDeNovo(carregarSonner);
      throw erro;
    },
  );
  return carregando;
}

/** Cada ação isolada: uma que falhe não leva as outras nem lança para quem chamou. */
function rodarIsolada(acao: (s: Sonner) => void, modulo: Sonner) {
  try {
    acao(modulo);
  } catch (erro) {
    console.error("[aviso] falha ao mostrar um aviso", erro);
  }
}

function executar(acao: (s: Sonner) => void, id?: Id) {
  if (sonner) {
    rodarIsolada(acao, sonner);
    return;
  }
  pendentes.push({ id, acao });
  // com nova tentativa já agendada, o aviso só espera nela (sem outro download agora);
  // a falha de download não derruba quem chamou: a fila fica para a próxima tentativa
  if (!pararTentativas) carregarSonner().catch(() => undefined);
}

/**
 * O `<AvisosSobDemanda>` registra aqui como montar o `<Toaster>` antes do momento
 * ocioso, quando um aviso chega cedo. Devolve a função que desfaz o registro.
 */
export function quandoHouverAviso(montar: () => void): () => void {
  pedirMontagem = montar;
  if (houvePedido) montar();
  return () => {
    if (pedirMontagem === montar) pedirMontagem = null;
  };
}

function avisar(tipo: Tipo | null, mensagem: Mensagem, dados?: ExternalToast): Id {
  const id = dados?.id ?? `${PREFIXO}-${++sequencia}`;
  // no servidor não há tela: nada entra na fila (o estado do módulo seria dividido
  // entre as requisições)
  if (typeof window === "undefined") return id;
  houvePedido = true;
  pedirMontagem?.();
  executar(({ toast }) => {
    const comId = { ...dados, id };
    if (tipo) toast[tipo](mensagem, comId);
    else toast(mensagem, comId);
  }, id);
  return id;
}

export const toast = Object.assign(
  (mensagem: Mensagem, dados?: ExternalToast) => avisar(null, mensagem, dados),
  {
    success: (mensagem: Mensagem, dados?: ExternalToast) => avisar("success", mensagem, dados),
    error: (mensagem: Mensagem, dados?: ExternalToast) => avisar("error", mensagem, dados),
    warning: (mensagem: Mensagem, dados?: ExternalToast) => avisar("warning", mensagem, dados),
    info: (mensagem: Mensagem, dados?: ExternalToast) => avisar("info", mensagem, dados),
    message: (mensagem: Mensagem, dados?: ExternalToast) => avisar("message", mensagem, dados),
    dismiss: (id?: Id) => {
      if (typeof window === "undefined") return id;
      if (!sonner) {
        // tira da fila o que este dismiss cancela e guarda o dismiss para quando o
        // sonner chegar
        for (let i = pendentes.length - 1; i >= 0; i--)
          if (id === undefined || pendentes[i].id === id) pendentes.splice(i, 1);
        if (pendentes.length === 0) {
          pararTentativas?.();
          pararTentativas = null;
        }
        if (id !== undefined) {
          // sem baixar o sonner agora: o /agendar dispensa um aviso ao tocar no
          // serviço, e baixar ali disputaria a rede com o pedido dos horários
          idsDispensados.add(id);
        } else {
          dispensaGeralPendente = true;
          carregarSonner().catch(() => undefined);
        }
        return id;
      }
      rodarIsolada(dispensar(id), sonner);
      return id;
    },
  },
);
