import { Link } from "@tanstack/react-router";
import { ChevronLeft, ChevronRight, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/*
 * Topo da home: foto de ponta a ponta que troca entre três telas. Título, texto e botão
 * entram e saem um de cada vez (classes .carrossel-* em src/styles.css); o que vem em
 * children (a busca) fica parado. Trocar foto ou degradê exige medir o contraste de novo
 * (data-conferido="home-hero", tests/support/contraste-na-tela.ts).
 */

const INTERVALO_MS = 6000;

const atraso = (ms: number) => ({ "--atraso": `${ms}ms` }) as CSSProperties;

const BOTAO =
  "carrossel-peca mt-5 inline-flex min-h-11 items-center rounded-full border border-white/40 px-6 font-semibold text-white hover:bg-white hover:text-marinho focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white";

const TELAS: { id: string; texto: ReactNode }[] = [
  {
    id: "clientes",
    texto: (
      <>
        <h2 className="carrossel-peca titulo-hero" style={atraso(0)}>
          Agende beleza, estética e bem-estar <span className="text-gold">perto de você.</span>
        </h2>
        <p
          className="carrossel-peca mt-5 max-w-xl text-lg leading-relaxed text-white/80 max-sm:hidden"
          style={atraso(140)}
        >
          Cabelo, barba, unhas, estética, tattoo e massagem, para homens e mulheres. Veja serviços e
          horários livres e agende em poucos toques.
        </p>
      </>
    ),
  },
  {
    id: "negocios",
    texto: (
      <>
        <h2 className="carrossel-peca titulo-hero" style={atraso(0)}>
          Falta sem aviso <span className="text-gold">custa caro.</span>
        </h2>
        <p
          className="carrossel-peca mt-5 max-w-xl text-lg leading-relaxed text-white/80 max-sm:hidden"
          style={atraso(140)}
        >
          Para o seu negócio: agenda online para o cliente marcar sozinho, sem você responder
          mensagem.
        </p>
        <Link to="/planos" className={BOTAO} style={atraso(300)}>
          Conhecer os planos
        </Link>
      </>
    ),
  },
  {
    id: "categorias",
    texto: (
      <>
        <h2 className="carrossel-peca titulo-hero" style={atraso(0)}>
          Para cada estilo, <span className="text-gold">um especialista.</span>
        </h2>
        <p
          className="carrossel-peca mt-5 max-w-xl text-lg leading-relaxed text-white/80 max-sm:hidden"
          style={atraso(140)}
        >
          Barbearia, salão, unhas, estética, massagem, tattoo e mais. Escolha o que combina com
          você.
        </p>
        <a href="#seg-titulo" className={BOTAO} style={atraso(300)}>
          Explorar categorias
        </a>
      </>
    ),
  },
];

// no celular a foto fica numa faixa abaixo do cabeçalho, sem texto por cima: as pessoas aparecem
// (fora da faixa, o fundo é o bg-marinho da seção em routes/index.tsx)
const foto = (visivel: boolean, recorte = "max-sm:object-[72%_30%]") =>
  cn(
    "absolute inset-0 -z-20 h-full w-full object-cover motion-safe:transition-opacity motion-safe:duration-700",
    "max-sm:bottom-auto max-sm:top-32 max-sm:h-60",
    recorte,
    visivel ? "opacity-100" : "opacity-0",
  );

export function CarrosselDaHome({ children }: { children?: ReactNode }) {
  const [{ atual, anterior, sentido }, setPosicao] = useState<{
    atual: number;
    anterior: number | null;
    sentido: 1 | -1;
  }>({ atual: 0, anterior: null, sentido: 1 });
  const [pausado, setPausado] = useState(false);
  const [sobre, setSobre] = useState(false);
  const [foco, setFoco] = useState(false);
  // as outras fotos só são pedidas depois da hidratação: não disputam com a primeira
  const [montado, setMontado] = useState(false);
  useEffect(() => setMontado(true), []);
  const toque = useRef<number | null>(null);

  const ir = (destino: number, direcao?: 1 | -1) =>
    setPosicao((p) => {
      const novo = (destino + TELAS.length) % TELAS.length;
      if (novo === p.atual) return p;
      return { atual: novo, anterior: p.atual, sentido: direcao ?? (novo > p.atual ? 1 : -1) };
    });

  // quem pede menos movimento começa parado; pode ligar pelo botão
  useEffect(() => {
    const menos = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!menos) return;
    if (menos.matches) setPausado(true);
    const mudou = () => setPausado(menos.matches);
    menos.addEventListener?.("change", mudou);
    return () => menos.removeEventListener?.("change", mudou);
  }, []);

  useEffect(() => {
    if (pausado || sobre || foco) return;
    const relogio = setTimeout(() => ir(atual + 1, 1), INTERVALO_MS);
    return () => clearTimeout(relogio);
  }, [atual, pausado, sobre, foco]);

  const controle =
    "h-11 w-11 rounded-full bg-background text-foreground shadow-md hover:bg-background/90";

  return (
    <div
      role="group"
      aria-roledescription="carrossel"
      aria-label="Destaques"
      data-conferido="home-hero"
      className="relative isolate overflow-clip pb-10 pt-32 max-sm:pt-80 sm:pt-40"
      style={{ "--sentido": sentido } as CSSProperties}
      // o foco em qualquer parte para a troca; no botão de tocar, não (seria impossível retomar)
      onFocus={(e) => setFoco(!(e.target as HTMLElement).closest("[data-tocar]"))}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFoco(false);
      }}
    >
      <img
        src="/marketing/brizu/home-clientes-1600.webp"
        srcSet="/marketing/brizu/home-clientes-900.webp 900w, /marketing/brizu/home-clientes-1600.webp 1600w"
        sizes="100vw"
        width={1600}
        height={900}
        alt="Homem fazendo a barba e mulher cuidando do cabelo, lado a lado, num salão iluminado"
        aria-hidden={atual !== 0}
        fetchPriority="high"
        className={foto(atual === 0)}
      />
      {montado && (
        <>
          <img
            src="/marketing/brizu/home-negocios-1600.webp"
            srcSet="/marketing/brizu/home-negocios-900.webp 900w, /marketing/brizu/home-negocios-1600.webp 1600w"
            sizes="100vw"
            width={1600}
            height={900}
            alt="Um homem e uma mulher conferindo juntos o tablet na recepção do estúdio"
            aria-hidden={atual !== 1}
            fetchPriority="low"
            className={foto(atual === 1)}
          />
          <img
            src="/marketing/brizu/home-categorias-1600.webp"
            srcSet="/marketing/brizu/home-categorias-900.webp 900w, /marketing/brizu/home-categorias-1600.webp 1600w"
            sizes="100vw"
            width={1600}
            height={900}
            alt="Homem recebendo massagem no rosto e mulher fazendo as unhas, num estúdio de estética"
            aria-hidden={atual !== 2}
            fetchPriority="low"
            className={foto(atual === 2, "max-sm:object-[86%_30%]")}
          />
        </>
      )}
      <div
        aria-hidden="true"
        className="absolute inset-0 -z-10 bg-gradient-to-r from-marinho/95 via-marinho/[0.93] to-marinho/30 max-sm:bottom-auto max-sm:top-32 max-sm:h-60 max-sm:bg-gradient-to-b max-sm:from-transparent max-sm:from-50% max-sm:via-marinho/50 max-sm:via-65% max-sm:to-marinho max-sm:to-80%"
      />
      {/* com o mouse no texto ou na busca, a tela não troca */}
      <div onMouseEnter={() => setSobre(true)} onMouseLeave={() => setSobre(false)}>
        <div
          className="mx-auto grid w-full max-w-6xl px-4 text-white"
          aria-live={pausado || foco ? "polite" : "off"}
          onTouchStart={(e) => {
            toque.current = e.touches[0]?.clientX ?? null;
          }}
          onTouchEnd={(e) => {
            const fim = e.changedTouches[0]?.clientX;
            if (toque.current === null || fim === undefined) return;
            const delta = fim - toque.current;
            toque.current = null;
            if (Math.abs(delta) > 50) ir(atual + (delta < 0 ? 1 : -1), delta < 0 ? 1 : -1);
          }}
        >
          {TELAS.map((tela, i) => (
            <div
              key={tela.id}
              role="group"
              aria-roledescription="slide"
              aria-label={`${i + 1} de ${TELAS.length}`}
              inert={i !== atual}
              data-estado={i === atual ? "ativo" : i === anterior ? "saindo" : "oculto"}
              data-anima={i === atual && anterior !== null ? "" : undefined}
              className="carrossel-tela"
            >
              <div className="max-w-2xl">{tela.texto}</div>
            </div>
          ))}
        </div>

        <div className="mx-auto w-full max-w-6xl px-4">{children}</div>
      </div>

      <div className="mx-auto mt-8 flex w-full max-w-6xl items-center gap-1 px-4">
        <Button
          type="button"
          size="icon"
          className={controle}
          aria-label="Destaque anterior"
          onClick={() => ir(atual - 1, -1)}
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </Button>
        <div className="flex items-center rounded-full bg-background px-1 shadow-md">
          {TELAS.map((tela, i) => (
            <button
              key={tela.id}
              type="button"
              aria-label={`Ir para o destaque ${i + 1}`}
              aria-current={i === atual}
              onClick={() => ir(i)}
              className="grid h-11 w-11 place-items-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold-ink"
            >
              <span
                aria-hidden="true"
                className={cn(
                  "block h-3 rounded-full",
                  i === atual ? "w-6 bg-foreground" : "w-3 bg-muted-foreground",
                )}
              />
            </button>
          ))}
        </div>
        <Button
          type="button"
          size="icon"
          className={controle}
          aria-label="Próximo destaque"
          onClick={() => ir(atual + 1, 1)}
        >
          <ChevronRight className="h-5 w-5" aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="icon"
          className={controle}
          aria-label={pausado ? "Tocar o carrossel" : "Pausar o carrossel"}
          data-tocar=""
          onClick={() => setPausado((v) => !v)}
        >
          {pausado ? (
            <Play className="h-5 w-5" aria-hidden="true" />
          ) : (
            <Pause className="h-5 w-5" aria-hidden="true" />
          )}
        </Button>
      </div>
    </div>
  );
}
