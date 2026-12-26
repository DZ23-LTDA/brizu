import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ExemploDoRelogio, NoSeuAparelho } from "@/components/horario/outro-relogio";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { quandoNaLoja } from "@/lib/cliente/fuso-da-loja";
import {
  chamarLink,
  porqueNaoRemarcou,
  type HorarioDoLink,
  type HorarioLivre,
} from "@/lib/link-do-horario";
import { diaNaLoja, hojeNaLoja } from "@/lib/shop-clock";

/** Escolha de novo dia e hora, sem conta; grava só depois de confirmar. */
export function Remarcar({
  token,
  horario,
  onPronto,
  onFechar,
}: {
  token: string;
  horario: HorarioDoLink;
  /** a tela principal relê: o horário (remarcado ou não) ou o link que morreu */
  onPronto: (novo: HorarioDoLink | null, remarcou: boolean) => void;
  onFechar: () => void;
}) {
  const [dia, setDia] = useState(() => diaNaLoja(horario.inicio, horario.fuso));
  const [livres, setLivres] = useState<HorarioLivre[] | null>(null);
  const [aviso, setAviso] = useState<string | null>(null);
  const [escolhido, setEscolhido] = useState<HorarioLivre | null>(null);
  const [enviando, setEnviando] = useState(false);

  // o botão "Remarcar" some ao abrir: o foco entra na escolha (e volta a ela
  // quando o horário é recusado e a lista recarrega)
  const titulo = useRef<HTMLHeadingElement>(null);
  useEffect(() => titulo.current?.focus(), []);

  // trocar de data depressa: a resposta atrasada não sobrescreve a lista nova
  const vez = useRef(0);
  const descartar = useCallback(() => void vez.current++, []);

  const carregar = useCallback(
    async (quando: string) => {
      const minha = ++vez.current;
      setLivres(null);
      try {
        const r = await chamarLink("horarios", token, { dia: quando });
        if (minha !== vez.current) return;
        if (r.situacao === "horarios") return setLivres(r.horarios);
        // deixou de poder (ou o link morreu): a tela principal explica
        if (r.situacao === "ok") return onPronto(r.horario, false);
        if (r.situacao === "invalido") return onPronto(null, false);
        setAviso("Muitas tentativas. Aguarde alguns minutos.");
      } catch {
        if (minha !== vez.current) return;
        setAviso("Não foi possível carregar os horários.");
      }
      setLivres([]);
    },
    [token, onPronto],
  );

  useEffect(() => {
    void carregar(dia);
    // fechou a escolha: o que ainda estiver a caminho não conta mais
    return descartar;
  }, [dia, carregar, descartar]);

  async function remarcar(inicio: string) {
    setEnviando(true);
    setAviso(null);
    try {
      const r = await chamarLink("remarcar", token, { inicio });
      if (r.situacao === "ok") return onPronto(r.horario, true);
      if (r.situacao === "invalido") return onPronto(null, false);
      setAviso(
        r.situacao === "recusado"
          ? porqueNaoRemarcou(r.motivo)
          : "Muitas tentativas. Aguarde alguns minutos.",
      );
      if (r.situacao === "recusado") {
        titulo.current?.focus();
        void carregar(dia);
      }
    } catch {
      setAviso("Não foi possível remarcar agora. Toque de novo.");
    } finally {
      setEnviando(false);
    }
  }

  return (
    <section className="mt-4 border-t pt-4" aria-labelledby="remarcar-titulo">
      <h2
        ref={titulo}
        tabIndex={-1}
        id="remarcar-titulo"
        className="text-base font-semibold outline-none"
      >
        Escolha o novo horário
      </h2>
      <div className="mt-2 space-y-1">
        <Label htmlFor="remarcar-dia">Nova data</Label>
        <Input
          id="remarcar-dia"
          type="date"
          value={dia}
          min={hojeNaLoja(new Date(), horario.fuso)}
          onChange={(e) => {
            if (!e.target.value) return;
            setAviso(null);
            setDia(e.target.value);
          }}
        />
      </div>
      {aviso && (
        <p className="mt-3 rounded-md bg-muted px-3 py-2 text-sm" role="alert">
          {aviso}
        </p>
      )}
      <div className="mt-3 min-h-24">
        {livres === null ? (
          <div className="flex justify-center p-4" role="status" aria-label="Buscando horários">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" />
          </div>
        ) : livres.length === 0 ? (
          <p className="text-sm text-muted-foreground">Sem horários livres nesta data.</p>
        ) : (
          <div className="space-y-2">
            <ExemploDoRelogio inicio={livres[0]?.inicio} fuso={horario.fuso} />
            <div className="grid grid-cols-3 gap-2">
              {livres.map((h) => (
                <Button
                  key={h.inicio}
                  type="button"
                  variant="outline"
                  disabled={enviando}
                  onClick={() => setEscolhido(h)}
                >
                  {h.rotulo}
                </Button>
              ))}
            </div>
          </div>
        )}
      </div>
      <Button type="button" variant="ghost" className="mt-2 w-full" onClick={onFechar}>
        Manter o horário atual
      </Button>

      <AlertDialog open={escolhido !== null} onOpenChange={(v) => !v && setEscolhido(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remarcar para este horário?</AlertDialogTitle>
            <AlertDialogDescription>
              {/* a data sai do próprio horário escolhido, nunca do campo */}
              {escolhido && quandoNaLoja(escolhido.inicio, horario.fuso)}
            </AlertDialogDescription>
            {escolhido && <NoSeuAparelho inicio={escolhido.inicio} fuso={horario.fuso} />}
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Voltar</AlertDialogCancel>
            <AlertDialogAction onClick={() => escolhido && void remarcar(escolhido.inicio)}>
              Remarcar
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
