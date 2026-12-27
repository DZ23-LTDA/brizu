/**
 * Plataforma (super_admin): prazos de retenção da LGPD. Por quanto tempo ficam
 * os dados que a lei manda guardar depois que a loja apaga os dados de um
 * cliente. Nada é apagado enquanto o prazo não for APROVADO aqui; aprovar faz a
 * rotina diária passar a apagar o que venceu (sem volta), por isso pede
 * confirmação. Salvar sem aprovar guarda o número como proposta.
 */
import { useServerFn } from "@tanstack/react-start";
import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { dataCurta } from "@/lib/lgpd/datas";
import {
  definirPrazoDeRetencao,
  listarPrazosDeRetencao,
  MESES_MAXIMO,
  MESES_MINIMO,
  PRAZO_SEM_PERMISSAO,
  type CategoriaDePrazo,
  type PrazoDeRetencao,
} from "@/lib/lgpd/prazos.functions";
import {
  mensagemDoErroDePrazo,
  mesesDoCampo,
  PRAZO_PEDE_SEGUNDO_FATOR,
  quantosMeses,
  SOBRE_A_CATEGORIA,
} from "@/lib/lgpd/textos-dos-prazos";
import { tempoEmMeses } from "@/lib/lgpd/textos-dos-pedidos";

type Estado =
  | { tipo: "carregando" }
  | { tipo: "erro"; mensagem: string }
  | { tipo: "sem_permissao" }
  | { tipo: "segundo_fator" }
  | { tipo: "pronto"; prazos: PrazoDeRetencao[] };

export function PrazosDeRetencao() {
  const listar = useServerFn(listarPrazosDeRetencao);
  const definir = useServerFn(definirPrazoDeRetencao);
  const [estado, setEstado] = useState<Estado>({ tipo: "carregando" });
  const [campos, setCampos] = useState<Record<string, string>>({});
  const [salvando, setSalvando] = useState<{
    categoria: CategoriaDePrazo;
    aprovar: boolean;
  } | null>(null);
  // aprovar (a rotina passa a apagar) ou salvar proposta por cima de um prazo aprovado (a
  // rotina para de apagar): os dois mudam o que a rotina faz, por isso pedem confirmação
  const [confirmando, setConfirmando] = useState<{
    categoria: CategoriaDePrazo;
    meses: number;
    aprovar: boolean;
  } | null>(null);

  // depois de salvar uma categoria, só o campo dela volta ao valor do banco: o que foi
  // digitado nas outras fica; e a releitura não troca a lista por "carregando" nem por erro
  const carregar = useCallback(
    async (salva?: CategoriaDePrazo) => {
      if (!salva) setEstado({ tipo: "carregando" });
      try {
        const prazos = await listar();
        const doBanco = Object.fromEntries(prazos.map((p) => [p.categoria, String(p.meses)]));
        setCampos((c) =>
          salva ? { ...doBanco, ...c, [salva]: doBanco[salva] ?? c[salva] ?? "" } : doBanco,
        );
        setEstado({ tipo: "pronto", prazos });
      } catch (e) {
        const mensagem = mensagemDoErroDePrazo((e as Error).message);
        if (salva) {
          toast.error(`O prazo foi salvo, mas não conseguimos atualizar a lista. ${mensagem}`);
          return;
        }
        if (mensagem === PRAZO_SEM_PERMISSAO) setEstado({ tipo: "sem_permissao" });
        else if (mensagem === PRAZO_PEDE_SEGUNDO_FATOR) setEstado({ tipo: "segundo_fator" });
        else setEstado({ tipo: "erro", mensagem });
      }
    },
    [listar],
  );

  useEffect(() => {
    void carregar();
  }, [carregar]);

  async function salvar(categoria: CategoriaDePrazo, meses: number, aprovar: boolean) {
    setConfirmando(null);
    setSalvando({ categoria, aprovar });
    try {
      const novo = await definir({ data: { categoria, meses, aprovar } });
      // a resposta do banco já é o estado confirmado: a tela mostra ela na hora, mesmo que
      // a releitura logo abaixo falhe
      setEstado((e) =>
        e.tipo === "pronto"
          ? {
              ...e,
              prazos: e.prazos.map((p) =>
                p.categoria === novo.categoria ? { ...novo, aprovado_por_email: null } : p,
              ),
            }
          : e,
      );
      setCampos((c) => ({ ...c, [novo.categoria]: String(novo.meses) }));
      toast.success(
        novo.situacao === "aprovado"
          ? `Prazo aprovado: ${tempoEmMeses(novo.meses)}. A rotina diária passa a apagar o que venceu.`
          : "Prazo salvo como proposta. Nada é apagado enquanto não for aprovado.",
      );
      await carregar(categoria);
    } catch (e) {
      toast.error(mensagemDoErroDePrazo((e as Error).message));
    } finally {
      setSalvando(null);
    }
  }

  return (
    <section aria-labelledby="titulo-prazos" className="space-y-3 border-t pt-6">
      <div>
        <h2 id="titulo-prazos" className="text-xl font-semibold">
          Prazos de retenção
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Por quanto tempo ficam os dados que a lei manda guardar depois que o estabelecimento apaga
          os dados de um cliente. Nada é apagado enquanto o prazo não for aprovado. Depois de
          aprovado, uma rotina diária apaga o que venceu, e isso não volta.
        </p>
      </div>
      <div aria-live="polite">
        {estado.tipo === "carregando" && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> Carregando os prazos…
          </p>
        )}
        {estado.tipo === "sem_permissao" && (
          <Card className="p-5 text-sm text-muted-foreground">{PRAZO_SEM_PERMISSAO}</Card>
        )}
        {estado.tipo === "segundo_fator" && (
          <Card className="space-y-2 p-5 text-sm">
            <p>{PRAZO_PEDE_SEGUNDO_FATOR}</p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => window.location.reload()}
            >
              Recarregar a página
            </Button>
          </Card>
        )}
        {estado.tipo === "erro" && (
          <Card className="space-y-2 p-5 text-sm">
            <p className="text-destructive">{estado.mensagem}</p>
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              onClick={() => void carregar()}
            >
              Tentar carregar os prazos de novo
            </Button>
          </Card>
        )}
        {estado.tipo === "pronto" && estado.prazos.length === 0 && (
          <Card className="p-5 text-sm text-muted-foreground">Nenhum prazo cadastrado.</Card>
        )}
        {estado.tipo === "pronto" && estado.prazos.length > 0 && (
          <ul className="space-y-3">
            {estado.prazos.map((p) => {
              const sobre = SOBRE_A_CATEGORIA[p.categoria];
              const campo = campos[p.categoria] ?? "";
              const meses = mesesDoCampo(campo);
              const idCampo = `prazo-${p.categoria}`;
              const idAjuda = `${idCampo}-ajuda`;
              // um salvamento por vez: enquanto um está em voo, os botões de todas desligam
              const ocupado = salvando !== null;
              const salvandoProposta = salvando?.categoria === p.categoria && !salvando.aprovar;
              const salvandoAprovacao = salvando?.categoria === p.categoria && salvando.aprovar;
              const mudou = meses !== null && meses !== p.meses;
              return (
                <li key={p.categoria}>
                  <Card className="space-y-3 p-4">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="font-medium">{sobre.titulo}</h3>
                        <p className="text-xs text-muted-foreground">{sobre.texto}</p>
                      </div>
                      {p.situacao === "aprovado" ? (
                        <Badge>Aprovado</Badge>
                      ) : (
                        <Badge variant="secondary">Proposta, não aprovado</Badge>
                      )}
                    </div>
                    <p className="text-sm">
                      {p.situacao === "aprovado"
                        ? `Em vigor: ${quantosMeses(p.meses)}. Aprovado em ${p.aprovado_em ? dataCurta(p.aprovado_em) : "—"}${p.aprovado_por_email ? ` por ${p.aprovado_por_email}` : ""}.`
                        : `Proposta: ${quantosMeses(p.meses)}. Enquanto não for aprovado, nada desta categoria é apagado.`}
                    </p>
                    <div className="space-y-1">
                      <Label htmlFor={idCampo}>Prazo em meses</Label>
                      <Input
                        id={idCampo}
                        inputMode="numeric"
                        className="max-w-40"
                        value={campo}
                        disabled={ocupado}
                        aria-describedby={idAjuda}
                        aria-invalid={meses === null}
                        onChange={(e) =>
                          setCampos((c) => ({ ...c, [p.categoria]: e.target.value }))
                        }
                      />
                      <p
                        id={idAjuda}
                        className={
                          meses === null
                            ? "text-xs text-destructive"
                            : "text-xs text-muted-foreground"
                        }
                      >
                        {meses === null
                          ? `Digite um número inteiro de ${MESES_MINIMO} a ${MESES_MAXIMO}.`
                          : `Equivale a ${tempoEmMeses(meses)}.`}
                      </p>
                    </div>
                    <div className="flex flex-col gap-2 sm:flex-row">
                      <Button
                        type="button"
                        variant="outline"
                        className="min-h-11"
                        disabled={ocupado || meses === null || !mudou}
                        onClick={() => {
                          if (meses === null) return;
                          if (p.situacao === "aprovado")
                            setConfirmando({ categoria: p.categoria, meses, aprovar: false });
                          else void salvar(p.categoria, meses, false);
                        }}
                        aria-busy={salvandoProposta}
                      >
                        {salvandoProposta && (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        )}
                        Salvar como proposta
                      </Button>
                      <Button
                        type="button"
                        className="min-h-11"
                        disabled={
                          ocupado || meses === null || (p.situacao === "aprovado" && !mudou)
                        }
                        aria-busy={salvandoAprovacao}
                        onClick={() =>
                          meses !== null &&
                          setConfirmando({ categoria: p.categoria, meses, aprovar: true })
                        }
                      >
                        {salvandoAprovacao && (
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                        )}
                        Aprovar {quantosMeses(meses ?? p.meses)}
                      </Button>
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      <AlertDialog open={confirmando !== null} onOpenChange={(o) => !o && setConfirmando(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmando?.aprovar ? "Aprovar" : "Suspender a aprovação e propor"}{" "}
              {confirmando ? quantosMeses(confirmando.meses) : ""} para{" "}
              {confirmando ? SOBRE_A_CATEGORIA[confirmando.categoria].titulo.toLowerCase() : ""}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmando?.aprovar
                ? "Na próxima execução da rotina diária (de madrugada), o que passou desse prazo é apagado de vez, em todos os estabelecimentos. O que for apagado não volta. O prazo aprovado também aparece para os clientes e para os estabelecimentos."
                : "O prazo aprovado deixa de valer: enquanto o novo número for só proposta, a rotina diária para de apagar nesta categoria, e clientes e estabelecimentos deixam de ver um prazo. Para voltar a apagar, aprove de novo."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-11">Voltar</AlertDialogCancel>
            <AlertDialogAction
              className="min-h-11"
              onClick={() =>
                confirmando &&
                void salvar(confirmando.categoria, confirmando.meses, confirmando.aprovar)
              }
            >
              {confirmando?.aprovar ? "Aprovar prazo" : "Suspender e salvar proposta"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
