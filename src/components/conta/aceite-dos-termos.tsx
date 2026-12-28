import { useContext, useEffect, useRef, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { FileText, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  aceitarTermos,
  faltaAceitar,
  lerMeusTermos,
  telaDoAceite,
  type MeusTermos,
} from "@/lib/conta/aceite-dos-termos";
import { CHAVE_DO_PRAZO, diaDoPrazo } from "@/lib/conta/prazo-dos-termos";
import { logger } from "@/lib/infra/logger";

const lista = new Intl.ListFormat("pt-BR", { type: "conjunction" });

function emNomeDeQuem(t: MeusTermos): string {
  if (t.faltam_lojas.length === 0) return "Li e aceito os Termos de Uso";
  const nomes = lista.format(t.faltam_lojas.map((l) => l.nome));
  return `Li e aceito os Termos de Uso${t.falta_eu ? ", por mim e" : ""} em nome de ${nomes}`;
}

/**
 * Pede o aceite na primeira entrada, no estabelecimento novo e na versão nova (20261124003477). Fica no alto da tela e não
 * tapa nem trava nada: quem está no meio de um horário aceita, ou deixa para depois, sem perder o que escolheu.
 * `lojas` muda quando a pessoa ganha um estabelecimento, e aí se pergunta de novo; null = a lista está sendo lida.
 */
export function AceiteDosTermos({ userId, lojas }: { userId: string; lojas: string | null }) {
  const consultas = useContext(QueryClientContext);
  const [termos, setTermos] = useState<MeusTermos | null>(null);
  const [marcado, setMarcado] = useState(false);
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const donoDaTela = useRef(userId);
  donoDaTela.current = userId;
  // a releitura da lista não desmarca o que a pessoa já marcou
  const lidas = useRef(lojas);
  if (lojas !== null) lidas.current = lojas;
  const chave = lidas.current;
  // na criação do estabelecimento, espera ele existir: um aceite só, pela pessoa e por ele
  const criando = useRouterState({ select: (s) => s.location.pathname === "/comecar" });

  useEffect(() => {
    if (chave === null) return;
    let ativo = true;
    setTermos(null);
    setMarcado(false);
    setErro(null);
    lerMeusTermos()
      .then((t) => ativo && setTermos(t))
      .catch((falha) => logger.warn("[termos] pendência não consultada", falha));
    return () => {
      ativo = false;
    };
  }, [userId, chave]);

  if (criando || !faltaAceitar(termos)) return null;
  const mudou = termos.ja_aceitou && termos.falta_eu;

  async function aceitar(t: MeusTermos) {
    if (ocupado || !marcado) return;
    setOcupado(true);
    setErro(null);
    try {
      await aceitarTermos(
        t.versao,
        telaDoAceite(t),
        t.faltam_lojas.map((l) => l.id),
      );
      if (donoDaTela.current !== userId) return;
      setTermos(null);
      // a tela de recebimentos, se estiver aberta, deixa de dizer que a venda parou
      void consultas?.invalidateQueries({ queryKey: [CHAVE_DO_PRAZO] });
      toast.success("Aceite registrado.");
    } catch (falha) {
      logger.warn("[termos] aceite recusado", falha);
      // a versão pode ter mudado, ou só parte ter passado: a tela volta com o que falta de verdade
      const agora = await lerMeusTermos().catch(() => t);
      if (donoDaTela.current !== userId) return;
      setTermos(agora);
      setMarcado(false);
      setErro(
        agora && agora.versao !== t.versao
          ? "Os termos mudaram agora. Leia a versão nova antes de aceitar."
          : "Não foi possível registrar o aceite. Tente de novo.",
      );
    } finally {
      setOcupado(false);
    }
  }

  return (
    <section
      aria-labelledby="aceite-dos-termos"
      className="m-3 grid gap-3 rounded-md border border-border bg-surface p-3 text-sm sm:p-4"
    >
      <div className="flex items-start gap-3">
        <FileText className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0">
          <h2 id="aceite-dos-termos" className="font-semibold">
            {mudou ? "Os Termos de Uso mudaram" : "Falta o seu aceite dos Termos de Uso"}
          </h2>
          {mudou && <p className="text-muted-foreground">{termos.resumo}</p>}
          {termos.faltam_lojas.map(
            (l) =>
              l.venda_para_em && (
                <p key={l.id} className="break-words">
                  {Date.parse(l.venda_para_em) <= Date.now()
                    ? `A venda online de ${l.nome} parou em ${diaDoPrazo(l.venda_para_em, l.fuso)}. Ela volta na hora do aceite.`
                    : `Sem o aceite, a venda online de ${l.nome} para em ${diaDoPrazo(l.venda_para_em, l.fuso)}.`}
                </p>
              ),
          )}
          <a
            href={`/termos?versao=${termos.versao}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center underline"
          >
            Ler os Termos de Uso<span className="sr-only"> (abre em outra aba)</span>
          </a>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex min-w-0 flex-1 basis-60 items-center gap-3">
          <Checkbox
            id="aceito-os-termos"
            checked={marcado}
            onCheckedChange={(sim) => setMarcado(sim === true)}
          />
          <Label
            htmlFor="aceito-os-termos"
            className="flex min-h-11 min-w-0 items-center font-normal leading-snug break-words"
          >
            {emNomeDeQuem(termos)}
          </Label>
        </div>
        <Button
          className="min-h-11"
          disabled={!marcado || ocupado}
          onClick={() => void aceitar(termos)}
        >
          {ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />}
          Aceitar os termos
        </Button>
      </div>
      {erro && (
        <p role="alert" className="text-destructive">
          {erro}
        </p>
      )}
    </section>
  );
}
