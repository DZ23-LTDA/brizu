import { useEffect, useId, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  JANELA_FALTAS_SEM_REGISTRO_DIAS,
  faltasSemRegistro,
  recordNoShow,
} from "@/lib/financeiro/revenue-protection.functions";
import { registrarFaltaPendente } from "@/lib/marcar-falta";
import { formatDateBR, formatTimeBR } from "@/lib/comum/format";
import { logger } from "@/lib/infra/logger";
import { resumoDoErro } from "@/lib/infra/resumo-do-erro";
import { ID_DO_CONTEUDO } from "@/components/pular-para-conteudo";
import { useTextoDoRamo } from "@/hooks/use-texto-do-ramo";

type FaltaPendente = { id: string; starts_at: string; cliente: string | null };

type Leitura =
  | { estado: "ok"; faltas: FaltaPendente[]; truncado: boolean }
  /** não deu para conferir: NUNCA vale como "nada pendente" */
  | { estado: "erro" }
  /** sem acesso à loja: não há o que mostrar */
  | { estado: "sem_acesso" };

/**
 * Aviso PERSISTENTE de falta sem registro de cobrança (Agenda e Hoje). Desde a migração
 * 20261124001920 marcar falta grava o evento na mesma transação, então só faltas ANTIGAS
 * (do tempo dos dois passos) aparecem aqui. Este aviso pergunta ao SERVIDOR quais faltas da loja
 * (últimos dias, independente do dia/visão da grade e de a grade ter carregado) estão sem
 * registro e mantém a ação de registrar até resolver. Registrar manda SÓ o id.
 *
 * `atualizacao`: qualquer valor que muda quando a tela recarrega (a lista carregada);
 * cada mudança relê a varredura.
 *
 * Registrar invalida a varredura: as leituras já em voo (que podem ter lido o banco ANTES do registro)
 * são descartadas e, terminado o registro, a varredura é relida. Assim uma resposta antiga nunca repõe
 * na tela a falta que acabou de ser registrada (nem o chip com a contagem errada).
 *
 * `variante`: "faixa" (padrão, o aviso com a contagem e "Ver faltas") ou "chip" (a Agenda): é pendência
 * de trabalho, não erro, então vira um chip de atenção no nível do título, com a contagem no nome, que
 * abre a lista numa janela. O chip nunca some enquanto houver falta sem registro.
 */
export function FaltasSemRegistro({
  shopId,
  atualizacao,
  variante = "faixa",
  fuso,
}: {
  shopId: string | null;
  /** Fuso da loja (shops.timezone) para a data e a hora de cada falta. */
  fuso: string;
  atualizacao?: unknown;
  variante?: "faixa" | "chip";
}) {
  const doRamo = useTextoDoRamo();
  // no chip, os avisos de erro e de teto ocupam a linha inteira do cabeçalho
  const cheio = variante === "chip" ? "basis-full " : "";
  const ler = useServerFn(faltasSemRegistro);
  const registrarFn = useServerFn(recordNoShow);
  const lerRef = useRef(ler);
  useEffect(() => {
    lerRef.current = ler;
  }, [ler]);

  const [versao, setVersao] = useState(0);
  // geração da varredura: só a resposta da leitura da geração ATUAL entra na tela. Registrar avança a
  // geração no início (descarta o que estava em voo) e no fim (descarta o que começou durante o registro)
  const geracao = useRef(0);
  // registrou a última pendência: o aviso sai da página e o foco iria para o <body>
  const [focarConteudo, setFocarConteudo] = useState(0);
  const [lido, setLido] = useState<{ shopId: string; leitura: Leitura } | null>(null);
  const [registrando, setRegistrando] = useState<string | null>(null);
  // compacto por padrão: uma linha com a contagem; a lista abre com "Ver faltas"
  const [aberta, setAberta] = useState(false);
  const idLista = useId();
  // outra loja começa compacta
  useEffect(() => {
    setAberta(false);
  }, [shopId]);

  useEffect(() => {
    if (!shopId) return;
    let cancelado = false;
    const minha = geracao.current;
    const gravar = (leitura: Leitura) => {
      if (!cancelado && minha === geracao.current) setLido({ shopId, leitura });
    };
    lerRef
      .current({ data: { shopId } })
      .then((r) =>
        gravar(
          r.ok
            ? { estado: "ok", faltas: r.faltas, truncado: r.truncado }
            : { estado: "sem_acesso" },
        ),
      )
      .catch((e) => {
        logger.error("[falta] varredura de faltas sem registro falhou", resumoDoErro(e));
        gravar({ estado: "erro" });
      });
    return () => {
      cancelado = true;
    };
  }, [shopId, atualizacao, versao]);

  // o elemento com o foco (o botão do aviso) saiu da página: o foco vai ao conteúdo principal, o mesmo
  // alvo do "Pular para o conteúdo", em vez de cair no início da página
  useEffect(() => {
    if (focarConteudo === 0) return;
    const ativo = document.activeElement;
    if (ativo && ativo !== document.body && ativo.isConnected) return;
    document.getElementById(ID_DO_CONTEUDO)?.focus();
  }, [focarConteudo]);

  // Só vale a leitura da loja ATUAL (nunca a de outra loja). Enquanto relê a mesma loja
  // (nova carga ou "conferir de novo"), a última leitura fica na tela até a resposta,
  // em vez de sumir e parecer "nada pendente".
  const leitura = lido && lido.shopId === shopId ? lido.leitura : null;

  if (!leitura || leitura.estado === "sem_acesso") return null;

  if (leitura.estado === "erro") {
    return (
      <div
        role="alert"
        className={`${cheio}rounded-md border border-status-faltou-fg/40 bg-status-faltou-bg p-3 text-sm space-y-2`}
      >
        <p className="flex items-center gap-2 font-semibold text-status-faltou-fg">
          <AlertTriangle className="h-4 w-4" aria-hidden="true" />
          Não foi possível conferir se há faltas sem registro para cobrança.
        </p>
        <Button size="sm" variant="outline" onClick={() => setVersao((v) => v + 1)}>
          Conferir de novo
        </Button>
      </div>
    );
  }

  const pendentes = leitura.faltas;
  if (pendentes.length === 0) {
    // varredura cortada no teto: as mais recentes estão em ordem, mas pode haver falta
    // mais antiga da janela sem registro; isso não pode sumir calado
    if (!leitura.truncado) return null;
    return (
      <div role="alert" className={`${cheio}rounded-md border p-3 text-sm text-muted-foreground`}>
        Há muitas faltas nos últimos {JANELA_FALTAS_SEM_REGISTRO_DIAS} dias e nem todas puderam ser
        conferidas. Confira as faltas mais antigas pela Agenda.
      </div>
    );
  }

  async function registrar(id: string) {
    setRegistrando(id);
    // a leitura em voo pode ter lido o banco antes do registro: não vale mais
    geracao.current += 1;
    let r: Awaited<ReturnType<typeof registrarFaltaPendente>> = "falhou";
    try {
      r = await registrarFaltaPendente({ registrarFalta: registrarFn }, id);
    } finally {
      setRegistrando(null);
      // nem a que começou durante o registro; a releitura abaixo já vê o banco depois dele
      geracao.current += 1;
      setVersao((v) => v + 1);
    }
    // falhou: a falta continua na tela (o aviso de erro já saiu em registrarFaltaPendente)
    if (r === "falhou") return;
    if (r === "ok") toast.success("Falta registrada para cobrança.");
    const ultima = pendentes.every((f) => f.id === id);
    // era a última: a janela fecha antes de o chip sumir (sem desmontar aberta, com o foco perdido)
    if (ultima) {
      setAberta(false);
      setFocarConteudo((n) => n + 1);
    }
    // tira SÓ esta; as outras pendências continuam na tela até a releitura confirmar
    setLido((atual) =>
      atual && atual.leitura.estado === "ok"
        ? {
            ...atual,
            leitura: { ...atual.leitura, faltas: atual.leitura.faltas.filter((f) => f.id !== id) },
          }
        : atual,
    );
  }

  const titulo =
    pendentes.length === 1
      ? "1 falta marcada está sem registro para cobrança."
      : `${pendentes.length} faltas marcadas estão sem registro para cobrança.`;

  const lista = (
    <div id={idLista} className="space-y-2">
      <p className="text-muted-foreground">
        Sem o registro, a falta não pode ser cobrada (faltas dos últimos{" "}
        {JANELA_FALTAS_SEM_REGISTRO_DIAS} dias).
        {leitura.truncado ? " Há muitas faltas no período: confira também as mais antigas." : ""}
      </p>
      <ul className="space-y-1">
        {pendentes.map((f) => {
          const quem = `${f.cliente || doRamo("cliente")} em ${formatDateBR(f.starts_at, fuso)} às ${formatTimeBR(f.starts_at, fuso)}`;
          return (
            <li key={f.id} className="flex items-center justify-between gap-2">
              <span>{quem}</span>
              <Button
                size="sm"
                variant="outline"
                disabled={registrando !== null}
                aria-label={`Registrar para cobrança a falta de ${quem}`}
                onClick={() => void registrar(f.id)}
              >
                Registrar para cobrança
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );

  if (variante === "chip") {
    const rotuloN = pendentes.length === 1 ? "1 falta" : `${pendentes.length} faltas`;
    return (
      <div role="status">
        <Button
          type="button"
          variant="outline"
          aria-haspopup="dialog"
          // o nome acessível tem a contagem e a frase inteira em qualquer largura (o texto visível encurta no celular)
          aria-label={`${rotuloN} sem registro para cobrança`}
          onClick={() => setAberta(true)}
          className="h-11 min-w-11 gap-2 rounded-full border-status-aviso/60 bg-status-aviso/10 px-4 text-foreground"
        >
          <AlertTriangle className="h-4 w-4 shrink-0 text-status-aviso-fg" aria-hidden="true" />
          <span aria-hidden="true">
            {rotuloN}
            <span className="hidden md:inline"> sem registro</span>
          </span>
        </Button>
        <Dialog open={aberta} onOpenChange={setAberta}>
          <DialogContent className="max-h-[85vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>{titulo}</DialogTitle>
              <DialogDescription className="sr-only">
                Registre cada falta para que ela possa ser cobrada.
              </DialogDescription>
            </DialogHeader>
            {lista}
          </DialogContent>
        </Dialog>
      </div>
    );
  }

  // o alerta anuncia só o título; o botão e a lista ficam fora dele (não se re-anunciam ao abrir)
  return (
    <div className="rounded-md border border-status-faltou-fg/40 bg-status-faltou-bg p-3 text-sm space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="alert" className="flex items-center gap-2 font-semibold text-status-faltou-fg">
          <AlertTriangle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {/* até 767 px (o celular da Agenda) o aviso cabe em UMA linha: entra depois da leitura e
              quanto menor, menos empurra a Agenda; o título inteiro fica para o leitor de tela e md+ */}
          <span className="sr-only md:not-sr-only">{titulo}</span>
          <span aria-hidden="true" className="md:hidden">
            {pendentes.length === 1 ? "1 falta" : `${pendentes.length} faltas`} sem registro
          </span>
        </p>
        <Button
          size="sm"
          variant="outline"
          aria-expanded={aberta}
          aria-controls={aberta ? idLista : undefined}
          onClick={() => setAberta((a) => !a)}
        >
          {aberta ? "Ocultar faltas" : "Ver faltas"}
        </Button>
      </div>
      {aberta ? lista : null}
    </div>
  );
}
