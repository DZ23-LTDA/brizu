import { Link } from "@tanstack/react-router";
import { EMPRESA, MARCA } from "@/lib/marca";
import { abrirPreferenciasDeCookies } from "@/lib/consentimento";
import {
  ShieldCheck,
  Lock,
  RefreshCw,
  Headphones,
  CheckCircle2,
  Globe,
  ArrowRightLeft,
} from "lucide-react";
import { BrizuLogo, BrizuWordmark } from "@/components/ui/BrandIdentity";
import { cn } from "@/lib/utils";

export function PublicFooter() {
  return (
    <footer className="bg-[#141B2D] text-white border-t border-white/5 pt-16 pb-8 relative overflow-hidden">
      {/* Background Noise Effect Sutil */}
      <div className="absolute inset-0 bg-noise pointer-events-none opacity-[0.05]" />

      <div className="mx-auto max-w-7xl px-6 relative z-10">
        {/* BLOCO 1 — CONTEÚDO PRINCIPAL */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-[1.5fr_1fr_1fr_1fr] gap-x-12 gap-y-10 mb-12">
          {/* Coluna 1: Logo & Info */}
          <div className="space-y-6">
            <Link to="/" className="flex items-center gap-3 group">
              <BrizuLogo
                size={40}
                className="shadow-lg shadow-black/20 transition-transform group-hover:scale-105"
              />
              <BrizuWordmark size="md" tone="dark" />
            </Link>

            <p className="text-white/70 text-sm leading-relaxed max-w-xs">
              Agenda, clientes, WhatsApp e vitrine para salões, barbearias, estética, academias,
              terapias e cursos. Tudo num lugar só.
            </p>

            {/* Redes sociais do Brizu: entram quando os perfis existirem (os do Barber saíram). */}

            <div className="text-[11px] text-white/50 leading-relaxed font-medium uppercase tracking-wider">
              LEANDRO MARCOS PRADO LTDA
              <br />
              CNPJ 64.339.333/0001-22
              <br />
              Águas Lindas de Goiás — GO
            </div>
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
              { to: "/ajuda", label: "Central Ajuda" },
              { to: "/contato", label: "Falar Consultor" },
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
            <TrustBadge icon={<ShieldCheck className="h-4 w-4" />} label="LGPD Compliant" />
            <TrustBadge icon={<Lock className="h-4 w-4" />} label="SSL Seguro" />
            <TrustBadge icon={<RefreshCw className="h-4 w-4" />} label="Backup Diário" />
            <TrustBadge icon={<Headphones className="h-4 w-4" />} label="Suporte Humano" />
            <TrustBadge icon={<Globe className="h-4 w-4" />} label="Dados no Brasil" />
            <TrustBadge icon={<ArrowRightLeft className="h-4 w-4" />} label="Migração Grátis" />
          </div>
        </div>

        {/* BLOCO 3 — BARRA FINAL */}
        <div className="flex flex-col md:flex-row items-center justify-between gap-6 py-2">
          <span className="text-[11px] text-white/55 font-medium">
            © {new Date().getFullYear()} Brizu. Todos os direitos reservados.
          </span>

          <a
            href={`mailto:${MARCA.emailContato}`}
            className="text-[11px] text-white/60 hover:text-gold transition-colors font-medium underline underline-offset-4 decoration-white/10"
          >
            {MARCA.emailContato}
          </a>

          <a
            href={`https://wa.me/${MARCA.whatsappSuporte}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-[11px] text-white/60 hover:text-gold transition-colors font-medium underline underline-offset-4 decoration-white/10"
          >
            WhatsApp {MARCA.whatsappSuporteExibicao}
          </a>

          <button
            type="button"
            onClick={abrirPreferenciasDeCookies}
            className="text-[11px] text-white/60 hover:text-gold transition-colors font-medium underline underline-offset-4 decoration-white/10"
          >
            Preferências de cookies
          </button>

          <span className="text-[11px] text-white/55 font-medium">
            {EMPRESA.razaoSocial} · CNPJ {EMPRESA.cnpj}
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
      <h2 className="text-[12px] font-bold uppercase tracking-[0.08em] text-gold">{title}</h2>
      <ul className="space-y-2.5">
        {links.map((l) => (
          <li key={l.to}>
            <Link
              to={l.to}
              className="text-[13px] text-white/70 hover:text-gold transition-colors inline-block outline-none focus-visible:text-gold"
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
      <span className="text-[10px] font-bold uppercase tracking-wider whitespace-nowrap">
        {label}
      </span>
    </div>
  );
}
