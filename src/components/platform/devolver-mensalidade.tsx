/** Plataforma (super_admin): devolver uma mensalidade já paga, com o dinheiro da plataforma. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useState, type FormEvent } from "react";
import { toast } from "sonner";
import { CampoDeReais } from "@/components/campo-de-reais";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { formatBRLCents } from "@/data/stripe-catalog";
import { supabase } from "@/integrations/supabase/client";
import { DEFAULT_TZ } from "@/lib/comum/datetime";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { centavosDoCampo } from "@/lib/financeiro/dinheiro";
import type {
  DevolucaoFeita,
  EscolhaDoPlano,
  FaturaDoPlano,
  MensalidadesDaLoja,
} from "@/lib/plataforma/devolucao-do-plano";
import {
  devolverMensalidadeDaLoja,
  mensalidadesDaLoja,
} from "@/lib/plataforma/devolucao-do-plano.functions";

const dia = (quando: string) =>
  new Date(quando).toLocaleDateString("pt-BR", { timeZone: DEFAULT_TZ });

const SITUACAO: Record<string, string> = {
  reservada: "Em conferência",
  pendente: "Em andamento na Stripe",
  devolvida: "Devolvida",
  falhou: "Não foi feita",
};
const ESCOLHA: Record<EscolhaDoPlano, string> = {
  encerrar: "Encerrar o plano agora",
  fim_do_periodo: "Encerrar no fim do período",
  manter: "Manter o plano",
};

export function DevolverMensalidade({ lojas }: { lojas: { id: string; name: string }[] }) {
  const ler = useServerFn(mensalidadesDaLoja);
  const cache = useQueryClient();
  const [shopId, setShopId] = useState("");
  const [fatura, setFatura] = useState<FaturaDoPlano | null>(null);
  const chave = ["mensalidades-da-loja", shopId];
  const lista = useQuery({
    queryKey: chave,
    queryFn: () => ler({ data: { shopId } }),
    enabled: !!shopId,
  });
  const loja = lojas.find((l) => l.id === shopId)?.name ?? "";

  return (
    <Card className="space-y-4 p-4">
      <p className="text-sm text-muted-foreground">
        O dinheiro sai da conta da plataforma na Stripe. A tarifa que a Stripe cobrou no pagamento
        não volta.
      </p>
      <div>
        <Label htmlFor="devolver-loja">Estabelecimento</Label>
        <Select value={shopId} onValueChange={setShopId}>
          <SelectTrigger id="devolver-loja">
            <SelectValue placeholder="Selecione" />
          </SelectTrigger>
          <SelectContent>
            {lojas.map((l) => (
              <SelectItem key={l.id} value={l.id}>
                {l.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {!shopId ? null : lista.isPending ? (
        <p role="status" className="py-8 text-center text-sm text-muted-foreground">
          Carregando…
        </p>
      ) : lista.isError ? (
        <div role="alert" className="space-y-2 py-8 text-center text-sm">
          <p>Não foi possível ler as mensalidades.</p>
          <Button size="sm" variant="outline" onClick={() => lista.refetch()}>
            Tentar de novo
          </Button>
        </div>
      ) : (
        <Mensalidades dados={lista.data} devolver={setFatura} />
      )}

      <Dialog open={!!fatura} onOpenChange={(aberto) => !aberto && setFatura(null)}>
        <DialogContent className="max-h-[90vh] overflow-y-auto">
          {fatura && lista.data && (
            <Formulario
              shopId={shopId}
              loja={loja}
              fatura={fatura}
              dados={lista.data}
              fechar={() => setFatura(null)}
              atualizar={() => cache.invalidateQueries({ queryKey: chave })}
            />
          )}
        </DialogContent>
      </Dialog>
    </Card>
  );
}

function Mensalidades({
  dados,
  devolver,
}: {
  dados: MensalidadesDaLoja;
  devolver: (f: FaturaDoPlano) => void;
}) {
  return (
    <div className="space-y-6">
      <section aria-labelledby="mensalidades-pagas">
        <h2 id="mensalidades-pagas" className="font-semibold">
          Mensalidades pagas na Stripe
        </h2>
        {dados.faturas.length === 0 ? (
          <p className="py-4 text-sm text-muted-foreground">Nenhuma mensalidade paga.</p>
        ) : (
          <ul className="divide-y divide-border">
            {dados.faturas.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                <div className="min-w-0 text-sm">
                  <div className="font-medium">
                    {formatBRLCents(f.pagoCentavos)} · {dia(f.inicio)} a {dia(f.fim)}
                    {f.atual && " · período de agora"}
                  </div>
                  <div className="text-muted-foreground">
                    Paga em {dia(f.pagaEm)}
                    {f.devolvidoCentavos > 0 &&
                      ` · já devolvido ${formatBRLCents(f.devolvidoCentavos)}`}
                  </div>
                  {f.bloqueio && <div>{f.bloqueio}</div>}
                  {dados.devolucoes
                    .filter((d) => d.fatura === f.id)
                    .map((d) => (
                      <Historico key={d.id} d={d} />
                    ))}
                </div>
                {!f.bloqueio && (
                  <Button
                    size="sm"
                    variant="outline"
                    aria-label={`Devolver a mensalidade paga em ${dia(f.pagaEm)}`}
                    onClick={() => devolver(f)}
                  >
                    Devolver
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {dados.incompleta && (
          <p className="text-sm text-muted-foreground">
            Há mensalidades mais antigas. Para elas, use o painel da Stripe.
          </p>
        )}
      </section>
      {dados.devolucoes.some((d) => !dados.faturas.some((f) => f.id === d.fatura)) && (
        <section aria-labelledby="devolucoes-antigas">
          <h2 id="devolucoes-antigas" className="font-semibold">
            Devoluções de mensalidades mais antigas
          </h2>
          {dados.devolucoes
            .filter((d) => !dados.faturas.some((f) => f.id === d.fatura))
            .map((d) => (
              <Historico key={d.id} d={d} />
            ))}
        </section>
      )}
      {dados.pixDaWoovi.length > 0 && (
        <section aria-labelledby="pix-da-woovi" className="text-sm">
          <h2 id="pix-da-woovi" className="text-base font-semibold">
            Pix pagos pela Woovi
          </h2>
          <p className="text-muted-foreground">
            Estes não são devolvidos por aqui. No painel da Woovi, abra a cobrança e use a
            devolução, em até 90 dias do pagamento. Devolver tudo encerra o plano que o Pix pagou;
            devolver uma parte não muda o plano e aparece nesta lista.
          </p>
          <ul className="divide-y divide-border">
            {dados.pixDaWoovi.map((p) => (
              <li key={p.id} className="py-2">
                {formatBRLCents(p.pagoCentavos)} · pago em {dia(p.pagoEm)}
                {p.devolvidoCentavos > 0 && ` · devolvido ${formatBRLCents(p.devolvidoCentavos)}`}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

function Historico({ d }: { d: DevolucaoFeita }) {
  return (
    <div className="mt-2 border-l-2 border-border pl-3 text-sm">
      <div>
        {SITUACAO[d.situacao] ?? d.situacao}: {formatBRLCents(d.valorCentavos)} em {dia(d.em)} ·{" "}
        {ESCOLHA[d.escolha]}
      </div>
      <div className="break-words text-muted-foreground">Motivo: {d.motivo}</div>
      {d.oQueFazer && <div>{d.oQueFazer}</div>}
    </div>
  );
}

function Formulario({
  shopId,
  loja,
  fatura,
  dados,
  fechar,
  atualizar,
}: {
  shopId: string;
  loja: string;
  fatura: FaturaDoPlano;
  dados: MensalidadesDaLoja;
  fechar: () => void;
  atualizar: () => void;
}) {
  const devolver = useServerFn(devolverMensalidadeDaLoja);
  const navigate = useNavigate();
  const saldo = fatura.pagoCentavos - fatura.devolvidoCentavos;
  // o segundo toque, ou a nova tentativa depois de uma queda, manda o mesmo pedido
  const [pedido, setPedido] = useState(() => crypto.randomUUID());
  const [inteiro, setInteiro] = useState(true);
  const [parte, setParte] = useState("");
  const [motivo, setMotivo] = useState("");
  const [escolha, setEscolha] = useState<EscolhaDoPlano | null>(null);
  const [digitado, setDigitado] = useState("");
  const [enviando, setEnviando] = useState(false);
  const [recusa, setRecusa] = useState<string | null>(null);
  const [entrarDeNovo, setEntrarDeNovo] = useState(false);

  const valor = inteiro ? saldo : (centavosDoCampo(parte) ?? 0);
  const valorServe = Number.isInteger(valor) && valor > 0 && valor <= saldo;
  const pronto =
    valorServe && motivo.trim().length >= 3 && !!escolha && centavosDoCampo(digitado) === valor;

  const periodoAtual = dados.faturas.find((f) => f.atual)?.fim;
  const efeito: Record<EscolhaDoPlano, string> = {
    encerrar: `O plano acaba assim que a Stripe confirmar a devolução, sem nova cobrança. ${
      dados.horariosFuturos === 0
        ? "Não há horário futuro marcado."
        : dados.horariosFuturos === 1
          ? "Há 1 horário futuro marcado, e ele continua valendo."
          : `Há ${dados.horariosFuturos} horários futuros marcados, e eles continuam valendo.`
    }`,
    fim_do_periodo: `O plano continua até ${periodoAtual ? dia(periodoAtual) : "o fim do período já pago"} e não renova.`,
    manter: "Nada muda no plano nem nas próximas cobranças.",
  };

  function trocar(todo: boolean) {
    setInteiro(todo);
    setEscolha(todo ? null : "manter");
  }

  async function enviar(e: FormEvent) {
    e.preventDefault();
    if (!pronto || enviando) return;
    setEnviando(true);
    setRecusa(null);
    try {
      const r = await devolver({
        data: {
          pedido,
          shopId,
          fatura: fatura.id,
          valorCentavos: valor,
          jaDevolvidoCentavos: fatura.devolvidoCentavos,
          valorDigitado: digitado,
          motivo: motivo.trim(),
          escolha,
        },
      });
      if (r.resultado === "reautenticar") return setEntrarDeNovo(true);
      atualizar();
      if (r.resultado === "recusada") {
        setRecusa(r.mensagem);
        setPedido(crypto.randomUUID());
        return;
      }
      toast.success(
        r.resultado === "devolvida"
          ? "Mensalidade devolvida"
          : r.resultado === "falta_o_plano"
            ? "Devolvida. Falta mudar o plano: o sistema tenta de novo."
            : r.resultado === "em_andamento"
              ? "A Stripe aceitou e está processando"
              : "Sem resposta da Stripe. O sistema confere sozinho: não peça de novo.",
      );
      fechar();
    } catch (erro) {
      setRecusa(
        mensagemDeErroParaTela(
          erro,
          "Não deu para confirmar o que aconteceu. Toque de novo: o pedido é o mesmo e não devolve duas vezes.",
        ),
      );
      atualizar();
    } finally {
      setEnviando(false);
    }
  }

  if (entrarDeNovo) {
    return (
      <div role="status" className="space-y-3">
        <DialogHeader>
          <DialogTitle>Confirme que é você</DialogTitle>
          <DialogDescription>
            Devolver dinheiro pede uma entrada recente. Nada foi devolvido. Entre de novo e repita.
          </DialogDescription>
        </DialogHeader>
        <Button
          className="w-full"
          onClick={async () => {
            await supabase.auth.signOut({ scope: "local" });
            void navigate({ to: "/login", search: { redirect: "/platform/billing" } });
          }}
        >
          Entrar de novo
        </Button>
      </div>
    );
  }

  return (
    <form className="space-y-4" onSubmit={enviar}>
      <DialogHeader>
        <DialogTitle>Devolver mensalidade de {loja}</DialogTitle>
        <DialogDescription>
          Paga em {dia(fatura.pagaEm)}, período de {dia(fatura.inicio)} a {dia(fatura.fim)}. Dá para
          devolver até {formatBRLCents(saldo)}.
        </DialogDescription>
      </DialogHeader>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Quanto devolver</legend>
        <Opcao nome="quanto" marcada={inteiro} marcar={() => trocar(true)}>
          Tudo: {formatBRLCents(saldo)}
        </Opcao>
        <Opcao nome="quanto" marcada={!inteiro} marcar={() => trocar(false)}>
          Uma parte
        </Opcao>
        {!inteiro && (
          <div>
            <Label htmlFor="devolver-parte">Valor da parte (R$)</Label>
            <CampoDeReais
              id="devolver-parte"
              value={parte}
              onValueChange={setParte}
              maxCentavos={saldo}
            />
          </div>
        )}
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">O que acontece com o plano</legend>
        {fatura.escolhas.map((e) => (
          <Opcao key={e} nome="plano" marcada={escolha === e} marcar={() => setEscolha(e)}>
            <span className="font-medium">{ESCOLHA[e]}</span>
            <span className="block text-muted-foreground">{efeito[e]}</span>
          </Opcao>
        ))}
      </fieldset>

      <div>
        <Label htmlFor="devolver-motivo">Motivo (obrigatório; só a plataforma lê)</Label>
        <Input
          id="devolver-motivo"
          value={motivo}
          maxLength={500}
          onChange={(e) => setMotivo(e.target.value)}
        />
      </div>

      <div>
        <Label htmlFor="devolver-confirmacao">
          {valorServe
            ? `Para confirmar, escreva o valor: ${formatBRLCents(valor)}`
            : "Para confirmar, escreva o valor da devolução"}
        </Label>
        <CampoDeReais
          id="devolver-confirmacao"
          value={digitado}
          onValueChange={setDigitado}
          disabled={!valorServe}
        />
      </div>

      {recusa && (
        <p role="alert" className="text-sm text-destructive">
          {recusa}
        </p>
      )}

      <DialogFooter>
        <Button type="button" variant="ghost" onClick={fechar} disabled={enviando}>
          Cancelar
        </Button>
        <Button type="submit" variant="destructive" disabled={!pronto || enviando}>
          {enviando ? "Devolvendo…" : valorServe ? `Devolver ${formatBRLCents(valor)}` : "Devolver"}
        </Button>
      </DialogFooter>
    </form>
  );
}

function Opcao({
  nome,
  marcada,
  marcar,
  children,
}: {
  nome: string;
  marcada: boolean;
  marcar: () => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-md border border-border p-3 text-sm">
      <input
        type="radio"
        name={`devolver-${nome}`}
        className="mt-0.5"
        checked={marcada}
        onChange={marcar}
      />
      <span>{children}</span>
    </label>
  );
}
