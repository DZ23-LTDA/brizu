import { useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";

import { cn } from "@/lib/utils";
import { Message, Conv } from "./types";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { sendWhatsAppMedia } from "@/lib/whatsapp-media.functions";
import { prepareBrowserImage } from "@/lib/media/browser-image-upload";
import {
  WHATSAPP_MEDIA_MIME_TYPES,
  type WhatsAppMediaKind,
  type WhatsAppMediaMimeType,
} from "@/lib/whatsapp-media-content";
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
} from "lucide-react";

/*
 * Anexos: o botão do clipe agora envia de verdade.
 * Ele chama `sendWhatsAppMedia`, que sobe o arquivo para o Storage privado e
 * dispara pela Evolution API — o mesmo caminho que já existia no servidor e não
 * tinha nenhuma UI ligada nele. A mensagem enviada aparece sozinha na lista: a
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
  selectedConv: Conv;
  /** loja que a tela está operando: vai ao servidor junto com a conversa */
  shopId: string;
  currentUserId: string | null;
  messages: Message[];
  draft: string;
  setDraft: (val: string) => void;
  onSend: () => void;
  onRetry: (body: string) => void;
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
}

export function ChatWindow({
  selectedConv,
  shopId,
  currentUserId,
  messages,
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
}: ChatWindowProps) {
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
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  async function handleFilePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    // Limpa o input já aqui: sem isso, escolher o mesmo arquivo de novo não
    // dispara `change` e o envio parece ignorado.
    e.target.value = "";
    if (!file) return;

    if (!(WHATSAPP_MEDIA_MIME_TYPES as readonly string[]).includes(file.type)) {
      toast.error("Formato não suportado. Envie imagem, vídeo MP4/WebM, áudio ou PDF.");
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast.error(`Arquivo muito grande (máx. ${Math.floor(MAX_FILE_BYTES / 1_000_000)} MB).`);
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
    const recusaInicial = conferirConversa?.(conversationId) ?? null;
    if (recusaInicial) {
      toast.error(recusaInicial);
      return;
    }

    setUploading(true);
    try {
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
      const dataBase64 = await fileToBase64(outboundFile);
      const mime = outboundFile.type as WhatsAppMediaMimeType;
      const recusa = conferirConversa?.(conversationId) ?? null;
      if (recusa) {
        toast.error(recusa);
        return;
      }
      // A legenda (capturada no clique) vai junto quando já existe texto.
      const res = await sendMedia({
        data: {
          conversationId,
          shopId,
          fileName: outboundFile.name,
          mimeType: mime,
          dataBase64,
          caption: legenda.trim() ? legenda.trim() : undefined,
          kind: mediaKindFor(mime),
        },
      });
      if (res.ok) {
        // só apaga se o rascunho não mudou desde o clique
        if (legenda) onLegendaEnviada(versaoDoClique);
        toast.success("Arquivo enviado");
      } else {
        toast.error(`Falha ao enviar: ${res.error ?? "erro desconhecido"}`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Falha ao enviar o arquivo");
    } finally {
      setUploading(false);
    }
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
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4 custom-scrollbar">
        {messages.map((msg) => (
          <div
            key={msg.id}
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
              {msg.body ?? (msg.media_type ? mediaLabel(msg.media_type) : "")}
              <div
                className={cn(
                  "text-xs mt-1 flex items-center justify-end gap-1",
                  msg.direction === "inbound" ? "text-muted-foreground" : "text-white/70",
                )}
              >
                {new Date(msg.created_at).toLocaleTimeString([], {
                  hour: "2-digit",
                  minute: "2-digit",
                })}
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
                  <p>{msg.error || "O provedor não confirmou o envio."}</p>
                  {msg.body && isOwnedByMe && (
                    <button
                      type="button"
                      className="mt-1 font-semibold underline underline-offset-2"
                      onClick={() => onRetry(msg.body!)}
                      disabled={sendPending}
                    >
                      Tentar novamente
                    </button>
                  )}
                </div>
              )}
              {msg.direction === "outbound" &&
                msg.status === "queued" &&
                msg.error?.startsWith("delivery_confirmation_pending:") && (
                  <p className="mt-2 border-t border-white/20 pt-2 text-xs">
                    O provedor pode ter recebido esta mensagem. A equipe deve reconciliar o envio; o
                    sistema não repetirá automaticamente para evitar duplicidade.
                  </p>
                )}
            </div>
          </div>
        ))}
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
                disabled={suggestPending || uploading}
              >
                <Sparkles className="h-3 w-3" /> Sugerir Resposta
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
              disabled={!isOwnedByMe || !envioLiberado || uploading || sendPending}
              aria-label="Anexar arquivo"
              title={
                !isOwnedByMe
                  ? "Assuma o chat para enviar arquivos"
                  : "Anexar imagem, vídeo, áudio ou PDF (máx. 8 MB)"
              }
            >
              {uploading ? (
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
              disabled={!isOwnedByMe || sendPending || uploading}
              onKeyDown={(e) =>
                e.key === "Enter" &&
                envioLiberado &&
                !sendPending &&
                !uploading &&
                draft.trim() &&
                onSend()
              }
              className="bg-muted/30 border-gold/10 focus-visible:ring-gold/50"
            />
            {/* Sem o microfone, o botão de enviar é sempre o mesmo — desabilitado
                enquanto não há texto, em vez de trocar por um botão inerte. */}
            <Button
              size="icon"
              className="h-9 w-9 bg-gold hover:bg-gold/90 text-gold-foreground shrink-0"
              onClick={onSend}
              // durante o upload a legenda já é este texto: enviar de novo duplicaria
              disabled={!isOwnedByMe || !envioLiberado || sendPending || uploading || !draft.trim()}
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
