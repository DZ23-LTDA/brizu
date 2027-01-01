import { useQuery } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { DEFAULT_TZ } from "@/lib/comum/datetime";
import { platformRotinas } from "@/lib/plataforma/platform-centers.functions";

export type Rotina = {
  nome: string;
  titulo: string;
  perde: string;
  prazo_minutos: number;
  terminou_em: string | null;
  atrasada: boolean;
  falhas: number;
};

const VIGIA = "brizu-vigia-das-rotinas";
/** A conferência roda de 5 em 5 minutos: três rodadas sem fim bom e a tela já não prova nada sozinha. */
const CONFERENCIA_VELHA_MS = 15 * 60_000;

const quando = (iso: string) =>
  new Date(iso).toLocaleString("pt-BR", {
    timeZone: DEFAULT_TZ,
    dateStyle: "short",
    timeStyle: "short",
  });

/** Nunca "Em dia" sem ter terminado bem uma vez. */
function situacao(r: Rotina) {
  if (r.atrasada) return { texto: "Atrasada", variante: "destructive" as const };
  if (!r.terminou_em) return { texto: "Aguardando a primeira vez", variante: "secondary" as const };
  if (r.falhas > 0) {
    const texto = `Terminou com ${r.falhas} ${r.falhas === 1 ? "falha" : "falhas"}`;
    return { texto, variante: "secondary" as const };
  }
  return { texto: "Em dia", variante: "outline" as const };
}

function UltimaConferencia({ rotinas, agora }: { rotinas: Rotina[]; agora: Date }) {
  const fim = rotinas.find((r) => r.nome === VIGIA)?.terminou_em;
  if (fim && agora.getTime() - Date.parse(fim) <= CONFERENCIA_VELHA_MS) {
    return (
      <p className="text-sm text-muted-foreground">Última conferência automática: {quando(fim)}</p>
    );
  }
  return (
    <div
      role="alert"
      className="rounded-lg border border-destructive bg-destructive/10 p-4 text-sm"
    >
      <p className="font-semibold">
        {fim ? "A conferência automática está parada" : "A conferência automática ainda não rodou"}
      </p>
      <p>
        {fim ? `Última vez: ${quando(fim)}. ` : ""}
        Sem ela, uma rotina parada só aparece quando alguém abre esta lista.
      </p>
    </div>
  );
}

export function ListaDeRotinas({
  rotinas,
  lendo,
  erro,
  onTentar,
  agora,
}: {
  rotinas: Rotina[] | undefined;
  lendo: boolean;
  erro: boolean;
  onTentar: () => void;
  agora: Date;
}) {
  if (erro) {
    return <AvisoDeErro mensagem="Não foi possível ler as rotinas." onTentar={onTentar} />;
  }
  if (lendo || !rotinas) {
    return (
      <Card role="status" className="p-6 text-sm text-muted-foreground">
        Carregando as rotinas…
      </Card>
    );
  }
  if (rotinas.length === 0) {
    return (
      <Card className="p-6 text-center text-sm text-muted-foreground">
        Nenhuma rotina cadastrada.
      </Card>
    );
  }
  const atrasadas = rotinas.filter((r) => r.atrasada).length;
  return (
    <div className="space-y-3">
      <UltimaConferencia rotinas={rotinas} agora={agora} />
      <p className="text-sm">
        {atrasadas === 0
          ? `Nenhuma rotina atrasada entre ${rotinas.length}.`
          : `${atrasadas} ${atrasadas === 1 ? "rotina atrasada" : "rotinas atrasadas"} de ${rotinas.length}.`}
      </p>
      <Card className="p-4">
        <ul className="divide-y divide-border">
          {rotinas.map((r) => {
            const { texto, variante } = situacao(r);
            return (
              <li key={r.nome} className="space-y-1 py-3">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-medium">{r.titulo}</h2>
                  <Badge variant={variante}>{texto}</Badge>
                </div>
                <p className="text-sm">{r.perde}</p>
                <p className="break-words text-xs text-muted-foreground">
                  {r.terminou_em
                    ? `Terminou bem pela última vez: ${quando(r.terminou_em)}`
                    : "Ainda não terminou nenhuma vez"}{" "}
                  · {r.nome}
                </p>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}

/** Abrir a aba também confere os prazos no banco (e põe no sino o que estiver atrasado). */
export function RotinasDaPlataforma() {
  const ler = useServerFn(platformRotinas);
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ["platform-rotinas"],
    queryFn: () => ler(),
    refetchInterval: 60_000,
  });
  return (
    <ListaDeRotinas
      rotinas={data}
      lendo={isLoading}
      erro={isError}
      onTentar={() => void refetch()}
      agora={new Date()}
    />
  );
}
