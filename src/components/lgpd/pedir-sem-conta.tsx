import { useServerFn } from "@tanstack/react-start";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type InputHTMLAttributes,
} from "react";
import { CheckCircle2, Loader2 } from "lucide-react";

import { EscolhaDoPedido } from "@/components/lgpd/o-que-pedir";
import { TurnstileWidget, type TurnstileHandle } from "@/components/turnstile-widget";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { MENSAGEM_TELEFONE_INVALIDO, telefoneNacional } from "@/lib/comum/phone";
import {
  PEDIDO_INICIAL,
  paraEnviar,
  pedidoCompleto,
  type CampoDaCorrecao,
} from "@/lib/lgpd/correcao";
import { PRIMEIRO_ANIVERSARIO, aniversarioPossivel, ultimoAniversario } from "@/lib/lgpd/datas";
import {
  enviarCodigoDeExclusao,
  pedirExclusaoPeloTelefone,
} from "@/lib/lgpd/pedido-sem-conta.functions";
import { FALHA_PEDIDO } from "@/lib/lgpd/pedidos.functions";
import { searchBarberCatalog } from "@/lib/loja/barber-catalog.server";

export type EstabelecimentoDoPedido = { slug: string; nome: string; onde?: string };

const LIMITE = "Muitas tentativas. Espere 10 minutos.";
const FALHA_NO_ENVIO = "Não foi possível enviar o código agora. Tente de novo.";
const ERRO_DO_ENVIO = {
  telefone: MENSAGEM_TELEFONE_INVALIDO,
  limite: LIMITE,
  robo: "Confirme que você não é um robô e tente de novo.",
  falha: FALHA_NO_ENVIO,
};
const ERRO_DO_PEDIDO = {
  codigo: "Código inválido ou vencido. Peça outro.",
  codigo_novo: "Código do número novo inválido ou vencido. Volte e peça outro.",
  limite: LIMITE,
  falha: FALHA_PEDIDO,
};

/** Pedido de quem não tem conta: estabelecimento, celular, código. `inicial` vem do link da página do estabelecimento. */
export function PedirSemConta({ inicial }: { inicial: EstabelecimentoDoPedido | null }) {
  const id = useId();
  const enviar = useServerFn(enviarCodigoDeExclusao);
  const pedir = useServerFn(pedirExclusaoPeloTelefone);
  const [loja, setLoja] = useState(inicial);
  const [pedido, setPedido] = useState(PEDIDO_INICIAL);
  const [fone, setFone] = useState("");
  const [codigo, setCodigo] = useState("");
  const [etapa, setEtapa] = useState<"dados" | "codigo" | "codigo_novo" | "feito">("dados");
  const [como, setComo] = useState({ nome: "", aniversario: "", telefone: "" });
  const [codigoNovo, setCodigoNovo] = useState("");
  const [ocupado, setOcupado] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [exigeToken, setExigeToken] = useState(false);
  const captcha = useRef<TurnstileHandle>(null);
  // antes de a página assumir o formulário, enviar recarregaria a tela com o celular no endereço
  const [pronto, setPronto] = useState(false);
  useEffect(() => setPronto(true), []);

  const marcado = (c: CampoDaCorrecao) => pedido.tipo === "correcao" && pedido.campos.includes(c);
  const numeroNovo = marcado("telefone") ? como.telefone.trim() : "";

  async function aoPedirCodigoNovo(e: FormEvent) {
    e.preventDefault();
    if (ocupado) return;
    if (exigeToken && !token) return setErro(ERRO_DO_ENVIO.robo);
    setOcupado(true);
    setErro(null);
    try {
      const r = await enviar({
        data: { phone: numeroNovo, turnstileToken: token ?? undefined, para: "numero_novo" },
      });
      if (r.ok) {
        setCodigoNovo("");
        setEtapa("codigo_novo");
      } else {
        setErro(ERRO_DO_ENVIO[r.motivo]);
        if (r.motivo === "robo") captcha.current?.recarregar();
      }
    } catch {
      setErro(FALHA_NO_ENVIO);
    } finally {
      captcha.current?.reset();
      setOcupado(false);
    }
  }

  async function aoEnviarCodigo(e: FormEvent) {
    e.preventDefault();
    if (!loja || ocupado) return;
    if (!telefoneNacional(fone)) return setErro(ERRO_DO_ENVIO.telefone);
    if (numeroNovo && !telefoneNacional(numeroNovo)) return setErro(ERRO_DO_ENVIO.telefone);
    if (marcado("aniversario") && como.aniversario && !aniversarioPossivel(como.aniversario))
      return setErro("Confira a data de aniversário.");
    if (exigeToken && !token) return setErro(ERRO_DO_ENVIO.robo);
    setOcupado(true);
    setErro(null);
    try {
      const r = await enviar({ data: { phone: fone, turnstileToken: token ?? undefined } });
      if (r.ok) {
        setCodigo("");
        setEtapa("codigo");
      } else {
        setErro(ERRO_DO_ENVIO[r.motivo]);
        if (r.motivo === "robo") captcha.current?.recarregar();
      }
    } catch {
      setErro(FALHA_NO_ENVIO);
    } finally {
      // o "não sou robô" vale uma vez só
      captcha.current?.reset();
      setOcupado(false);
    }
  }

  async function aoConfirmar(e: FormEvent) {
    e.preventDefault();
    if (!loja || ocupado) return;
    setOcupado(true);
    setErro(null);
    try {
      const comoFicar = {
        ...(marcado("nome") && como.nome.trim() ? { nome: como.nome.trim() } : {}),
        ...(marcado("aniversario") && como.aniversario ? { aniversario: como.aniversario } : {}),
        ...(numeroNovo ? { telefone: numeroNovo, codigoDoTelefone: codigoNovo } : {}),
      };
      const r = await pedir({
        data: {
          slug: loja.slug,
          phone: fone,
          code: codigo,
          pedido: paraEnviar(pedido),
          ...(Object.keys(comoFicar).length > 0 ? { comoFicar } : {}),
        },
      });
      if (r.ok) setEtapa("feito");
      else setErro(ERRO_DO_PEDIDO[r.motivo]);
    } catch {
      setErro(FALHA_PEDIDO);
    } finally {
      setOcupado(false);
    }
  }

  const aviso = erro && (
    <p role="alert" className="text-sm text-destructive">
      {erro}
    </p>
  );
  const girando = ocupado && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden="true" />;

  if (etapa === "feito")
    return (
      <p role="status" className="flex items-start gap-2 font-medium">
        <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
        <span>
          Número confirmado. Se houver cadastro com ele nesse estabelecimento, o pedido foi enviado
          e a resposta deve chegar em até 15 dias. Por segurança, não informamos aqui se o cadastro
          existe.
        </span>
      </p>
    );

  if (etapa === "codigo")
    return (
      <form
        onSubmit={(e) => void (numeroNovo ? aoPedirCodigoNovo(e) : aoConfirmar(e))}
        className="grid max-w-md gap-4"
        noValidate
      >
        <div className="grid gap-2">
          <Label htmlFor={`${id}-codigo`}>Código recebido</Label>
          <Input
            id={`${id}-codigo`}
            className="h-11"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={codigo}
            onChange={(e) => setCodigo(e.target.value.replace(/\D/g, ""))}
          />
        </div>
        {numeroNovo && (
          <TurnstileWidget
            ref={captcha}
            acao="pedir_exclusao"
            onToken={setToken}
            onAtivo={setExigeToken}
          />
        )}
        {aviso}
        <Button type="submit" className="min-h-11" disabled={codigo.length !== 6 || ocupado}>
          {girando}
          {numeroNovo ? "Continuar" : "Confirmar pedido"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="min-h-11"
          disabled={ocupado}
          onClick={() => {
            setErro(null);
            setEtapa("dados");
          }}
        >
          Voltar
        </Button>
      </form>
    );

  if (etapa === "codigo_novo")
    return (
      <form onSubmit={(e) => void aoConfirmar(e)} className="grid max-w-md gap-4" noValidate>
        <p role="status" className="text-sm">
          Enviamos um código para o número novo.
        </p>
        <div className="grid gap-2">
          <Label htmlFor={`${id}-codigo-novo`}>Código recebido no número novo</Label>
          <Input
            id={`${id}-codigo-novo`}
            className="h-11"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            value={codigoNovo}
            onChange={(e) => setCodigoNovo(e.target.value.replace(/\D/g, ""))}
          />
        </div>
        {aviso}
        <Button type="submit" className="min-h-11" disabled={codigoNovo.length !== 6 || ocupado}>
          {girando}
          Confirmar pedido
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="min-h-11"
          disabled={ocupado}
          onClick={() => {
            setErro(null);
            setEtapa("dados");
          }}
        >
          Voltar
        </Button>
      </form>
    );

  return (
    <form onSubmit={(e) => void aoEnviarCodigo(e)} className="max-w-md" noValidate>
      <fieldset disabled={!pronto} className="grid min-w-0 gap-4">
        <EscolhaDoPedido pergunta="O que você quer pedir?" valor={pedido} onMudar={setPedido} />
        {(marcado("nome") || marcado("telefone") || marcado("aniversario") || marcado("email")) && (
          <div className="grid gap-3">
            {marcado("nome") && (
              <CampoNovo
                rotulo="Nome: como deve ficar?"
                autoComplete="name"
                maxLength={120}
                valor={como.nome}
                onMudar={(nome) => setComo((v) => ({ ...v, nome }))}
              />
            )}
            {marcado("telefone") && (
              <CampoNovo
                rotulo="Telefone: como deve ficar?"
                type="tel"
                autoComplete="tel-national"
                maxLength={20}
                valor={como.telefone}
                onMudar={(telefone) => setComo((v) => ({ ...v, telefone }))}
              />
            )}
            {marcado("aniversario") && (
              <CampoNovo
                rotulo="Aniversário: como deve ficar?"
                type="date"
                min={PRIMEIRO_ANIVERSARIO}
                max={ultimoAniversario()}
                valor={como.aniversario}
                onMudar={(aniversario) => setComo((v) => ({ ...v, aniversario }))}
              />
            )}
            {marcado("email") && (
              <p className="text-sm text-muted-foreground">
                Posso retirar o e-mail errado. Para usar outro, crie sua conta com ele.
              </p>
            )}
          </div>
        )}
        <EscolhaDoEstabelecimento loja={loja} onEscolher={setLoja} />
        <div className="grid gap-2">
          <Label htmlFor={`${id}-fone`}>Celular com DDD</Label>
          <Input
            id={`${id}-fone`}
            className="h-11"
            type="tel"
            autoComplete="tel-national"
            maxLength={20}
            value={fone}
            onChange={(e) => setFone(e.target.value)}
          />
        </div>
        <TurnstileWidget
          ref={captcha}
          acao="pedir_exclusao"
          onToken={setToken}
          onAtivo={setExigeToken}
        />
        {aviso}
        <Button
          type="submit"
          className="min-h-11"
          disabled={!loja || !fone.trim() || !pedidoCompleto(pedido) || ocupado}
        >
          {girando}
          Enviar código
        </Button>
      </fieldset>
    </form>
  );
}

function CampoNovo({
  rotulo,
  valor,
  onMudar,
  ...props
}: {
  rotulo: string;
  valor: string;
  onMudar: (v: string) => void;
} & Pick<
  InputHTMLAttributes<HTMLInputElement>,
  "type" | "autoComplete" | "maxLength" | "min" | "max"
>) {
  const id = useId();
  return (
    <div className="grid gap-2">
      <Label htmlFor={id}>{rotulo}</Label>
      <Input
        {...props}
        id={id}
        className="h-11"
        value={valor}
        onChange={(e) => onMudar(e.target.value)}
      />
    </div>
  );
}

const MINIMO_DE_LETRAS = 3;

/** A busca pública de sempre: só mostra quem está na vitrine. Quem está fora dela entra pelo link da própria página. */
function EscolhaDoEstabelecimento({
  loja,
  onEscolher,
}: {
  loja: EstabelecimentoDoPedido | null;
  onEscolher: (l: EstabelecimentoDoPedido | null) => void;
}) {
  const id = useId();
  const buscar = useServerFn(searchBarberCatalog);
  const [texto, setTexto] = useState("");
  const [achados, setAchados] = useState<EstabelecimentoDoPedido[]>([]);
  const [situacao, setSituacao] = useState<"parada" | "buscando" | "pronta" | "falhou">("parada");
  const termo = texto.trim();

  useEffect(() => {
    setAchados([]);
    if (loja || termo.length < MINIMO_DE_LETRAS) return setSituacao("parada");
    let vivo = true;
    setSituacao("buscando");
    const espera = setTimeout(() => {
      buscar({ data: { query: termo, pageSize: 20 } })
        .then((r) => {
          if (!vivo) return;
          setAchados(
            r.items
              // perfil que ninguém assumiu não tem cadastro de cliente
              .filter((p) => p.claim_state !== "UNCLAIMED")
              .map((p) => ({
                slug: p.slug,
                nome: p.name,
                onde: [p.neighborhood, p.city, p.state].filter(Boolean).join(", "),
              })),
          );
          setSituacao("pronta");
        })
        .catch(() => vivo && setSituacao("falhou"));
    }, 400);
    return () => {
      vivo = false;
      clearTimeout(espera);
    };
  }, [buscar, loja, termo]);

  if (loja)
    return (
      <div className="grid gap-2">
        <p className="text-sm font-medium">Estabelecimento</p>
        <div className="flex items-center justify-between gap-3 rounded-md border border-border p-3">
          <p className="min-w-0 [overflow-wrap:anywhere]">
            <span className="font-semibold">{loja.nome}</span>
            {loja.onde && <span className="block text-sm text-muted-foreground">{loja.onde}</span>}
          </p>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 shrink-0"
            onClick={() => onEscolher(null)}
          >
            Trocar
          </Button>
        </div>
      </div>
    );
  return (
    <div className="grid gap-2">
      <Label htmlFor={`${id}-loja`}>Estabelecimento</Label>
      <Input
        id={`${id}-loja`}
        className="h-11"
        type="search"
        autoComplete="off"
        maxLength={120}
        value={texto}
        onChange={(e) => setTexto(e.target.value)}
        // Enter aqui só busca: não envia o formulário
        onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
        aria-describedby={`${id}-ajuda`}
      />
      {achados.length > 0 && (
        <ul className="divide-y divide-border rounded-md border border-border">
          {achados.map((a) => (
            <li key={a.slug}>
              <button
                type="button"
                className="min-h-11 w-full px-3 py-2 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onEscolher(a)}
              >
                <span className="font-medium">{a.nome}</span>
                {a.onde && <span className="block text-sm text-muted-foreground">{a.onde}</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="text-sm text-muted-foreground empty:hidden">
        {situacao === "buscando" && "Buscando…"}
        {situacao === "falhou" && "Não foi possível buscar agora. Tente de novo."}
      </p>
      <p id={`${id}-ajuda`} className="text-sm text-muted-foreground">
        Não achou? Abra a página do estabelecimento ou peça direto a ele.
      </p>
    </div>
  );
}
