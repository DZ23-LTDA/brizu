import { Link } from "@tanstack/react-router";
import { EMPRESA, MARCA } from "@/lib/infra/marca";
import { abrirPreferenciasDeCookies } from "@/lib/conta/consentimento";
import { ShieldCheck, Lock, RefreshCw, Headphones, Globe, ArrowRightLeft } from "lucide-react";
import { BrizuLogo, BrizuWordmark } from "@/components/ui/BrandIdentity";
import { cn } from "@/lib/utils";
import { ALVO_TOQUE_RELATIVO } from "@/lib/ui/alvo-toque";

/** Links da barra de baixo: texto pequeno; em tela de toque, 44 × 44 px. */
const LINK_BARRA =
  "text-xs text-white/60 hover:text-gold transition-colors font-medium any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:min-w-11 any-pointer-coarse:items-center";

export function PublicFooter() {
  return (
    <footer className="bg-marinho text-white border-t border-white/5 pt-16 pb-28 sm:pb-36 relative overflow-hidden">
      {/* Background Noise Effect Sutil */}
      <div className="absolute inset-0 bg-noise pointer-events-none opacity-[0.05]" />

      <div className="mx-auto max-w-7xl px-6 relative z-10">
        {/* BLOCO 1 — CONTEÚDO PRINCIPAL */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr_1fr] gap-x-12 gap-y-10 mb-12">
          {/* Coluna 1: Logo & Info */}
          <div className="space-y-6">
            <Link to="/" className={cn("flex items-center gap-3 group", ALVO_TOQUE_RELATIVO)}>
              <BrizuLogo
                size={40}
                className="shadow-lg shadow-black/20 transition-transform group-hover:scale-105"
              />
              <BrizuWordmark size="md" tone="dark" />
            </Link>

            <p className="text-white/70 text-sm leading-relaxed max-w-xs">
              Agenda, clientes, WhatsApp e vitrine para salões, barbearias, estética, massagem e
              terapias. Atendimento individual, com hora marcada.
            </p>

            {/* Redes sociais do Brizu: entram quando os perfis existirem (os do Barber saíram). */}
            {/* Razão social e CNPJ ficam só na linha de baixo do rodapé (EMPRESA). */}
          </div>

          {/* Coluna 2: Produto */}
          <FooterCol
            title="Produto"
            links={[
              { to: "/funcionalidades", label: "Funcionalidades" },
              { to: "/planos", label: "Planos" },
              { to: "/sou-cliente", label: "Agendar agora" },
              { to: "/blog", label: "Blog" },
            ]}
          />

          {/* Coluna 3: Suporte */}
          <FooterCol
            title="Suporte"
            links={[
              { to: "/faq", label: "FAQ" },
              { to: "/ajuda", label: "Central de Ajuda" },
              { to: "/contato", label: "Falar com Consultor" },
            ]}
          />

          {/* Coluna 4: Empresa/Legal */}
          <FooterCol
            title="Empresa/Legal"
            links={[
              { to: "/sobre", label: "Quem Somos" },
              { to: "/termos", label: "Termos" },
              { to: "/politica", label: "Privacidade" },
              { to: "/lgpd", label: "LGPD" },
            ]}
          />
        </div>

        {/* BLOCO 2 — FAIXA DE CONFIANÇA */}
        <div className="py-6 border-y border-white/5 mb-8">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-y-4 gap-x-2">
            <TrustBadge icon={<ShieldCheck className="h-4 w-4" />} label="LGPD" />
            <TrustBadge icon={<Lock className="h-4 w-4" />} label="Conexão segura (HTTPS)" />
            <TrustBadge
              icon={<RefreshCw className="h-4 w-4" />}
              label="Dados isolados por empresa"
            />
            <TrustBadge icon={<Headphones className="h-4 w-4" />} label="Suporte Humano" />
            <TrustBadge icon={<Globe className="h-4 w-4" />} label="Pagamento pela Stripe" />
            <TrustBadge
              icon={<ArrowRightLeft className="h-4 w-4" />}
              label="Teste grátis, sem cartão"
            />
          </div>
        </div>

        {/* BLOCO 3 — BARRA FINAL */}
        <div className="flex flex-col md:flex-row items-center justify-between gap-6 py-2">
          <span className="text-xs text-white/55 font-medium">
            {/* o ano pode virar entre o servidor e o navegador (31/12 → 1/1) */}
            <span suppressHydrationWarning>© {new Date().getFullYear()}</span> Brizu. Todos os
            direitos reservados.
          </span>

          <a
            href={`mailto:${MARCA.emailContato}`}
            className={cn(LINK_BARRA, "underline underline-offset-4 decoration-white/10")}
          >
            {MARCA.emailContato}
          </a>

          <a
            href={`https://wa.me/${MARCA.whatsappSuporte}`}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(LINK_BARRA, "underline underline-offset-4 decoration-white/10")}
          >
            WhatsApp {MARCA.whatsappSuporteExibicao}
          </a>

          <button
            type="button"
            onClick={abrirPreferenciasDeCookies}
            className={cn(LINK_BARRA, "underline underline-offset-4 decoration-white/10")}
          >
            Preferências de cookies
          </button>

          <span className="text-xs text-white/55 font-medium">
            {EMPRESA.razaoSocial}, CNPJ {EMPRESA.cnpj}
          </span>
        </div>
      </div>
    </footer>
  );
}

function FooterCol({
  title,
  links,
}: {
  title: string;
  links: ReadonlyArray<{ to: string; label: string }>;
}) {
  return (
    <div className="space-y-4">
      <h2 className="text-[12px] font-bold text-gold">{title}</h2>
      {/* em tela de toque cada link tem 44 px de altura (o espaço já está nele) */}
      <ul className="space-y-2.5 any-pointer-coarse:space-y-0">
        {links.map((l) => (
          <li key={l.to}>
            <Link
              to={l.to}
              className="text-[13px] text-white/70 hover:text-gold transition-colors inline-block focus-visible:text-gold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-gold any-pointer-coarse:inline-flex any-pointer-coarse:min-h-11 any-pointer-coarse:min-w-11 any-pointer-coarse:items-center"
            >
              {l.label}
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TrustBadge({ icon, label }: { icon: React.ReactNode; label: string }) {
  return (
    <div className="flex items-center justify-center lg:justify-start gap-2.5 text-white/50 hover:text-gold transition-colors group cursor-default">
      <span className="text-gold/80 group-hover:text-gold transition-colors">{icon}</span>
      <span className="text-xs font-bold whitespace-nowrap">{label}</span>
    </div>
  );
}
