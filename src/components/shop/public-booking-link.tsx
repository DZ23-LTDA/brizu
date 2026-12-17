import { useMemo, useState } from "react";
import { Copy, Check, Share2, ExternalLink } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { buildPublicProfileUrl } from "@/lib/infra/public-url";

export interface PublicBookingLinkProps {
  slug: string;
  shopName?: string;
  /** id do texto visível que nomeia o campo do link para o leitor de tela. */
  rotuladoPor: string;
  /** Compacta (texto + ações em linha única) para usar em cards. */
  compact?: boolean;
  /**
   * `false` quando o perfil ainda não está publicado ("Aparecer no marketplace"
   * desligado ou plano inativo): o link existe, mas abre "não encontrado" até lá.
   * Aproximação do filtro da projeção pública (que também exige claim_status
   * 'claimed', o padrão de toda loja). Loja vinda de pré-cadastro reivindicado sai
   * da projeção de lojas, mas o perfil do pré-cadastro usa o mesmo slug, então o
   * link continua abrindo. (Revisão do Codex, 2026-11-23.)
   */
  publicado?: boolean;
}

export function PublicBookingLink({
  slug,
  shopName,
  rotuladoPor,
  compact = false,
  publicado = true,
}: PublicBookingLinkProps) {
  const [copied, setCopied] = useState(false);
  // Link curto da empresa (brizu.com.br/<slug>): abre a página com foto, serviços e
  // botão de agendar, e mostra a foto da empresa na prévia do WhatsApp e das redes.
  const url = useMemo(() => buildPublicProfileUrl(slug), [slug]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      toast.success("Link copiado");
      setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Não foi possível copiar");
    }
  }

  async function share() {
    const shareData = {
      title: shopName ? `Agendar em ${shopName}` : "Agendar horário",
      text: shopName ? `Agende seu horário em ${shopName}` : "Agende seu horário",
      url,
    };
    try {
      if (typeof navigator !== "undefined" && "share" in navigator) {
        await (navigator as Navigator & { share: (d: ShareData) => Promise<void> }).share(
          shareData,
        );
      } else {
        await copy();
      }
    } catch {
      /* user cancelled */
    }
  }

  return (
    <div className={compact ? "flex flex-wrap items-center gap-2" : "space-y-2"}>
      <Input
        readOnly
        aria-labelledby={rotuladoPor}
        value={url}
        onFocus={(e) => e.currentTarget.select()}
        className={compact ? "flex-1 min-w-[220px] font-mono text-xs" : "font-mono text-xs"}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" onClick={copy}>
          {copied ? <Check className="h-4 w-4 mr-1.5" /> : <Copy className="h-4 w-4 mr-1.5" />}
          {copied ? "Copiado" : "Copiar"}
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={share}>
          <Share2 className="h-4 w-4 mr-1.5" />
          Compartilhar
        </Button>
        <Button type="button" variant="outline" size="sm" asChild>
          <a href={url} target="_blank" rel="noreferrer">
            <ExternalLink className="h-4 w-4 mr-1.5" />
            Abrir
          </a>
        </Button>
      </div>
      {!publicado && (
        <p className="w-full text-xs text-status-aviso-fg" role="status">
          Sua página ainda não está publicada: o link só abre depois que você ligar “Aparecer no
          marketplace” em Ajustes e o plano estiver ativo.
        </p>
      )}
    </div>
  );
}
