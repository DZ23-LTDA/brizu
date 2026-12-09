import { MessageCircle, X } from "lucide-react";
import { useState, useEffect } from "react";
import { MARCA } from "@/lib/marca";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { LogoMarca } from "@/components/logo-marca";
import { useRouterState } from "@tanstack/react-router";
import { emRotaDeVitrine } from "@/lib/vitrine-isolada";

export function FloatingWhatsApp() {
  // vitrine isolada (G1): na página da loja o contato é o da loja, não o suporte do Brizu
  const naVitrine = useRouterState({
    select: (s) => emRotaDeVitrine(s.matches.map((m) => m.routeId)),
  });
  if (naVitrine) return null;
  return <BotaoDeSuporte />;
}

function BotaoDeSuporte() {
  const [isVisible, setIsVisible] = useState(false);
  const [showTooltip, setShowTooltip] = useState(false);
  const shouldReduceMotion = useReducedMotion();

  useEffect(() => {
    const timer = setTimeout(() => {
      setIsVisible(true);
      setTimeout(() => setShowTooltip(true), 2000);
    }, 3000);
    return () => clearTimeout(timer);
  }, []);

  const phoneNumber = MARCA.whatsappSuporte;
  const message = "Olá! Vim pelo site Brizu e gostaria de atendimento. [origem:BRIZU]";
  const url = `https://wa.me/${phoneNumber}?text=${encodeURIComponent(message)}`;

  return (
    <aside aria-label="Suporte ao cliente">
      <div className="fixed bottom-6 right-6 z-[60] flex flex-col items-end gap-4 pointer-events-none md:bottom-32 lg:bottom-6">
        <AnimatePresence>
          {isVisible && showTooltip && (
            <motion.div
              initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, x: 20, scale: 0.8 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, scale: 0.8 }}
              className="pointer-events-auto hidden bg-card rounded-2xl p-4 shadow-2xl border border-border max-w-[240px] relative mb-2 sm:block"
              role="alert"
            >
              <button
                onClick={() => setShowTooltip(false)}
                className="absolute -top-2 -right-2 h-6 w-6 rounded-full bg-surface border border-border flex items-center justify-center text-muted-foreground hover:text-foreground transition-colors focus:outline-none focus:ring-2 focus:ring-gold"
                aria-label="Fechar aviso de suporte"
              >
                <X className="h-3 w-3" />
              </button>
              <div className="text-xs font-bold text-status-sucesso-fg mb-1">Suporte Online</div>
              <div className="text-sm font-medium text-card-foreground leading-tight">
                Olá! Tem alguma dúvida sobre a plataforma? Fale comigo agora.
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <AnimatePresence>
          {isVisible && (
            <motion.a
              href={url}
              target="_blank"
              rel="noopener noreferrer"
              initial={shouldReduceMotion ? { opacity: 0 } : { opacity: 0, y: 20, scale: 0.5 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              whileHover={shouldReduceMotion ? {} : { scale: 1.1 }}
              whileTap={shouldReduceMotion ? {} : { scale: 0.9 }}
              className="pointer-events-auto h-16 w-16 bg-white border border-black/5 rounded-full flex items-center justify-center shadow-2xl transition-colors relative group"
              aria-label="Falar conosco no WhatsApp"
            >
              <LogoMarca marca="whatsapp" className="h-9 w-9" />
              {!shouldReduceMotion && (
                <span
                  className="absolute inset-0 rounded-full bg-whatsapp animate-ping opacity-20 group-hover:hidden motion-reduce:hidden"
                  aria-hidden="true"
                />
              )}
            </motion.a>
          )}
        </AnimatePresence>
      </div>
    </aside>
  );
}
