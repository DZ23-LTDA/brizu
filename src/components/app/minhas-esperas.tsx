import { useEffect, useRef, useState } from "react";

import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { toast } from "@/lib/aviso";
import { minhasEsperas, sairDaFila, type Espera } from "@/lib/cliente/fila-de-espera";

const diaPorExtenso = (dia: string) =>
  new Date(`${dia}T12:00:00Z`).toLocaleDateString("pt-BR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });

/** Os avisos de vaga que a pessoa pediu, com a saída. Sem pedido, não ocupa a tela. */
export function MinhasEsperas() {
  const [esperas, setEsperas] = useState<Espera[] | null>(null);
  const [erro, setErro] = useState(false);
  const [saindo, setSaindo] = useState<string | null>(null);
  const [tentativa, setTentativa] = useState(0);
  const titulo = useRef<HTMLHeadingElement>(null);
  // saindo do último pedido, a seção fica: o foco precisa de onde pousar
  const [saiu, setSaiu] = useState(false);

  useEffect(() => {
    let cancelado = false;
    setErro(false);
    minhasEsperas()
      .then((lista) => {
        if (!cancelado) setEsperas(lista);
      })
      .catch(() => {
        if (!cancelado) setErro(true);
      });
    return () => {
      cancelado = true;
    };
  }, [tentativa]);

  async function sair(id: string) {
    setSaindo(id);
    try {
      await sairDaFila(id);
      // o botão some: o foco vai ao título, em vez de cair no começo da página
      titulo.current?.focus();
      setSaiu(true);
      setEsperas((lista) => lista?.filter((e) => e.id !== id) ?? null);
      toast.success("Você saiu da lista de espera.");
    } catch {
      toast.error("Não foi possível sair da lista agora. Tente de novo.");
    } finally {
      setSaindo(null);
    }
  }

  if (erro) {
    return (
      <AvisoDeErro
        mensagem="Não foi possível ver as suas listas de espera."
        onTentar={() => setTentativa((n) => n + 1)}
      />
    );
  }
  if (!esperas || (!esperas.length && !saiu)) return null;

  return (
    <section aria-labelledby="minhas-esperas" className="space-y-2">
      <h2 id="minhas-esperas" ref={titulo} tabIndex={-1} className="titulo-subsecao outline-none">
        Esperando vaga
      </h2>
      <p className="text-sm text-muted-foreground">
        {esperas.length
          ? "Se abrir vaga, mandamos um aviso pelo WhatsApp. A vaga é de quem reservar primeiro."
          : "Você não está mais em nenhuma lista de espera."}
      </p>
      {esperas.map((e) => (
        <Card key={e.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div className="min-w-0 text-sm">
            <p className="font-medium first-letter:uppercase">{diaPorExtenso(e.dia)}</p>
            <p className="text-muted-foreground [overflow-wrap:anywhere]">
              {[e.servico, e.profissional ?? "Qualquer profissional", e.estabelecimento]
                .filter(Boolean)
                .join(", ")}
            </p>
            {e.avisada && (
              <p className="text-muted-foreground">
                Já abriu uma vaga neste dia. Se não deu, você continua na lista.
              </p>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={saindo !== null}
            aria-label={`Sair da lista de ${diaPorExtenso(e.dia)}, ${e.estabelecimento}`}
            onClick={() => void sair(e.id)}
          >
            Sair da lista
          </Button>
        </Card>
      ))}
    </section>
  );
}
