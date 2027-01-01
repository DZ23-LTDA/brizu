/**
 * A pergunta "onde?" de /sou-cliente (R58 F0.2b): a tela que aparece sem estado + cidade na
 * URL. Não lista estabelecimentos nem consulta o catálogo: a pessoa escolhe a cidade por um
 * atalho, pelo campo com sugestões ou pela localização. Regras em
 * src/lib/marketplace/escolha-de-cidade.ts; dados em escolha-de-cidade.functions.ts.
 *
 * Os atalhos e as marcas são links de verdade (funcionam sem JavaScript). O campo usa o
 * primitivo de comandos do projeto (ui/command), o mesmo da busca de cliente da agenda.
 */
import { useNavigate, useRouter } from "@tanstack/react-router";
import { LocateFixed, X } from "lucide-react";
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { IndicarSalao } from "@/components/marketplace/indicar-salao";
import { Button } from "@/components/ui/button";
import { Command, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { RAMOS, ramoNaVitrine } from "@/lib/loja/ramos";
import { nomeDoDia } from "@/lib/loja/tem-horario-pagina";
import {
  esquecerCidade,
  lembrarCidade,
  lerCidadeLembrada,
  scriptDaCidadeLembrada,
} from "@/lib/marketplace/cidade-lembrada";
import type { CidadeDoCatalogo } from "@/lib/marketplace/cidades-do-catalogo";
import { buscarSugestoesDeCidade } from "@/lib/marketplace/cidades-do-catalogo.functions";
import {
  SIGLAS_DOS_ESTADOS,
  enderecoDaBusca,
  lerCidadeDigitada,
} from "@/lib/marketplace/escolha-de-cidade";
import type { DadosDaEscolha } from "@/lib/marketplace/escolha-de-cidade.functions";
import type { BuscaDaRota, CargaDeSouCliente } from "@/lib/marketplace/sou-cliente-carga";
import { ufName } from "@/lib/marketplace/uf";
import { cn } from "@/lib/utils";
import { citySlug } from "@/lib/marketplace/verticals";

type Motivo = Extract<CargaDeSouCliente, { tela: "escolha" }>["motivo"];

type Sugestoes =
  | { fase: "parado" }
  | { fase: "carregando" }
  | { fase: "pronto"; cidades: CidadeDoCatalogo[] }
  /** limite de ritmo ou lista indisponível: sem sugestões, o campo segue aceitando "Nome, UF" */
  | { fase: "fora" };

const ESPERA_DA_DIGITACAO_MS = 200;
const TERMO_QUE_CABE_NO_TITULO = 40;
const RAMOS_DA_VITRINE = RAMOS.filter(ramoNaVitrine).map((r) => r.nome);

const ATALHO =
  "inline-flex min-h-11 items-center rounded-md border border-input bg-background px-4 text-sm font-semibold text-foreground hover:border-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

/** A resposta da tela (as cidades de "Qual Campinas?"): a ação principal, em destaque. */
const RESPOSTA =
  "inline-flex min-h-11 items-center rounded-md bg-gold px-4 text-sm font-semibold text-gold-foreground hover:bg-gold/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
/** O bloco do campo: o script da cidade lembrada o acha por este id. */
const ID_DO_BLOCO = "onde-a-cidade";

const assinarRede = (avisar: () => void) => {
  window.addEventListener("online", avisar);
  window.addEventListener("offline", avisar);
  return () => {
    window.removeEventListener("online", avisar);
    window.removeEventListener("offline", avisar);
  };
};

const comMaiuscula = (texto: string) => texto.charAt(0).toUpperCase() + texto.slice(1);

export function EscolhaDeCidade({
  busca,
  motivo,
  escolha,
  avisoDaLocalizacao,
  aoUsarLocalizacao,
}: {
  busca: BuscaDaRota;
  motivo: Motivo;
  escolha: DadosDaEscolha;
  /** a localização falhou: a mensagem aparece aqui e o foco vai para o campo */
  avisoDaLocalizacao?: string;
  aoUsarLocalizacao: () => void;
}) {
  const navigate = useNavigate();
  const nonce = useRouter().options.ssr?.nonce;
  const idBase = useId();
  const idPergunta = useId();
  const campo = useRef<HTMLInputElement>(null);
  const estados = useRef<HTMLDetailsElement>(null);
  const painel = useRef<HTMLDivElement>(null);
  const [texto, setTexto] = useState("");
  const [sugestoes, setSugestoes] = useState<Sugestoes>({ fase: "parado" });
  // null = a pessoa não mexeu nos ramos (vale o termo da URL); "" = desmarcou
  const [ramo, setRamo] = useState<string | null>(null);
  const [perguntaEstado, setPerguntaEstado] = useState<string | null>(null);
  const [indicar, setIndicar] = useState<string | null>(null);
  // a lista de sugestões flutua sobre a página: só com o foco no campo e até o Esc
  const [comFoco, setComFoco] = useState(false);
  const [recolhida, setRecolhida] = useState(false);
  // o esqueleto tem a altura da última resposta (uma linha antes da primeira): assim a lista
  // não encolhe quando a resposta chega, só cresce
  const [linhasDoEsqueleto, setLinhasDoEsqueleto] = useState(1);
  // a cidade lembrada neste aparelho (lida antes da pintura; no HTML do servidor quem a
  // mostra é o script de cidade-lembrada.ts, e o React refaz o mesmo aqui)
  const [lembrada, setLembrada] = useState<CidadeDoCatalogo | null>(null);
  // O script da primeira pintura não entra em duas telas: na cidade sem estabelecimento (ele
  // ofereceria a que acabou de falhar; ali o React esquece essa e, se houver OUTRA lembrada,
  // a oferece depois de acordar) e em "Qual Campinas?", onde as respostas já são a ação
  // principal e um terceiro botão em destaque disputaria com elas (ali nem o React oferece)
  const ofereceContinuar =
    motivo !== "cidade-vazia" && !(motivo === "qual-cidade" && escolha.comONome.length > 1);
  useLayoutEffect(() => {
    // a lista desta cidade voltou sem nenhum estabelecimento: não é mais oferecida
    if (motivo === "cidade-vazia") esquecerCidade({ uf: busca.uf, cidade: busca.cidade });
    setLembrada(ofereceContinuar || motivo === "cidade-vazia" ? lerCidadeLembrada() : null);
  }, [motivo, busca.uf, busca.cidade, ofereceContinuar]);
  const online = useSyncExternalStore(
    assinarRede,
    () => navigator.onLine,
    () => true,
  );

  const termo = ramo ?? busca.q;
  // o que segue junto para a cidade escolhida: tudo da URL, com o ramo marcado no lugar do termo
  const base = { ...busca, q: termo, uf: "", cidade: "" };
  const estadoDaTela =
    motivo === "estado" || motivo === "cidade-vazia" ? busca.uf.toUpperCase() : "";
  const lido = lerCidadeDigitada(texto);
  const pedido = lido ? { cidade: lido.cidade, uf: lido.uf ?? (estadoDaTela || null) } : null;
  const cidadeDoPedido = pedido?.cidade ?? "";
  const ufDoPedido = pedido?.uf ?? null;

  // a localização falhou: quem volta para esta tela cai direto no campo
  useEffect(() => {
    if (avisoDaLocalizacao) campo.current?.focus();
  }, [avisoDaLocalizacao]);

  // sugestões: espera a digitação parar; só a resposta do pedido mais recente vale
  useEffect(() => {
    if (cidadeDoPedido.length < 2) {
      setSugestoes({ fase: "parado" });
      return;
    }
    let vigente = true;
    setSugestoes({ fase: "carregando" });
    const relogio = setTimeout(() => {
      buscarSugestoesDeCidade({
        data: { texto: cidadeDoPedido.slice(0, 60), ...(ufDoPedido ? { uf: ufDoPedido } : {}) },
      }).then(
        (r) => {
          if (!vigente) return;
          if (r.estado === "ok") setLinhasDoEsqueleto(Math.max(1, r.cidades.length));
          setSugestoes(
            r.estado === "ok" ? { fase: "pronto", cidades: r.cidades } : { fase: "fora" },
          );
        },
        () => vigente && setSugestoes({ fase: "fora" }),
      );
    }, ESPERA_DA_DIGITACAO_MS);
    return () => {
      vigente = false;
      clearTimeout(relogio);
    };
  }, [cidadeDoPedido, ufDoPedido]);

  function ir(cidade: CidadeDoCatalogo) {
    lembrarCidade(cidade);
    navigate({
      to: "/sou-cliente",
      search: { ...base, uf: cidade.uf, cidade: cidade.cidade },
    });
  }

  function aoTeclarNoCampo(evento: KeyboardEvent<HTMLInputElement>) {
    if (evento.key === "Escape") setRecolhida(true);
    // as setas reabrem a lista recolhida (senão mudariam a opção destacada às escuras)
    if (evento.key === "ArrowDown" || evento.key === "ArrowUp") setRecolhida(false);
    if (evento.key !== "Enter") return;
    // com a lista ABERTA e sugestões nela, o Enter escolhe a destacada (o primitivo cuida);
    // recolhida pelo Esc, vale o que está escrito, nunca uma opção que não está à vista
    if (listaAberta && sugestoes.fase === "pronto" && sugestoes.cidades.length > 0) return;
    evento.preventDefault();
    if (!pedido) return;
    // "Nome, UF" funciona mesmo fora das sugestões; só o nome: a tela pergunta o estado
    if (pedido.uf) ir({ uf: pedido.uf, cidade: pedido.cidade });
    else setPerguntaEstado(pedido.cidade);
  }

  function verPorEstado() {
    if (estados.current) estados.current.open = true;
    estados.current?.querySelector<HTMLElement>("summary")?.focus();
  }

  const semSugestao = sugestoes.fase === "pronto" && sugestoes.cidades.length === 0;
  const listaAberta =
    comFoco && !recolhida && (sugestoes.fase === "carregando" || sugestoes.fase === "pronto");
  // tela baixa: se a lista passa do fim da janela, a página rola só o que falta para ela caber
  useEffect(() => {
    if (listaAberta) painel.current?.scrollIntoView({ block: "nearest" });
  }, [listaAberta, sugestoes]);
  const grupo =
    motivo === "estado" || motivo === "cidade-vazia"
      ? {
          titulo: `Cidades de ${ufName(busca.uf)} com estabelecimentos`,
          cidades: escolha.doEstado,
        }
      : { titulo: "Cidades com mais estabelecimentos", cidades: escolha.atalhos };
  const marcas = [
    ...(ramo === null && busca.q
      ? [{ texto: busca.q, sem: { ...busca, q: "" }, remover: `Remover ${busca.q} da busca` }]
      : []),
    ...(busca.servico
      ? [
          {
            texto: busca.servico,
            sem: { ...busca, servico: "" },
            remover: `Remover ${busca.servico} da busca`,
          },
        ]
      : []),
    ...(busca.data
      ? [
          {
            texto: comMaiuscula(nomeDoDia(busca.data)),
            sem: { ...busca, data: "" },
            remover: `Remover ${nomeDoDia(busca.data)} da busca`,
          },
        ]
      : []),
  ];
  const cidadeParaIndicar = motivo === "cidade-vazia" ? busca.cidade : indicar;

  return (
    <>
      <header className="grid items-end gap-8 border-b border-border pb-8 lg:grid-cols-[1fr_560px]">
        <div>
          <h1 className="font-display text-4xl font-black tracking-tighter sm:text-6xl">
            <Titulo
              busca={busca}
              motivo={motivo}
              escolha={escolha}
              termo={busca.servico || termo}
            />
          </h1>
          {/* a pergunta "Qual Campinas?" tem as respostas logo abaixo dela */}
          {motivo === "qual-cidade" && escolha.comONome.length > 1 ? (
            <ul
              aria-label={`Cidades com o nome ${busca.cidade}`}
              className="mt-4 flex flex-wrap gap-2"
            >
              {escolha.comONome.map((c) => (
                <li key={c.uf}>
                  <a
                    href={enderecoDaBusca({ ...base, ...c })}
                    onClick={() => lembrarCidade(c)}
                    className={RESPOSTA}
                  >
                    {c.cidade}, {c.uf}
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
          <p className="mt-3 text-lg text-muted-foreground">
            Diga a cidade ou use sua localização para ver quem atende perto de você.
          </p>
          {marcas.length > 0 ? (
            <ul aria-label="O que você procura" className="mt-4 flex flex-wrap gap-2">
              {marcas.map((marca) => (
                <li key={marca.remover}>
                  <a
                    href={enderecoDaBusca(marca.sem)}
                    aria-label={marca.remover}
                    className={cn(ATALHO, "font-normal text-muted-foreground")}
                  >
                    {marca.texto}
                    <X className="ml-2 h-4 w-4" aria-hidden="true" />
                  </a>
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        {/* data-lembrada (posto pelo script antes da pintura e pelo React depois) mostra o
            "Continuar em X" e troca o rótulo do campo, sem nada se mexer */}
        <div
          id={ID_DO_BLOCO}
          data-lembrada={lembrada ? "" : undefined}
          suppressHydrationWarning
          className="group grid gap-3"
        >
          <a
            // a busca já validada pela rota, para o script da primeira pintura montar o endereço
            data-continuar={enderecoDaBusca(base).split("?")[1] ?? ""}
            suppressHydrationWarning
            href={lembrada ? enderecoDaBusca({ ...base, ...lembrada }) : undefined}
            className={cn(RESPOSTA, "hidden h-12 justify-center group-data-[lembrada]:inline-flex")}
          >
            Continuar em{" "}
            <span data-cidade-lembrada suppressHydrationWarning className="ml-1">
              {lembrada ? `${lembrada.cidade}, ${lembrada.uf}` : ""}
            </span>
          </a>
          <div>
            {/* o nome acessível do campo vem do `label` do Command (rótulo só para leitor de tela) */}
            <p aria-hidden="true" className="mb-1 text-sm font-semibold">
              <span className="group-data-[lembrada]:hidden">Sua cidade</span>
              <span className="hidden group-data-[lembrada]:inline">Outra cidade</span>
            </p>
            <Command
              label={lembrada ? "Outra cidade" : "Sua cidade"}
              shouldFilter={false}
              onFocus={() => {
                setComFoco(true);
                // o Esc vale para a vez em que foi apertado: voltar ao campo mostra de novo
                setRecolhida(false);
              }}
              onBlur={() => setComFoco(false)}
              // o campo não tem contorno próprio: o anel de foco é o da caixa (focus-within);
              // a lista de sugestões flutua presa a esta caixa (por isso relative e sem corte)
              className="relative h-auto overflow-visible rounded-md border border-input bg-background focus-within:ring-2 focus-within:ring-ring [&_[cmdk-input-wrapper]]:border-b-0"
            >
              <CommandInput
                ref={campo}
                value={texto}
                onValueChange={(valor) => {
                  setTexto(valor);
                  setPerguntaEstado(null);
                  setRecolhida(false);
                }}
                onKeyDown={aoTeclarNoCampo}
                placeholder="Ex.: Campinas"
                maxLength={100}
                // O indicador de foco deste campo é o anel da caixa (focus-within, acima). A regra
                // de base de :focus-visible ainda punha no próprio campo um halo de 2 px na cor
                // da página, que aqui não aparece e passava por indicador (1,00:1 medido na qa/):
                // sem ele, o campo não tem desenho próprio e o que vale é o anel da caixa.
                className="h-12 text-base focus-visible:shadow-none"
              />
              {/* Flutua sobre a página (nada abaixo se mexe quando abre). O mousedown não tira o
                  foco do campo, senão a lista fecharia antes do clique na opção.
                  Dentro da lista só entram opções: o aviso e o esqueleto ficam fora dela. */}
              <div
                ref={painel}
                onMouseDown={(evento) => evento.preventDefault()}
                className={cn(
                  "absolute inset-x-0 top-full z-20 mt-1 scroll-mb-2 overflow-hidden rounded-md border border-input bg-background shadow-lg",
                  listaAberta ? "" : "hidden",
                )}
              >
                <CommandList label="Cidades sugeridas" className="max-h-72">
                  {sugestoes.fase === "pronto"
                    ? sugestoes.cidades.map((c) => (
                        <CommandItem
                          key={`${c.uf}-${c.cidade}`}
                          value={`${c.cidade}, ${c.uf}`}
                          onSelect={() => ir(c)}
                          className="min-h-11"
                        >
                          <span aria-hidden="true">
                            {c.cidade}, {c.uf}
                          </span>
                          <span className="sr-only">
                            {c.cidade}, {ufName(c.uf)}
                          </span>
                        </CommandItem>
                      ))
                    : null}
                  {semSugestao && escolha.estados.length > 0 ? (
                    <CommandItem
                      value="ver-por-estado"
                      onSelect={verPorEstado}
                      className="min-h-11"
                    >
                      Ver cidades por estado
                    </CommandItem>
                  ) : null}
                  {semSugestao && citySlug(cidadeDoPedido) ? (
                    <CommandItem
                      value="indicar-um-salao"
                      onSelect={() => setIndicar(cidadeDoPedido)}
                      className="min-h-11"
                    >
                      Indicar um estabelecimento em {cidadeDoPedido}
                    </CommandItem>
                  ) : null}
                </CommandList>
                {sugestoes.fase === "carregando" ? (
                  <div role="status" className="max-h-72 overflow-hidden">
                    <span className="sr-only">Carregando cidades…</span>
                    {Array.from({ length: linhasDoEsqueleto }, (_, n) => (
                      <div key={n} aria-hidden="true" className="h-11 p-1">
                        <div className="h-full rounded-sm bg-muted" />
                      </div>
                    ))}
                  </div>
                ) : null}
                {semSugestao ? (
                  <p role="status" className="border-t border-border px-3 py-3 text-sm">
                    Ainda não há estabelecimentos em “{cidadeDoPedido}”.
                  </p>
                ) : null}
              </div>
            </Command>
            <p className="mt-1 text-xs text-muted-foreground">
              Não achou na lista? Digite a cidade e o estado, como “Campinas, SP”, e aperte Enter.
            </p>
          </div>

          {perguntaEstado ? (
            <label htmlFor={idPergunta} className="grid gap-1 text-sm font-semibold">
              Em qual estado fica {perguntaEstado}?
              <select
                id={idPergunta}
                defaultValue=""
                onChange={(evento) =>
                  evento.target.value && ir({ uf: evento.target.value, cidade: perguntaEstado })
                }
                className="h-12 rounded-md border border-input bg-background px-3 text-base font-normal"
              >
                <option value="" disabled>
                  Escolha o estado
                </option>
                {SIGLAS_DOS_ESTADOS.map((uf) => (
                  <option key={uf} value={uf}>
                    {ufName(uf)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}

          <Button type="button" variant="outline" className="h-12" onClick={aoUsarLocalizacao}>
            <LocateFixed className="mr-2 h-4 w-4" aria-hidden="true" />
            {avisoDaLocalizacao ? "Tentar a localização de novo" : "Usar minha localização"}
          </Button>
          <p role="status" aria-live="polite" className="min-h-10 text-sm text-muted-foreground">
            {avisoDaLocalizacao ??
              "Usamos sua localização só para ordenar por distância; ela não fica salva."}
          </p>
          {online ? null : (
            <p role="status" className="rounded-md border border-border p-3 text-sm">
              Sem conexão. Você pode escolher a cidade; a busca volta quando a internet voltar.
            </p>
          )}
        </div>
        {/* só no HTML do servidor este script roda (antes da primeira pintura) */}
        {ofereceContinuar ? (
          <script
            nonce={nonce}
            suppressHydrationWarning
            dangerouslySetInnerHTML={{ __html: scriptDaCidadeLembrada(ID_DO_BLOCO) }}
          />
        ) : null}
      </header>

      {cidadeParaIndicar && citySlug(cidadeParaIndicar) ? (
        <IndicarSalao
          cidadeNome={cidadeParaIndicar}
          cidadeSlug={citySlug(cidadeParaIndicar)}
          uf={motivo === "cidade-vazia" ? busca.uf.toUpperCase() : ufDoPedido}
          semLojas
        />
      ) : null}

      <section aria-labelledby={`${idBase}-ramos`} className="border-b border-border py-6">
        <h2 id={`${idBase}-ramos`} className="text-base font-bold">
          O que você procura?
        </h2>
        <ul className="mt-3 flex flex-wrap gap-2">
          {RAMOS_DA_VITRINE.map((nome) => {
            const marcado = termo.toLowerCase() === nome.toLowerCase();
            return (
              <li key={nome}>
                <button
                  type="button"
                  aria-pressed={marcado}
                  onClick={() => setRamo(marcado ? "" : nome)}
                  // cn resolve o conflito de cores: sem ele o texto escuro vencia e o nome sumia
                  className={cn(
                    ATALHO,
                    marcado && "border-foreground bg-foreground text-background",
                  )}
                >
                  {nome}
                </button>
              </li>
            );
          })}
        </ul>
      </section>

      <section aria-labelledby={`${idBase}-cidades`} className="border-b border-border py-6">
        <h2 id={`${idBase}-cidades`} className="text-base font-bold">
          {grupo.titulo}
        </h2>
        {escolha.disponivel ? (
          grupo.cidades.length > 0 ? (
            <ul className="mt-3 flex flex-wrap gap-2">
              {grupo.cidades.map((c) => (
                <li key={`${c.uf}-${c.cidade}`}>
                  <a
                    href={enderecoDaBusca({ ...base, ...c })}
                    onClick={() => lembrarCidade(c)}
                    className={ATALHO}
                  >
                    {c.cidade}, {c.uf}
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground">
              Nenhuma cidade com estabelecimentos por aqui ainda.
            </p>
          )
        ) : (
          <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 text-sm">
            <p>Não deu para carregar as cidades agora.</p>
            <a href={enderecoDaBusca(busca)} className={ATALHO}>
              Tentar de novo
            </a>
          </div>
        )}
        {motivo === "estado" || motivo === "cidade-vazia" ? (
          <a
            href={enderecoDaBusca(base)}
            className="mt-4 inline-flex min-h-11 items-center text-sm font-semibold underline"
          >
            Trocar estado
          </a>
        ) : null}
      </section>

      {escolha.estados.length > 0 ? (
        <details ref={estados} className="py-4">
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-semibold underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
            Ver por estado
          </summary>
          <ul className="mt-3 flex flex-wrap gap-2">
            {escolha.estados.map((uf) => (
              <li key={uf}>
                <a href={enderecoDaBusca({ ...base, uf })} className={ATALHO}>
                  {ufName(uf)}
                </a>
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      {/* as páginas de cidade (as do buscador), com link comum no HTML do servidor */}
      {motivo === "sem-lugar" && escolha.paginas.length > 0 ? (
        <nav aria-labelledby={`${idBase}-paginas`} className="border-t border-border py-6">
          <h2 id={`${idBase}-paginas`} className="text-base font-bold">
            Estabelecimentos por cidade
          </h2>
          <ul className="mt-1 flex flex-wrap gap-x-6">
            {escolha.paginas.map((p) => (
              <li key={p.caminho}>
                <a
                  href={p.caminho}
                  className="inline-flex min-h-11 items-center text-sm underline hover:text-gold-ink"
                >
                  {p.cidade}, {p.uf}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
    </>
  );
}

function Titulo({
  busca,
  motivo,
  escolha,
  termo,
}: {
  busca: BuscaDaRota;
  motivo: Motivo;
  escolha: DadosDaEscolha;
  termo: string;
}) {
  if (motivo === "cidade-vazia") {
    return (
      <>
        Ainda não há estabelecimentos em {busca.cidade}, {busca.uf.toUpperCase()}
      </>
    );
  }
  if (motivo === "estado") return <>Em qual cidade de {ufName(busca.uf)}?</>;
  if (motivo === "qual-cidade") {
    if (escolha.comONome.length > 1) return <>Qual {busca.cidade}?</>;
    // sem lista de cidades não dá para dizer que a cidade não existe
    if (!escolha.disponivel) return <>Em qual cidade?</>;
    return <>Ainda não há estabelecimentos em “{busca.cidade}”</>;
  }
  if (termo) {
    return termo.length <= TERMO_QUE_CABE_NO_TITULO ? (
      <>{comMaiuscula(termo)} em qual cidade?</>
    ) : (
      <>Em qual cidade?</>
    );
  }
  return (
    <>
      Encontre onde <span className="text-gold-ink">agendar</span>
    </>
  );
}
