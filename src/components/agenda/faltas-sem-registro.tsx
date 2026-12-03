import { useEffect, useRef, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { AlertTriangle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  JANELA_FALTAS_SEM_REGISTRO_DIAS,
  faltasSemRegistro,
  recordNoShow,
} from "@/lib/revenue-protection.functions";
import { registrarFaltaPendente } from "@/lib/marcar-falta";
import { formatDateBR, formatTimeBR } from "@/lib/format";
import { logger } from "@/lib/logger";
import { resumoDoErro } from "@/lib/resumo-do-erro";

type FaltaPendente = { id: string; starts_at: string; cliente: string | null };

type Leitura =
  | { estado: "ok"; faltas: FaltaPendente[]; truncado: boolean }
  /** não deu para conferir: NUNCA vale como "nada pendente" */
  | { estado: "erro" }
  /** sem acesso à loja: não há o que mostrar */
  | { estado: "sem_acesso" };

/**
 * Aviso PERSISTENTE de falta sem registro de cobrança (Agenda e Hoje). Marcar falta tem
 * dois passos (status, depois registro); se o registro falhar e a página recarregar, o
 * toast de "Registrar de novo" some. Este aviso pergunta ao SERVIDOR quais faltas da loja
 * (últimos dias, independente do dia/visão da grade e de a grade ter carregado) estão sem
 * registro e mantém a ação de registrar até resolver. Registrar manda SÓ o id.
 *
 * `atualizacao`: qualquer valor que muda quando a tela recarrega (a lista carregada);
 * cada mudança relê a varredura.
 */
export function FaltasSemRegistro({
  shopId,
  atualizacao,
}: {
  shopId: string | null;
  atualizacao?: unknown;
}) {
  const ler = useServerFn(faltasSemRegistro);
  const registrarFn = useServerFn(recordNoShow);
  const lerRef = useRef(ler);
  useEffect(() => {
    lerRef.current = ler;
  }, [ler]);

  const [versao, setVersao] = useState(0);
  const [lido, setLido] = useState<{
    shopId: string;
    atualizacao: unknown;
    versao: number;
    leitura: Leitura;
  } | null>(null);
  const [registrando, setRegistrando] = useState<string | null>(null);

  useEffect(() => {
    if (!shopId) return;
    let cancelado = false;
    const gravar = (leitura: Leitura) => {
      if (!cancelado) setLido({ shopId, atualizacao, versao, leitura });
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

  // leitura de outra loja, de outra carga ou de antes do "conferir de novo" não vale
  const leitura =
    lido && lido.shopId === shopId && lido.atualizacao === atualizacao && lido.versao === versao
      ? lido.leitura
      : // relendo (nova carga ou "conferir de novo") na MESMA loja: o aviso anterior fica
        // na tela até a resposta, em vez de sumir e parecer "nada pendente"
        lido && lido.shopId === shopId
        ? lido.leitura
        : null;

  if (!leitura || leitura.estado === "sem_acesso") return null;

  if (leitura.estado === "erro") {
    return (
      <div
        role="alert"
        className="rounded-md border border-status-faltou-fg/40 bg-status-faltou-bg p-3 text-sm space-y-2"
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
      <div role="alert" className="rounded-md border p-3 text-sm text-muted-foreground">
        Há muitas faltas nos últimos {JANELA_FALTAS_SEM_REGISTRO_DIAS} dias e nem todas puderam ser
        conferidas. Confira as faltas mais antigas pela Agenda.
      </div>
    );
  }

  async function registrar(id: string) {
    setRegistrando(id);
    let r: Awaited<ReturnType<typeof registrarFaltaPendente>>;
    try {
      r = await registrarFaltaPendente({ registrarFalta: registrarFn }, id);
    } finally {
      setRegistrando(null);
    }
    if (r === "falhou") return;
    if (r === "ok") toast.success("Falta registrada para cobrança.");
    // tira SÓ esta; as outras pendências continuam na tela
    setLido((atual) =>
      atual && atual.leitura.estado === "ok"
        ? {
            ...atual,
            leitura: { ...atual.leitura, faltas: atual.leitura.faltas.filter((f) => f.id !== id) },
          }
        : atual,
    );
  }

  return (
    <div
      role="alert"
      className="rounded-md border border-status-faltou-fg/40 bg-status-faltou-bg p-3 text-sm space-y-2"
    >
      <p className="flex items-center gap-2 font-semibold text-status-faltou-fg">
        <AlertTriangle className="h-4 w-4" aria-hidden="true" />
        {pendentes.length === 1
          ? "1 falta marcada está sem registro para cobrança."
          : `${pendentes.length} faltas marcadas estão sem registro para cobrança.`}
      </p>
      <p className="text-muted-foreground">
        Sem o registro, a falta não pode ser cobrada (faltas dos últimos{" "}
        {JANELA_FALTAS_SEM_REGISTRO_DIAS} dias).
        {leitura.truncado ? " Há muitas faltas no período: confira também as mais antigas." : ""}
      </p>
      <ul className="space-y-1">
        {pendentes.map((f) => {
          const quem = `${f.cliente || "cliente"} em ${formatDateBR(f.starts_at)} às ${formatTimeBR(f.starts_at)}`;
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
}
