import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { RotateCw } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { estaInstalado } from "@/lib/infra/pwa-install";

/** Quanto a tela precisa descer (já com a resistência) para soltar e atualizar. */
const LIMIAR = 60;
const MAXIMO = 90;
/** Rede que não responde: a roda não fica girando para sempre. */
const ESPERA_MAXIMA = 15_000;

/**
 * Atualiza a tela puxando para baixo, só no app instalado e a partir do topo (no navegador vale
 * o recarregar dele). O botão "Atualizar" faz o mesmo e está sempre ali.
 */
export function PuxarParaAtualizar({
  titulo,
  aoAtualizar,
  children,
}: {
  titulo: ReactNode;
  aoAtualizar: () => Promise<boolean>;
  children: ReactNode;
}) {
  const area = useRef<HTMLDivElement>(null);
  const [puxado, setPuxado] = useState(0);
  const [atualizando, setAtualizando] = useState(false);
  const ocupado = useRef(false);
  const acao = useRef(aoAtualizar);
  acao.current = aoAtualizar;
  // quem saiu da tela no meio da leitura não recebe aviso sobre ela
  const montado = useRef(true);
  useEffect(() => {
    montado.current = true;
    return () => {
      montado.current = false;
    };
  }, []);

  const atualizar = useCallback(async () => {
    if (ocupado.current) return;
    ocupado.current = true;
    setAtualizando(true);
    let prazo: ReturnType<typeof setTimeout> | undefined;
    const fim = await Promise.race([
      acao.current().catch(() => false),
      new Promise<"demorou">((avisar) => {
        prazo = setTimeout(() => avisar("demorou"), ESPERA_MAXIMA);
      }),
    ]);
    clearTimeout(prazo);
    ocupado.current = false;
    if (!montado.current) return;
    setAtualizando(false);
    // a leitura segue: se a resposta chegar depois, a lista muda sozinha
    if (fim === "demorou")
      toast.info("Está demorando. A tela se atualiza quando a internet responder.");
    else if (fim) toast.success("Tela atualizada.");
    else toast.error("Não foi possível atualizar. Verifique a internet e tente de novo.");
  }, []);

  useEffect(() => {
    const no = area.current;
    if (!no || !estaInstalado()) return;
    const raiz = document.documentElement;
    const anterior = raiz.style.overscrollBehaviorY;
    // sem isto o app instalado no Android recarregaria a página inteira junto
    raiz.style.overscrollBehaviorY = "contain";

    let inicio: { x: number; y: number } | null = null;
    let distancia = 0;
    const comecar = (e: TouchEvent) => {
      const noTopo = window.scrollY <= 0 && !ocupado.current && e.touches.length === 1;
      inicio = noTopo ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
      distancia = 0;
    };
    const mover = (e: TouchEvent) => {
      if (!inicio) return;
      const dx = e.touches[0].clientX - inicio.x;
      const dy = e.touches[0].clientY - inicio.y;
      // gesto de lado, para cima, com dois dedos ou já rolando: é rolagem comum
      if (e.touches.length > 1 || window.scrollY > 0 || (!distancia && Math.abs(dx) > dy)) {
        inicio = null;
        distancia = 0;
      } else {
        distancia = Math.max(0, Math.min(dy / 2, MAXIMO));
        if (distancia && e.cancelable) e.preventDefault();
      }
      setPuxado(distancia);
    };
    const soltar = (e: TouchEvent) => {
      if (inicio && distancia >= LIMIAR && e.type === "touchend") void atualizar();
      inicio = null;
      distancia = 0;
      setPuxado(0);
    };

    no.addEventListener("touchstart", comecar, { passive: true });
    no.addEventListener("touchmove", mover, { passive: false });
    no.addEventListener("touchend", soltar);
    no.addEventListener("touchcancel", soltar);
    return () => {
      raiz.style.overscrollBehaviorY = anterior;
      no.removeEventListener("touchstart", comecar);
      no.removeEventListener("touchmove", mover);
      no.removeEventListener("touchend", soltar);
      no.removeEventListener("touchcancel", soltar);
    };
  }, [atualizar]);

  return (
    <div ref={area} className="min-h-[60dvh]">
      <div
        aria-hidden="true"
        className="pointer-events-none flex justify-center overflow-hidden"
        style={{ height: atualizando ? 40 : puxado }}
      >
        <RotateCw
          className={`mt-2 h-6 w-6 shrink-0 text-primary ${atualizando ? "animate-spin" : ""}`}
          style={atualizando ? undefined : { rotate: `${puxado * 4}deg` }}
        />
      </div>
      {atualizando ? (
        <p role="status" className="sr-only">
          Atualizando…
        </p>
      ) : null}
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          {titulo}
          <Button
            variant="ghost"
            size="sm"
            className="min-h-11 shrink-0"
            aria-disabled={atualizando}
            onClick={() => void atualizar()}
          >
            <RotateCw aria-hidden="true" /> Atualizar
          </Button>
        </div>
        {children}
      </div>
    </div>
  );
}
