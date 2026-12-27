import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";

import { cn } from "@/lib/utils";
import { Message, Conv } from "./types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { supabase } from "@/integrations/supabase/client";
import {
  cancelWhatsAppMediaRequest,
  impressaoSha256,
  MIDIA_CANCELADA,
  MIDIA_OUTRO_ARQUIVO,
  MIDIA_PEDIDO_AUSENTE,
  MIDIA_SEM_POSSE,
  openWhatsAppMediaRequest,
  sendWhatsAppMedia,
} from "@/lib/atendimento/whatsapp-media.functions";
import { prepareBrowserImage } from "@/lib/media/browser-image-upload";
import { AVISO_DE_ENVIO_INCERTO, avisoDeEnvio } from "@/lib/atendimento/aviso-de-envio";
import { idDoReenvio } from "@/lib/atendimento/id-do-reenvio";
import { MIDIA_RECUSADA_PELA_FILA } from "@/lib/atendimento/whatsapp-media-fila-erros";
import { AudioRecebido } from "./audio-recebido";
import { NomeDoArquivo } from "./nome-de-arquivo";
import { ReenviarMensagem } from "./reenviar-mensagem";
import type { AvisoDeMidia } from "./avisos-de-midia";
import {
  WHATSAPP_MEDIA_MIME_TYPES,
  type WhatsAppMediaKind,
  type WhatsAppMediaMimeType,
} from "@/lib/atendimento/whatsapp-media-content";
import {
  Send,
  Bot,
  UserCircle2,
  Check,
  CheckCheck,
  Clock3,
  AlertCircle,
  Paperclip,
  Sparkles,
  Lock,
  Unlock,
  Loader2,
  X,
} from "lucide-react";
import { formatTimeLocal } from "@/lib/comum/datetime";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

/*
 * Anexos: o botão do clipe agora envia de verdade.
 * Ele chama `sendWhatsAppMedia`, que sobe o arquivo para o Storage privado e o
 * põe na fila de saída (enqueue_whatsapp_media), como o texto; o worker envia.
 * A mensagem aparece sozinha na lista ("Na fila", depois enviada): a
 * rota de atendimento assina `whatsapp_messages` por realtime.
 *
 * O botão de microfone foi REMOVIDO. Não havia gravação implementada e o
 * formato que o navegador produz (webm/opus, ou mp4 no Safari) não é o que o
 * provedor aceita de forma confiável no endpoint de áudio — o botão só poderia
 * fingir que funciona. Áudio já gravado pode ser mandado como anexo comum, que
 * é o caminho que o servidor de fato suporta.
 */

/** Mesmo teto do servidor (MAX_BINARY_BYTES): barra antes de subir o arquivo. */
const MAX_FILE_BYTES = 8_000_000;
/** Até quantos pixels do fim ainda conta como estar no fim da conversa. */
const PERTO_DO_FIM = 80;
/** Limite do nome do arquivo no servidor (fileName: z.max(200)). */
const NOME_ARQUIVO_MAXIMO = 200;

function mediaKindFor(mime: WhatsAppMediaMimeType): WhatsAppMediaKind {
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "document";
}

/** Rótulo para bolhas de mídia sem legenda — evita balão vazio na conversa. */
function mediaLabel(mediaType: string | null): string {
  switch (mediaType) {
    case "image":
      return "[imagem]";
    case "video":
      return "[vídeo]";
    case "audio":
      return "[áudio]";
    case "document":
      return "[documento]";
    default:
      return "[anexo]";
  }
}

/** O pedido de mídia aberto desta pessoa nesta conversa, como o banco o guarda. */
type PedidoAberto = {
  id: string;
  fileName: string;
  kind: WhatsAppMediaKind;
  /** impressão (SHA-256) do arquivo original: "Repetir" só aceita o mesmo */
  sha256: string;
};

/** Conteúdo já preparado de um pedido, para repetir sem escolher o arquivo de novo. */
type ConteudoPreparado = {
  pedidoId: string;
  /** o arquivo final (a imagem pode ter sido convertida no preparo) */
  fileName: string;
  mimeType: WhatsAppMediaMimeType;
  dataBase64: string;
  caption?: string;
  /** texto da caixa no clique (para limpar o rascunho só se ele não mudou) */
  legenda: string;
  versaoDoClique: number;
};

/** Recusas em que nada foi (nem vai) para a fila: não há o que repetir. */
function recusaDefinitiva(mensagem: string): boolean {
  return [
    MIDIA_SEM_POSSE,
    MIDIA_CANCELADA,
    MIDIA_PEDIDO_AUSENTE,
    MIDIA_OUTRO_ARQUIVO,
    MIDIA_RECUSADA_PELA_FILA,
  ].some((r) => mensagem.includes(r));
}

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Falha ao ler o arquivo"));
    reader.onload = () => {
      const result = String(reader.result ?? "");
      const comma = result.indexOf(",");
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.readAsDataURL(file);
  });
}

interface ChatWindowProps {
  /** shops.timezone: a hora de cada mensagem é a da loja */
  fuso: string;
  selectedConv: Conv;
  /** loja que a tela está operando: vai ao servidor junto com a conversa */
  shopId: string;
  currentUserId: string | null;
  messages: Message[];
  /** o resto da conversa, além das mais novas */
  anteriores?: {
    haAnteriores: boolean;
    carregandoAnteriores: boolean;
    falhouAnteriores: boolean;
    carregarAnteriores: () => void;
  };
  draft: string;
  setDraft: (val: string) => void;
  onSend: () => void;
  onRetry: (mensagem: { id: string; body: string }) => void;
  sendPending: boolean;
  onAssume: () => void;
  onRelease: () => void;
  handoffPending: boolean;
  onSuggest: () => void;
  suggestPending: boolean;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  /**
   * Conferência da tela dona: null se ainda pode agir nesta conversa, senão o
   * motivo da recusa. É chamada no início e de novo logo antes de enviar a
   * mídia, porque o preparo do arquivo é assíncrono e a loja pode mudar no meio.
   */
  conferirConversa?: (conversationId: string) => string | null;
  /**
   * A conversa aberta é a liberada para agir (desta loja, conferida)? Sem isso,
   * Enviar e Enter ficam travados: nada sai para uma conversa ainda não
   * conferida (defeito do rascunho que acompanhava a troca de conversa).
   */
  envioLiberado: boolean;
  /** Versão do rascunho desta conversa agora (sobe a cada edição). */
  versaoDoRascunho: number;
  /**
   * Mídia enviada com legenda: a tela apaga o rascunho DESTA conversa só se
   * ele não mudou desde o clique (a versão capturada).
   */
  onLegendaEnviada: (versaoDoClique: number) => void;
  /** Aviso "já foi enviado" DESTA conversa (guardado pela tela, sobrevive a trocar de conversa). */
  avisoJaEnviado: AvisoDeMidia | null;
  /** Troca o aviso desta conversa (null remove). */
  onAvisoDeMidia: (aviso: AvisoDeMidia | null) => void;
}

export function ChatWindow({
  selectedConv,
  shopId,
  fuso,
  currentUserId,
  messages,
  anteriores,
  draft,
  setDraft,
  onSend,
  onRetry,
  sendPending,
  onAssume,
  onRelease,
  handoffPending,
  onSuggest,
  suggestPending,
  scrollRef,
  conferirConversa,
  envioLiberado,
  versaoDoRascunho,
  onLegendaEnviada,
  avisoJaEnviado,
  onAvisoDeMidia,
}: ChatWindowProps) {
  const doRamo = useTextoDoRamo();
  // Rolagem. Ao abrir, no fim. Anteriores entram por CIMA e a leitura fica na mesma mensagem.
  // Mensagem nova leva ao fim quem já estava nele, ou quem acabou de enviar; quem lê mais acima
  // fica onde está, com um botão para ir até ela.
  const antes = useRef<{ primeira: string; ultima: string; altura: number }>(undefined);
  const [novaAbaixo, setNovaAbaixo] = useState(false);
  const irAoFim = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    setNovaAbaixo(false);
  }, [scrollRef]);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const primeira = messages[0]?.id;
    const ultima = messages.at(-1);
    if (!el || !primeira || !ultima) return;
    const era = antes.current;
    antes.current = { primeira, ultima: ultima.id, altura: el.scrollHeight };
    if (!era) return irAoFim();
    const noFim = era.altura - el.scrollTop - el.clientHeight < PERTO_DO_FIM;
    if (era.primeira !== primeira && messages.some((m) => m.id === era.primeira)) {
      el.scrollTop += el.scrollHeight - era.altura;
    }
    if (era.ultima === ultima.id) return;
    if (noFim || (ultima.direction === "outbound" && ultima.sent_by === currentUserId)) irAoFim();
    else setNovaAbaixo(true);
  }, [messages, scrollRef, currentUserId, irAoFim]);

  const isSofiaActive = selectedConv.pipeline_status === "bot_active";
  const isOwnedByMe =
    selectedConv.pipeline_status === "human_active" &&
    !!currentUserId &&
    selectedConv.assigned_to === currentUserId;
  const isOwnedByOther =
    selectedConv.pipeline_status === "human_active" &&
    !!selectedConv.assigned_to &&
    selectedConv.assigned_to !== currentUserId;
  const sendMedia = useServerFn(sendWhatsAppMedia);
  const openMedia = useServerFn(openWhatsAppMediaRequest);
  const cancelMedia = useServerFn(cancelWhatsAppMediaRequest);
  const fileInputRef = useRef<HTMLInputElement>(null);
  /*
   * O pedido de mídia em aberto mora no BANCO (um por conversa e pessoa): a
   * tela só o lê (RLS: o próprio) e mostra "Repetir / Descartar". Recarregar a
   * página, voltar de outra tela ou abrir outra aba lê o mesmo pedido; a chave
   * nunca nasce nem fica guardada no navegador.
   */
  const [pedidoAberto, setPedidoAberto] = useState<PedidoAberto | null>(null);
  // conteúdo já preparado do pedido (só nesta tela): repetir sem escolher de novo
  const [conteudo, setConteudo] = useState<ConteudoPreparado | null>(null);
  const [etapa, setEtapa] = useState<"preparando" | "enviando" | "descartando" | null>(null);
  // o mesmo arquivo já foi para a fila nesta conversa: o aviso fica no
  // compositor até a pessoa agir ou fechar (nunca some sozinho: WCAG 2.2.1).
  // Mora na tela (avisoJaEnviado), por conversa: sobrevive a trocar de conversa.
  const jaEnviadoAqui = avisoJaEnviado;
  // "Repetir" sem o conteúdo: o próximo arquivo escolhido vai para este pedido
  const repetirPara = useRef<PedidoAberto | null>(null);
  const ocupado = etapa !== null;

  const lerPedidoAberto = useCallback(async () => {
    const { data, error } = await supabase
      .from("whatsapp_media_pedidos")
      .select("id, file_name, media_type, sha256_original")
      .eq("conversation_id", selectedConv.id)
      .eq("estado", "aberto")
      .maybeSingle();
    // falha de leitura: mantém o que a tela já sabe (o servidor barra de novo)
    if (error) return;
    setPedidoAberto(
      data
        ? {
            id: data.id,
            fileName: data.file_name,
            kind: data.media_type as WhatsAppMediaKind,
            sha256: data.sha256_original,
          }
        : null,
    );
  }, [selectedConv.id]);

  useEffect(() => {
    void lerPedidoAberto();
  }, [lerPedidoAberto]);

  // a mensagem do pedido apareceu na conversa: ele entrou na fila
  const pedidoNaConversa = !!pedidoAberto && messages.some((m) => m.id === pedidoAberto.id);
  const pendenteAqui = pedidoNaConversa ? null : pedidoAberto;

  async function enviarConteudo(c: ConteudoPreparado) {
    const recusa = conferirConversa?.(selectedConv.id) ?? null;
    if (recusa) {
      toast.error(mensagemDeErroParaTela(recusa, "Não dá para enviar nesta conversa agora."));
      return;
    }
    setEtapa("enviando");
    try {
      // o servidor só responde "na fila" ou lança: não há um terceiro desfecho
      await sendMedia({
        data: {
          conversationId: selectedConv.id,
          shopId,
          pedidoId: c.pedidoId,
          fileName: c.fileName,
          mimeType: c.mimeType,
          dataBase64: c.dataBase64,
          caption: c.caption,
        },
      });
      setConteudo(null);
      setPedidoAberto(null);
      // só apaga se o rascunho não mudou desde o clique
      if (c.legenda) onLegendaEnviada(c.versaoDoClique);
      // como o texto: vai para a fila; o recibo aparece na mensagem
      toast.success("Arquivo adicionado à fila de envio.");
    } catch (err) {
      const mensagem = err instanceof Error ? err.message : "Falha ao enviar o arquivo.";
      if (recusaDefinitiva(mensagem)) {
        // o servidor confirmou que nada foi (nem vai) para a fila
        setConteudo(null);
        toast.error(mensagemDeErroParaTela(mensagem, "Falha ao enviar o arquivo."));
      } else {
        // só o motivo passa pelo tradutor; a instrução de repetir fica sempre
        const motivo = mensagemDeErroParaTela(mensagem, "Falha ao enviar o arquivo.");
        toast.error(
          `${/[.!?]$/.test(motivo) ? motivo : `${motivo}.`} Use "Repetir envio" para tentar de novo sem duplicar.`,
        );
      }
    } finally {
      setEtapa(null);
      // o banco diz como o pedido ficou
      void lerPedidoAberto();
    }
  }

  /*
   * Descartar resolve no banco: ou o pedido já está na fila (aparece na
   * conversa), ou fica cancelado de vez (nunca entra, o arquivo sai). Vale com
   * o envio em curso: o cancelamento usa a mesma trava da fila.
   */
  async function descartarPedido(pedido: PedidoAberto) {
    setEtapa("descartando");
    try {
      const res = await cancelMedia({
        data: { conversationId: selectedConv.id, shopId, pedidoId: pedido.id },
      });
      setConteudo(null);
      toast.success(
        res.estado === "enfileirado"
          ? "Esse arquivo já estava na fila de envio; ele aparece na conversa."
          : "Envio cancelado. Pode anexar outro arquivo.",
      );
    } catch (err) {
      toast.error(mensagemDeErroParaTela(err, "Não foi possível descartar agora. Tente de novo."));
    } finally {
      setEtapa(null);
      void lerPedidoAberto();
    }
  }

  function repetirPedido(pedido: PedidoAberto) {
    if (conteudo?.pedidoId === pedido.id) {
      void enviarConteudo(conteudo);
      return;
    }
    // sem o conteúdo (página recarregada, outra aba): escolher o MESMO arquivo,
    // que sobe com a chave deste pedido
    repetirPara.current = pedido;
    fileInputRef.current?.click();
  }

  async function handleFilePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Limpa o input já aqui: sem isso, escolher o mesmo arquivo de novo não
    // dispara `change` e o envio parece ignorado.
    e.target.value = "";
    // "Repetir" só vale para o pedido que ainda está aberto na tela (o seletor
    // pode ter sido cancelado antes, e o pedido resolvido depois)
    const repetindo =
      repetirPara.current && pendenteAqui && repetirPara.current.id === pendenteAqui.id
        ? pendenteAqui
        : null;
    repetirPara.current = null;
    if (!file) return;
    await processarArquivo(file, repetindo, false);
  }

  /*
   * O caminho de um arquivo escolhido: abrir (ou repetir) o pedido no banco,
   * preparar e enviar. `deNovo`: a pessoa pediu, explicitamente, para mandar
   * outra vez um arquivo que já foi enviado nesta conversa.
   */
  async function processarArquivo(file: File, repetindo: PedidoAberto | null, deNovo: boolean) {
    if (!(WHATSAPP_MEDIA_MIME_TYPES as readonly string[]).includes(file.type)) {
      toast.error("Formato não suportado. Envie imagem, vídeo MP4/WebM, áudio ou PDF.");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast.error(`Arquivo muito grande (máx. ${Math.floor(MAX_FILE_BYTES / 1_000_000)} MB).`);
      return;
    }
    // o servidor aceita até 200 caracteres no nome (z.max(200), contados como o JS conta)
    if (file.name.length > NOME_ARQUIVO_MAXIMO) {
      toast.error(
        `O nome do arquivo tem mais de ${NOME_ARQUIVO_MAXIMO} caracteres. Renomeie o arquivo e anexe de novo.`,
      );
      return;
    }

    const conversationId = selectedConv.id;
    // A legenda é o texto da caixa NO CLIQUE: lida depois dos awaits, uma
    // sugestão que chegasse durante o upload viraria legenda sem ninguém ter
    // decidido enviá-la.
    const legenda = draft;
    const versaoDoClique = versaoDoRascunho;
    // a mídia passa pela mesma trava do texto
    if (!envioLiberado) {
      toast.error("Ainda conferindo esta conversa. Tente de novo em instantes.");
      return;
    }
    // um pedido em aberto vem antes: o servidor devolveria o mesmo pedido
    if (pendenteAqui && !repetindo) {
      toast.error(
        `Há um envio em preparo nesta conversa ("${pendenteAqui.fileName}"). Repita ou descarte esse envio antes de anexar outro.`,
      );
      return;
    }
    const recusaInicial = conferirConversa?.(conversationId) ?? null;
    if (recusaInicial) {
      toast.error(
        mensagemDeErroParaTela(recusaInicial, "Não dá para enviar nesta conversa agora."),
      );
      return;
    }

    // passou nas validações: este anexo (ou o próprio "Enviar de novo")
    // substitui o aviso anterior DESTA conversa; um arquivo recusado acima não
    // o apaga, nem um anexo em outra conversa
    onAvisoDeMidia(null);
    setEtapa("preparando");
    let preparado: ConteudoPreparado;
    try {
      const sha256 = await impressaoSha256(new Uint8Array(await file.arrayBuffer()));
      let pedidoId: string;
      if (repetindo) {
        if (sha256 !== repetindo.sha256) {
          toast.error(
            `Este não é o arquivo deste envio. Escolha "${repetindo.fileName}" ou descarte o envio.`,
          );
          return;
        }
        pedidoId = repetindo.id;
      } else {
        // A chave nasce no banco e o pedido é aberto ANTES do preparo: outra
        // tela, outra aba ou um preparo atrasado encontram este pedido aberto
        // e não abrem outro com chave nova.
        const kind = mediaKindFor(file.type as WhatsAppMediaMimeType);
        const aberto = await openMedia({
          data: {
            conversationId,
            shopId,
            fileName: file.name,
            mimeType: file.type as WhatsAppMediaMimeType,
            kind,
            sha256,
            deNovo,
          },
        });
        if (!aberto.novo && aberto.estado === "enfileirado") {
          // o mesmo arquivo já foi para a fila nesta conversa (outra tela,
          // recarga ou abertura atrasada): não sai de novo sem a pessoa pedir
          onAvisoDeMidia({ fileName: aberto.fileName, file });
          return;
        }
        setPedidoAberto({
          id: aberto.pedidoId,
          fileName: aberto.fileName,
          kind: aberto.kind,
          sha256: aberto.sha256,
        });
        if (!aberto.novo) {
          toast.error(
            `Há um envio em preparo nesta conversa ("${aberto.fileName}"). Repita ou descarte esse envio antes de anexar outro.`,
          );
          return;
        }
        pedidoId = aberto.pedidoId;
      }
      // JPEG/PNG/WebP travel through the same bounded browser pipeline used by
      // the storefront. GIF keeps its animation and non-image media retains the
      // provider's existing 8 MB contract.
      const outboundFile = ["image/jpeg", "image/png", "image/webp"].includes(file.type)
        ? (
            await prepareBrowserImage(file, {
              allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
              maxInputBytes: MAX_FILE_BYTES,
              maxBytes: MAX_FILE_BYTES,
              targetBytes: 200 * 1024,
              compressToWebp: true,
            })
          ).file
        : file;
      preparado = {
        pedidoId,
        fileName: outboundFile.name,
        mimeType: outboundFile.type as WhatsAppMediaMimeType,
        dataBase64: await fileToBase64(outboundFile),
        // A legenda (capturada no clique) vai junto quando já existe texto.
        caption: legenda.trim() ? legenda.trim() : undefined,
        legenda,
        versaoDoClique,
      };
      setConteudo(preparado);
    } catch (err) {
      toast.error(mensagemDeErroParaTela(err, "Falha ao preparar o arquivo."));
      return;
    } finally {
      setEtapa(null);
    }
    await enviarConteudo(preparado);
  }

  return (
    <div className="flex flex-col h-full bg-background/50 backdrop-blur-sm">
      {/* Header */}
      <div className="p-4 border-b border-gold/10 flex items-center justify-between bg-card/30">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-full bg-gold/10 flex items-center justify-center text-gold-ink border border-gold/20">
            {selectedConv.contact_name?.[0] || selectedConv.phone[0]}
          </div>
          <div>
            <h3 className="font-semibold text-sm">
              {selectedConv.contact_name || selectedConv.phone}
            </h3>
            <p className="text-xs text-muted-foreground tracking-tighter">
              {isSofiaActive ? (
                <span className="flex items-center gap-1 text-status-info-fg">
                  <Bot className="h-3 w-3" /> Sofia no Controle
                </span>
              ) : isOwnedByMe ? (
                <span className="flex items-center gap-1 text-status-sucesso-fg">
                  <UserCircle2 className="h-3 w-3" /> Você está atendendo
                </span>
              ) : isOwnedByOther ? (
                <span className="flex items-center gap-1 text-status-aviso-fg">
                  <UserCircle2 className="h-3 w-3" /> Outro atendente está respondendo
                </span>
              ) : (
                <span className="flex items-center gap-1 text-status-aviso-fg">
                  <UserCircle2 className="h-3 w-3" /> Aguardando atendimento humano
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {isSofiaActive || (!isOwnedByMe && !isOwnedByOther) ? (
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs gap-1.5 border-gold/20 hover:border-gold/50"
              onClick={onAssume}
              disabled={handoffPending}
            >
              <Lock className="h-3 w-3" /> Assumir
            </Button>
          ) : isOwnedByMe ? (
            <Button
              size="sm"
              variant="outline"
              className="h-8 text-xs gap-1.5 border-status-sucesso/20 hover:border-status-sucesso/50"
              onClick={onRelease}
              disabled={handoffPending}
            >
              <Unlock className="h-3 w-3" /> Devolver p/ Sofia
            </Button>
          ) : (
            <Badge variant="outline" className="text-xs text-status-aviso-fg">
              Em atendimento
            </Badge>
          )}
        </div>
      </div>

      {/* Messages */}
      <div
        ref={scrollRef}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (el.scrollHeight - el.scrollTop - el.clientHeight < PERTO_DO_FIM) setNovaAbaixo(false);
        }}
        className="flex-1 overflow-y-auto p-4 space-y-4 custom-scrollbar [overflow-anchor:none]"
      >
        {anteriores?.haAnteriores ? (
          <div className="flex flex-col items-center gap-2 text-center">
            {anteriores.falhouAnteriores ? (
              <p role="alert" className="text-sm text-destructive">
                Não foi possível carregar as mensagens anteriores.
              </p>
            ) : null}
            <Button
              variant="outline"
              className="min-h-11"
              disabled={anteriores.carregandoAnteriores}
              onClick={anteriores.carregarAnteriores}
            >
              {anteriores.carregandoAnteriores
                ? "Carregando…"
                : anteriores.falhouAnteriores
                  ? "Tentar de novo"
                  : "Carregar mensagens anteriores"}
            </Button>
          </div>
        ) : null}
        {messages.map((msg) => (
          <div
            key={msg.id}
            data-mensagem
            className={cn(
              "flex w-full",
              msg.direction === "inbound" ? "justify-start" : "justify-end",
            )}
          >
            <div
              className={cn(
                "max-w-[80%] rounded-2xl px-4 py-2 shadow-sm text-sm relative",
                msg.direction === "inbound"
                  ? "bg-card border border-gold/5 text-foreground rounded-tl-none"
                  : msg.status === "failed"
                    ? "bg-destructive text-destructive-foreground rounded-tr-none"
                    : "bg-gold text-gold-foreground rounded-tr-none",
              )}
            >
              {msg.apagada_em ? (
                <span className="italic opacity-80">Mensagem apagada</span>
              ) : (
                (msg.body ?? (msg.media_type ? mediaLabel(msg.media_type) : ""))
              )}
              {!msg.apagada_em && msg.direction === "inbound" && msg.media_type === "audio" ? (
                <AudioRecebido
                  shopId={shopId}
                  conversationId={selectedConv.id}
                  messageId={msg.id}
                  transcrito={!!msg.body?.startsWith("🎙️")}
                />
              ) : null}
              <div
                className={cn(
                  "text-xs mt-1 flex items-center justify-end gap-1",
                  msg.direction === "inbound" ? "text-muted-foreground" : "text-white/70",
                )}
              >
                {formatTimeLocal(msg.created_at, fuso)}
                {msg.direction === "outbound" && msg.status === "queued" && (
                  <span className="inline-flex items-center gap-1" title="Na fila de envio">
                    <Clock3 className="h-3 w-3" />
                    {msg.error?.startsWith("delivery_confirmation_pending:")
                      ? "Confirmação pendente"
                      : "Na fila"}
                  </span>
                )}
                {msg.direction === "outbound" && msg.status === "sent" && (
                  <Check className="h-3 w-3" aria-label="Enviada" />
                )}
                {msg.direction === "outbound" && msg.status === "delivered" && (
                  <CheckCheck className="h-3 w-3 opacity-60" aria-label="Entregue" />
                )}
                {msg.direction === "outbound" && msg.status === "read" && (
                  <CheckCheck className="h-3 w-3 stroke-[3]" aria-label="Lida" />
                )}
                {msg.direction === "outbound" && msg.status === "failed" && (
                  <AlertCircle className="h-3 w-3" aria-label="Falhou" />
                )}
              </div>
              {msg.direction === "outbound" && msg.status === "failed" && (
                <div className="mt-2 border-t border-white/20 pt-2 text-xs">
                  <p>{doRamo(avisoDeEnvio(msg.error))}</p>
                  {/* mídia não se reenvia daqui: o botão mandaria só a legenda como texto. O que
                      pode ter saído também não: a pessoa confere antes */}
                  {messages.some((m) => m.id === idDoReenvio(msg.id)) ? (
                    <p className="mt-1">Reenviada mais abaixo.</p>
                  ) : msg.body &&
                    !msg.media_type &&
                    isOwnedByMe &&
                    avisoDeEnvio(msg.error) !== AVISO_DE_ENVIO_INCERTO ? (
                    <ReenviarMensagem
                      mensagem={{ id: msg.id, body: msg.body }}
                      conversationId={selectedConv.id}
                      shopId={shopId}
                      onRetry={onRetry}
                      disabled={sendPending}
                    />
                  ) : null}
                </div>
              )}
              {msg.direction === "outbound" &&
                msg.status === "queued" &&
                msg.error?.startsWith("delivery_confirmation_pending:") && (
                  <p className="mt-2 border-t border-white/20 pt-2 text-xs">
                    {doRamo(AVISO_DE_ENVIO_INCERTO)}
                  </p>
                )}
            </div>
          </div>
        ))}
      </div>
      {/* a região fica montada: o leitor de tela anuncia quando o botão entra */}
      <div aria-live="polite" className="flex shrink-0 justify-center">
        {novaAbaixo ? (
          <Button variant="secondary" className="my-2 min-h-11" onClick={irAoFim}>
            Mensagem nova: ir para o fim
          </Button>
        ) : null}
      </div>

      {/* Input */}
      <div className="p-4 bg-card/30 border-t border-gold/10">
        <div className="flex flex-col gap-2">
          {isOwnedByMe && (
            <div className="flex gap-2 mb-2">
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs gap-1 text-gold-ink hover:text-gold-ink hover:bg-gold/10"
                onClick={onSuggest}
                // durante o upload a caixa (e a legenda) está fechada
                disabled={suggestPending || ocupado}
              >
                <Sparkles className="h-3 w-3" /> Sugerir Resposta
              </Button>
            </div>
          )}

          {jaEnviadoAqui && !pendenteAqui && (
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-gold/30 bg-gold/5 px-3 py-2 text-xs">
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-gold-ink" aria-hidden="true" />
              {/* alert só no texto: anunciado ao aparecer (o envio NÃO saiu; a
                  pessoa decide), sem ler os botões junto */}
              <span role="alert" className="min-w-0 flex-1">
                Este arquivo já foi enviado nesta conversa (“
                <NomeDoArquivo nome={jaEnviadoAqui.fileName} />
                ”). Ele só sai de novo se você pedir.
              </span>
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                // só trava com um envio em curso: sem a posse ou com a conversa
                // ainda em conferência, o clique explica o motivo (nunca um
                // botão morto sem explicação)
                disabled={ocupado}
                onClick={() => void processarArquivo(jaEnviadoAqui.file, null, true)}
              >
                Enviar de novo
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="h-7 w-7"
                aria-label="Fechar aviso"
                onClick={() => onAvisoDeMidia(null)}
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
          )}

          {pendenteAqui && (
            <div
              role="status"
              className="flex flex-wrap items-center gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs"
            >
              <AlertCircle className="h-3.5 w-3.5 shrink-0 text-destructive" aria-hidden="true" />
              <span className="min-w-0 flex-1">
                {etapa === "enviando" || etapa === "preparando" ? (
                  <>
                    Enviando “<NomeDoArquivo nome={pendenteAqui.fileName} />
                    ”…
                  </>
                ) : conteudo?.pedidoId === pendenteAqui.id ? (
                  <>
                    Não confirmamos o envio de “<NomeDoArquivo nome={pendenteAqui.fileName} />
                    {doRamo("”. Repetir usa o mesmo pedido: o cliente não recebe duas vezes.")}
                  </>
                ) : (
                  <>
                    Há um envio em preparo nesta conversa: “
                    <NomeDoArquivo nome={pendenteAqui.fileName} />
                    ”. Repetir pede o mesmo arquivo de novo; Descartar cancela o envio.
                  </>
                )}
              </span>
              {/* sempre à vista (com o envio em curso, desabilitado): nunca some */}
              <Button
                size="sm"
                variant="outline"
                className="h-7 text-xs"
                // sem exigir a posse: a repetição de um pedido que já entrou na
                // fila é reconhecida pelo servidor mesmo depois de a posse mudar
                disabled={ocupado || !envioLiberado}
                onClick={() => repetirPedido(pendenteAqui)}
              >
                Repetir envio
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs"
                // também com o envio em curso: uma chamada pendurada não pode
                // travar a conversa (o cancelamento usa a mesma trava da fila)
                disabled={etapa === "descartando"}
                title="Confere no servidor: se o arquivo já entrou na fila, ele aparece na conversa; senão o envio é cancelado de vez."
                onClick={() => void descartarPedido(pendenteAqui)}
              >
                Descartar
              </Button>
            </div>
          )}

          <div className="flex items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              className="hidden"
              accept={WHATSAPP_MEDIA_MIME_TYPES.join(",")}
              onChange={handleFilePicked}
            />
            <Button
              size="icon"
              variant="ghost"
              className="h-9 w-9 text-muted-foreground hover:text-gold-ink shrink-0"
              onClick={() => fileInputRef.current?.click()}
              // com um envio de texto em curso, o rascunho ainda não foi limpo:
              // anexar agora mandaria o mesmo texto de novo, como legenda
              // com um pedido de mídia em aberto, o servidor devolveria o mesmo
              // pedido: primeiro Repetir ou Descartar (o aviso fica à vista)
              disabled={!isOwnedByMe || !envioLiberado || ocupado || sendPending || !!pendenteAqui}
              aria-label="Anexar arquivo"
              title={
                !isOwnedByMe
                  ? "Assuma o chat para enviar arquivos"
                  : pendenteAqui
                    ? "Há um envio em preparo nesta conversa: Repetir ou Descartar antes de anexar outro"
                    : "Anexar imagem, vídeo, áudio ou PDF (máx. 8 MB)"
              }
            >
              {ocupado ? (
                <Loader2 className="h-5 w-5 animate-spin" />
              ) : (
                <Paperclip className="h-5 w-5" />
              )}
            </Button>
            <Input
              placeholder={
                isOwnedByOther
                  ? "Outro atendente está respondendo..."
                  : !isOwnedByMe
                    ? "Assuma o chat para responder..."
                    : "Digite sua mensagem..."
              }
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              // trava também enquanto a mídia sobe: a legenda enviada é a que
              // estava na caixa no clique, e editar durante o envio divergiria
              disabled={!isOwnedByMe || sendPending || ocupado}
              onKeyDown={(e) =>
                e.key === "Enter" &&
                envioLiberado &&
                !sendPending &&
                !ocupado &&
                draft.trim() &&
                onSend()
              }
              className="bg-muted/30"
            />
            {/* Sem o microfone, o botão de enviar é sempre o mesmo — desabilitado
                enquanto não há texto, em vez de trocar por um botão inerte. */}
            <Button
              size="icon"
              className="h-9 w-9 bg-gold hover:bg-gold/90 text-gold-foreground shrink-0"
              onClick={onSend}
              // durante o upload a legenda já é este texto: enviar de novo duplicaria
              disabled={!isOwnedByMe || !envioLiberado || sendPending || ocupado || !draft.trim()}
              aria-label="Enviar mensagem"
            >
              <Send className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
