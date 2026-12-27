import { useNavigate } from "@tanstack/react-router";
import { LocateFixed, Search, SlidersHorizontal, X } from "lucide-react";
import { FormEvent, KeyboardEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { LoteDaLista, type ResumoDoLote } from "@/components/catalog/lote-da-lista";
import { QuandoFiltro } from "@/components/catalog/quando-filtro";
import { useMaisResultados } from "@/components/catalog/use-mais-resultados";
import { useVoltaParaALista } from "@/components/catalog/use-volta-para-a-lista";
import {
  amanhaDaPlataforma,
  diaDaBuscaOuVazio,
  hojeDaPlataforma,
  nomeDoDia,
  servicoConsultavel,
} from "@/lib/loja/tem-horario-pagina";
import type { BarberCatalogResult } from "@/lib/loja/barber-catalog.server";
import {
  RAIOS_KM,
  buscarCatalogoPerto,
  type CatalogoPertoResult,
} from "@/lib/loja/catalogo-perto.functions";
import { enderecoDaBusca } from "@/lib/marketplace/escolha-de-cidade";

const SEM_LOTE: CatalogoPertoResult = { items: [], tem_mais: false, proximo_cursor: null };

type Posicao = { latitude: number; longitude: number };
type EstadoPerto =
  | { fase: "desligado"; aviso?: string }
  | { fase: "localizando" }
  | { fase: "buscando"; posicao: Posicao }
  | { fase: "pronto"; posicao: Posicao; resultado: CatalogoPertoResult; raio: number }
  | { fase: "erro"; mensagem: string; posicao?: Posicao; negada?: boolean };

function mensagemDeErroDeLocalizacao(erro: GeolocationPositionError): string {
  if (erro.code === erro.PERMISSION_DENIED) {
    return "Você não liberou a localização. Libere nas configurações do navegador ou busque pela cidade.";
  }
  if (erro.code === erro.TIMEOUT) {
    return "A localização demorou demais. Tente de novo em um lugar com sinal melhor.";
  }
  return "Não consegui descobrir sua localização agora. Busque pela cidade ou tente de novo.";
}

const AVISO_SEM_ACESSO = "Sem acesso à localização: mostrando a busca pela cidade.";
const AVISO_FALHA_GPS = "Não consegui usar sua localização: mostrando a busca pela cidade.";

export type CatalogSearch = {
  q: string;
  uf: string;
  cidade: string;
  bairro: string;
  servico: string;
  disponibilidade: "" | "sim";
  /** dia da busca (AAAA-MM-DD), de hoje até o último dia da etapa de data do /agendar; ausente ou "" = qualquer dia */
  data?: string;
};

export function BarberCatalog({
  result,
  search,
  pedirMais,
  semLugar = false,
  aoVoltarParaAEscolha,
}: {
  result: BarberCatalogResult;
  search: CatalogSearch;
  /** o próximo lote da busca da URL (o perto de mim pede os dele) */
  pedirMais: (cursor: string) => Promise<BarberCatalogResult>;
  /**
   * Aberto pela tela de escolha de cidade ("Usar minha localização"), sem cidade na URL: já
   * começa pedindo a localização e, quando o perto de mim acaba (a pessoa sai, ou a
   * localização falha), devolve a vez para a tela de escolha em vez de buscar pela URL.
   */
  semLugar?: boolean;
  /** `aviso`: por que a localização não serviu (a tela de escolha mostra e foca o campo) */
  aoVoltarParaAEscolha?: (aviso?: string) => void;
}) {
  const navigate = useNavigate();
  const [query, setQuery] = useState(search.q);
  const [neighborhood, setNeighborhood] = useState(search.bairro);
  const [service, setService] = useState(search.servico);
  const [availability, setAvailability] = useState(search.disponibilidade);
  // R57 F3: o dia aplicado na busca ("" = qualquer dia); no perto de mim vale para a busca por GPS
  const [dia, setDia] = useState(search.data ?? "");
  const diaAplicado = useRef(search.data ?? "");
  const [perto, setPerto] = useState<EstadoPerto>(
    semLugar ? { fase: "localizando" } : { fase: "desligado" },
  );
  const [raioKm, setRaioKm] = useState<(typeof RAIOS_KM)[number]>(10);
  // celular (abaixo de md): os filtros ficam num painel que abre pelo botão "Filtros"
  const [filtrosAbertos, setFiltrosAbertos] = useState(false);
  // perto de mim: os filtros da última busca que voltou (o que a lista mostra),
  // não o que está só digitado no painel
  const [aplicadosPerto, setAplicadosPerto] = useState({
    service: search.servico,
    availability: search.disponibilidade as string,
  });
  // os filtros que o usuário APLICOU no perto de mim (ao ligá-lo ou em "Aplicar
  // filtros"); trocar o raio ou pedir mais reaproveita estes, nunca o rascunho do painel
  // começa com os filtros já aplicados na URL (os que a lista mostra antes do perto de mim)
  const filtrosAplicadosPerto = useRef({
    query: search.q,
    service: search.servico,
    availability: search.disponibilidade,
  });
  const idDosFiltros = useId();
  const botaoFiltros = useRef<HTMLButtonElement>(null);
  const formFiltros = useRef<HTMLFormElement>(null);
  // o painel está aberto AGORA (lido no quadro seguinte, quando o estado pode ter mudado)
  const filtrosAbertosAgora = useRef(false);
  // Cada busca/pedido de GPS ganha um número; só o mais recente pode mexer na tela.
  const geracao = useRef(0);
  // falhas seguidas do GPS desde que a pessoa ligou o perto de mim: a partir da
  // segunda, "Aplicar" deixa de insistir e busca pela cidade
  const falhasDeLocalizacao = useRef(0);
  // ao sair da tela, nenhuma resposta pendente (GPS, busca, permissão) age mais
  useEffect(
    () => () => {
      geracao.current++;
    },
    [],
  );
  // aberto sem cidade: a localização é pedida uma vez, ao montar (`semLugar` não muda depois)
  const ligarAoMontar = useRef(ligarPertoDeMim);
  useEffect(() => {
    if (semLugar) ligarAoMontar.current();
  }, [semLugar]);

  /** Sem cidade na URL não há lista para onde voltar: a vez volta para a tela de escolha. */
  function voltarParaAEscolha(aviso?: string): boolean {
    if (!semLugar || !aoVoltarParaAEscolha) return false;
    geracao.current++;
    aoVoltarParaAEscolha(aviso);
    return true;
  }
  // Raio vigente para callbacks que terminam depois (o GPS pode demorar segundos).
  const raioAtual = useRef<number>(10);
  // Filtros vigentes: gravados NA HORA da digitação (não num efeito), para que um
  // callback do GPS que chegue em seguida já veja o valor novo.
  const filtrosAtuais = useRef({ query, service, availability });
  const mudarQuery = (v: string) => {
    filtrosAtuais.current = { ...filtrosAtuais.current, query: v };
    setQuery(v);
  };
  const mudarService = (v: string) => {
    filtrosAtuais.current = { ...filtrosAtuais.current, service: v };
    setService(v);
  };
  const mudarAvailability = (v: "" | "sim") => {
    filtrosAtuais.current = { ...filtrosAtuais.current, availability: v };
    setAvailability(v);
  };

  const modoPerto = perto.fase !== "desligado";
  // os lotes abertos de cada lista: a da URL continua como estava enquanto o perto de mim está ligado
  const daUrl = useMaisResultados(result, pedirMais, !modoPerto);
  const doPerto = useMaisResultados<CatalogoPertoResult["items"][number]>(
    perto.fase === "pronto" ? perto.resultado : SEM_LOTE,
    (cursor) => {
      if (perto.fase !== "pronto") return Promise.reject(new Error("perto_desligado"));
      return pedirPerto(perto.posicao, perto.raio, filtrosAplicadosPerto.current, cursor);
    },
  );
  const exibida = perto.fase === "pronto" ? doPerto : daUrl;
  useVoltaParaALista({
    ligado: !semLugar && !modoPerto,
    busca: search,
    lotes: daUrl.lotes.length,
    refazer: daUrl.refazer,
  });
  // depois de "Mostrar mais resultados", o foco vai para a primeira loja nova; ela aparece onde
  // o botão estava, então a tela só rola quando a lista voltou ao começo. Quem já saiu do botão
  // enquanto a resposta demorava não é puxado de volta
  const lista = useRef<HTMLUListElement>(null);
  const botaoMais = useRef<HTMLButtonElement>(null);
  const foco = exibida.foco;
  useEffect(() => {
    if (!foco) return;
    const ativo = document.activeElement;
    if (ativo && ativo !== document.body && ativo !== botaoMais.current) return;
    const item = [...(lista.current?.children ?? [])].find(
      (li) => (li as HTMLElement).dataset.perfil === foco.id,
    );
    (item as HTMLElement | undefined)?.focus({ preventScroll: !foco.recomecou });
  }, [foco]);
  const naTela = exibida.lotes.reduce((soma, lote) => soma + lote.length, 0);
  const avisoDosLotes =
    exibida.fase === "falha"
      ? "Não deu para carregar mais. Tente de novo."
      : exibida.novos
        ? `Mais ${exibida.novos} ${exibida.novos === 1 ? "estabelecimento" : "estabelecimentos"}. ${naTela} na lista.`
        : perto.fase === "pronto" && naTela === 0
          ? "Nenhum estabelecimento encontrado"
          : "";
  // filtros APLICADOS do painel (os da busca na URL; no perto de mim, só serviços e
  // disponibilidade, os únicos campos do painel que ele usa; a pesquisa do topo
  // não é filtro do painel e não entra na contagem): é o que o resultado reflete
  // a contagem segue a lista mostrada: a do perto de mim só quando ela está na tela
  const filtrosAtivos =
    perto.fase === "pronto"
      ? [aplicadosPerto.service, aplicadosPerto.availability].filter(Boolean).length
      : [search.bairro, search.servico, search.disponibilidade].filter(Boolean).length;
  // aberto sem cidade e ainda sem resultado do perto de mim: não há lista para mostrar
  const esperandoALocalizacao = semLugar && perto.fase !== "pronto";
  const proximoRaio = RAIOS_KM[RAIOS_KM.indexOf(raioKm) + 1];

  // R57 F3 — "tem horário": cada lote consulta as suas lojas e manda o resumo para cá. O serviço
  // é o APLICADO (o da lista): no perto de mim, o da última busca por GPS (ou o da URL antes dela)
  const servicoAplicado = modoPerto ? aplicadosPerto.service : search.servico;
  const [resumos, setResumos] = useState<ReadonlyMap<number, ResumoDoLote>>(new Map());
  const aoResumir = useCallback((indice: number, resumo: ResumoDoLote | null) => {
    setResumos((antes) => {
      const depois = new Map(antes);
      if (resumo) depois.set(indice, resumo);
      else depois.delete(indice);
      return depois;
    });
  }, []);
  const consultados = [...resumos.values()];
  const consultando = consultados.some((r) => r.consultando);
  const respondeu = consultados.length > 0 && !consultando;
  const algumaFalha = respondeu && consultados.some((r) => r.falhou);
  const todasRespostas = respondeu && !algumaFalha;
  const comHorario = consultados.reduce((soma, r) => soma + r.comHorario, 0);
  const consultadas = consultados.reduce((soma, r) => soma + r.lojas, 0);
  const diaEhHoje = dia === hojeDaPlataforma();

  /** Um lote do perto de mim, sempre com o dia vigente: trocar o dia refaz a busca do começo. */
  function pedirPerto(
    posicao: Posicao,
    raio: number,
    filtros: { query: string; service: string; availability: string },
    cursor?: string,
  ) {
    return buscarCatalogoPerto({
      data: {
        latitude: posicao.latitude,
        longitude: posicao.longitude,
        raioKm: raio,
        query: filtros.query,
        service: filtros.service,
        availability: filtros.availability === "sim" ? true : undefined,
        data: diaAplicado.current || undefined,
        cursor,
      },
    });
  }

  /**
   * Busca por perto. `aplicar` = true usa o rascunho do painel (ligar o perto de
   * mim, "Aplicar filtros"); false (raio, dia) reaproveita os últimos aplicados.
   * Os filtros só passam a "aplicados" quando esta busca volta com sucesso: uma
   * tentativa que falha não muda o que raio e dia reaproveitam.
   */
  async function buscarPerto(posicao: Posicao, raio: number, aplicar: boolean) {
    const minha = ++geracao.current;
    const enviados = aplicar ? { ...filtrosAtuais.current } : { ...filtrosAplicadosPerto.current };
    setPerto({ fase: "buscando", posicao });
    try {
      const resultado = await pedirPerto(posicao, raio, enviados);
      if (minha !== geracao.current) return; // resposta velha: descarta
      filtrosAplicadosPerto.current = enviados;
      setAplicadosPerto({ service: enviados.service, availability: enviados.availability });
      falhasDeLocalizacao.current = 0;
      setPerto({ fase: "pronto", posicao, resultado, raio });
    } catch {
      if (minha !== geracao.current) return;
      setPerto({
        fase: "erro",
        posicao,
        mensagem: "A busca por perto de você falhou. Tente de novo em instantes.",
      });
    }
  }

  function ativarPertoDeMim() {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      const mensagem = "Este navegador não informa a localização. Busque pela cidade.";
      if (voltarParaAEscolha(mensagem)) return;
      setPerto({ fase: "erro", mensagem });
      return;
    }
    const pedido = ++geracao.current;
    setPerto({ fase: "localizando" });
    navigator.geolocation.getCurrentPosition(
      (pos) =>
        pedido === geracao.current &&
        void buscarPerto(
          { latitude: pos.coords.latitude, longitude: pos.coords.longitude },
          raioAtual.current,
          true,
        ),
      (erro) => {
        if (pedido !== geracao.current) return;
        if (voltarParaAEscolha(mensagemDeErroDeLocalizacao(erro))) return;
        falhasDeLocalizacao.current++;
        setPerto({
          fase: "erro",
          mensagem: mensagemDeErroDeLocalizacao(erro),
          // o código 1 é a recusa, mesmo num erro sem as constantes da interface
          negada: erro.code === (erro.PERMISSION_DENIED ?? 1),
        });
      },
      { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
    );
  }

  /** O botão "Perto de mim": começa a contagem de falhas do zero. */
  function ligarPertoDeMim() {
    falhasDeLocalizacao.current = 0;
    ativarPertoDeMim();
  }

  function trocarRaio(novo: (typeof RAIOS_KM)[number]) {
    setRaioKm(novo);
    raioAtual.current = novo;
    const posicao =
      perto.fase === "pronto" || perto.fase === "buscando"
        ? perto.posicao
        : perto.fase === "erro"
          ? perto.posicao
          : undefined;
    if (posicao) void buscarPerto(posicao, novo, false);
    // falha sem posição: o raio novo cancela uma consulta de permissão pendente
    else if (perto.fase === "erro") geracao.current++;
  }

  function sairDoPerto() {
    if (voltarParaAEscolha()) return;
    geracao.current++;
    // a lista volta a ser a da URL: o dia também (o escolhido no perto de mim não vale mais)
    diaAplicado.current = search.data ?? "";
    setDia(search.data ?? "");
    setPerto({ fase: "desligado" });
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    // perto de mim ligado: os filtros valem para a busca por GPS, nunca pela URL
    if (perto.fase !== "desligado") {
      if (perto.fase === "localizando") return; // a posição, quando chegar, já usa o painel
      if (perto.posicao) {
        // pronto, em andamento ou falha depois do GPS: refaz com a mesma posição (a
        // geração nova descarta a resposta de uma busca ainda em voo)
        void buscarPerto(perto.posicao, raioKm, true);
      } else if (typeof navigator === "undefined" || !navigator.geolocation) {
        buscarPelaCidadeSemLocalizacao(AVISO_SEM_ACESSO); // navegador sem localização
      } else if (falhasDeLocalizacao.current >= 2) {
        buscarPelaCidadeSemLocalizacao(AVISO_FALHA_GPS); // o GPS falhou duas vezes seguidas
      } else if (perto.fase === "erro" && perto.negada) {
        void aplicarSemLocalizacao();
      } else {
        ativarPertoDeMim(); // localização indisponível ou demorada: pede de novo
      }
      return;
    }
    if (perto.aviso) setPerto({ fase: "desligado" }); // nova busca: o aviso já passou
    buscarPelaUrl();
  }

  /** Localização recusada: se o navegador ainda pode perguntar ("prompt") ou a
   * pessoa já liberou ("granted"), tenta de novo; se a recusa é definitiva
   * ("denied", ou sem como saber), quem apertou Aplicar quer ver resultado: sai
   * do perto de mim e busca pela cidade. */
  async function aplicarSemLocalizacao() {
    const minha = geracao.current;
    let estado: PermissionState | "desconhecido" = "desconhecido";
    try {
      const consulta = await navigator.permissions?.query({ name: "geolocation" });
      if (consulta) estado = consulta.state;
    } catch {
      // navegador sem a consulta de permissão: a recusa que acabou de voltar vale
    }
    if (minha !== geracao.current) return; // a pessoa já fez outra coisa
    // "prompt": o navegador ainda pode perguntar; "granted": a pessoa liberou
    // depois da recusa. Nos dois, tenta de novo (a contagem de falhas segura)
    if (estado === "prompt" || estado === "granted") {
      ativarPertoDeMim();
      return;
    }
    buscarPelaCidadeSemLocalizacao(AVISO_SEM_ACESSO);
  }

  function buscarPelaCidadeSemLocalizacao(aviso: string) {
    if (voltarParaAEscolha(aviso)) return;
    geracao.current++;
    falhasDeLocalizacao.current = 0;
    setPerto({ fase: "desligado", aviso });
    buscarPelaUrl();
  }

  function buscarPelaUrl() {
    navigate({
      to: "/sou-cliente",
      search: {
        q: query,
        // a cidade vem da URL (o painel não a troca); a sigla sai em maiúsculas, como antes
        uf: search.uf.toUpperCase(),
        cidade: search.cidade,
        bairro: neighborhood,
        servico: service,
        disponibilidade: availability,
        data: diaAplicado.current,
      },
    });
  }

  /** Troca o dia da busca: fora do perto de mim vai para a URL; no perto de mim refaz a busca. */
  function escolherDia(escolhido: string) {
    // o campo de data deixa digitar fora da janela: só vale de hoje até o último dia da etapa de data (diaDaBuscaOuVazio)
    const novo = escolhido === "" ? "" : diaDaBuscaOuVazio(escolhido);
    if (escolhido !== "" && novo === "") return;
    if (novo === diaAplicado.current) return;
    diaAplicado.current = novo;
    setDia(novo);
    if (modoPerto) {
      // pronto, buscando ou com erro depois do GPS: refaz com o dia novo (a geração nova descarta
      // a resposta da busca que ainda estiver em voo, que era do dia velho); localizando: o
      // GPS, quando chegar, já usa o dia vigente
      const posicao =
        perto.fase === "localizando" ? undefined : "posicao" in perto ? perto.posicao : undefined;
      if (posicao) void buscarPerto(posicao, raioKm, false);
      return;
    }
    navigate({ to: "/sou-cliente", search: { ...search, data: novo } });
  }

  function abrirOuFecharFiltros() {
    const abrir = !filtrosAbertos;
    filtrosAbertosAgora.current = abrir;
    setFiltrosAbertos(abrir);
    // ao abrir, o foco vai para o 1º campo do painel (depois de ele aparecer); se o
    // painel fechou antes desse quadro, nada (o foco já voltou ao botão)
    if (abrir) {
      requestAnimationFrame(() => {
        if (!filtrosAbertosAgora.current) return;
        formFiltros.current?.querySelector<HTMLElement>("input, select")?.focus();
      });
    }
  }

  function fecharFiltros() {
    filtrosAbertosAgora.current = false;
    setFiltrosAbertos(false);
    // no desktop o botão é md:hidden: sem ele à vista, o foco fica onde está
    // (sem checkVisibility, em navegador antigo, focar um elemento escondido não faz nada)
    const botao = botaoFiltros.current;
    if (botao && (typeof botao.checkVisibility !== "function" || botao.checkVisibility())) {
      botao.focus();
    }
  }

  function aoTeclarNosFiltros(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === "Escape" && filtrosAbertos) {
      event.preventDefault();
      fecharFiltros();
    }
  }

  function aplicarFiltros(event: FormEvent) {
    submit(event);
    // aplicado, o painel fecha e o resultado fica à vista logo abaixo
    if (filtrosAbertos) fecharFiltros();
  }

  const verAmanha = () => escolherDia(amanhaDaPlataforma());

  return (
    <>
      <header className="grid items-end gap-8 border-b border-border pb-8 lg:grid-cols-[1fr_560px]">
        <div>
          <h1 className="font-display text-4xl font-black tracking-tighter sm:text-6xl">
            Encontre onde <span className="text-gold-ink">agendar</span>
          </h1>
          <p className="mt-3 text-lg text-muted-foreground">
            Busque por nome, serviço ou bairro, ou veja o que fica perto de você.
          </p>
        </div>
        <form onSubmit={submit} className="relative">
          <Search
            className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground"
            aria-hidden="true"
          />
          <input
            value={query}
            onChange={(event) => mudarQuery(event.target.value)}
            maxLength={120}
            placeholder="Nome, serviço ou bairro"
            aria-label="Pesquisar estabelecimentos"
            className="h-14 w-full rounded-md border border-input bg-background pl-12 pr-28 text-sm outline-none focus:ring-2 focus:ring-ring"
          />
          <Button
            type="submit"
            className="absolute right-2 top-2 h-10 bg-gold text-gold-foreground hover:bg-gold/90"
          >
            Buscar
          </Button>
        </form>
      </header>

      <div className="flex flex-wrap items-center gap-3 border-b border-border py-4">
        {modoPerto ? (
          <>
            <span className="inline-flex items-center gap-2 text-sm font-semibold">
              <LocateFixed className="h-4 w-4 text-gold-ink" aria-hidden="true" />
              Perto de você
            </span>
            <label className="inline-flex items-center gap-2 text-sm text-muted-foreground">
              até
              <select
                value={raioKm}
                onChange={(event) =>
                  trocarRaio(Number(event.target.value) as (typeof RAIOS_KM)[number])
                }
                aria-label="Distância máxima"
                className="h-9 rounded-md border border-input bg-background px-2 text-sm text-foreground"
              >
                {RAIOS_KM.map((km) => (
                  <option key={km} value={km}>
                    {km} km
                  </option>
                ))}
              </select>
            </label>
            <Button type="button" variant="ghost" size="sm" onClick={sairDoPerto}>
              <X className="mr-1 h-4 w-4" aria-hidden="true" /> Sair do perto de mim
            </Button>
          </>
        ) : (
          <Button type="button" variant="outline" onClick={ligarPertoDeMim}>
            <LocateFixed className="mr-2 h-4 w-4" aria-hidden="true" /> Perto de mim
          </Button>
        )}
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">
          {perto.fase === "localizando"
            ? "Pedindo sua localização ao navegador…"
            : perto.fase === "buscando"
              ? "Procurando perto de você…"
              : perto.fase === "erro"
                ? perto.mensagem
                : perto.fase === "desligado"
                  ? (perto.aviso ??
                    "Usamos sua localização só para ordenar por distância; ela não fica salva.")
                  : null}
        </p>
      </div>

      {/* o Esc fecha o painel com o foco no botão ou em qualquer campo dele */}
      <div onKeyDown={aoTeclarNosFiltros}>
        {/* celular: botão que abre e fecha o painel; desktop (md+): escondido */}
        <div className="border-b border-border py-4 md:hidden">
          <Button
            ref={botaoFiltros}
            type="button"
            variant="outline"
            aria-expanded={filtrosAbertos}
            aria-controls={idDosFiltros}
            onClick={abrirOuFecharFiltros}
          >
            <SlidersHorizontal className="mr-2 h-4 w-4" aria-hidden="true" />
            Filtros
            {filtrosAtivos > 0 ? <span aria-hidden="true">&nbsp;({filtrosAtivos})</span> : null}
            <span className="sr-only">
              {filtrosAtivos === 0
                ? ", nenhum ativo"
                : `, ${filtrosAtivos} ${filtrosAtivos === 1 ? "ativo" : "ativos"}`}
            </span>
          </Button>
        </div>

        <form
          ref={formFiltros}
          id={idDosFiltros}
          onSubmit={aplicarFiltros}
          aria-label="Filtros do catálogo"
          className={`${filtrosAbertos ? "grid" : "hidden"} gap-3 border-b border-border py-5 sm:grid-cols-2 md:grid lg:grid-cols-4`}
        >
          {/* a cidade não é filtro do painel: troca-se num lugar só, em "Trocar cidade" */}
          {modoPerto ? null : (
            <FilterInput label="Bairro" value={neighborhood} onChange={setNeighborhood} />
          )}
          <FilterInput label="Serviços" value={service} onChange={mudarService} />
          <label className="grid min-w-0 gap-1 text-xs font-bold text-muted-foreground">
            Agendamento online
            <select
              value={availability}
              onChange={(event) => mudarAvailability(event.target.value as "" | "sim")}
              className="h-10 any-pointer-coarse:h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm font-normal normal-case tracking-normal text-foreground"
            >
              <option value="">Todos</option>
              <option value="sim">Com agendamento online</option>
            </select>
          </label>
          <Button type="submit" variant="outline" className="self-end">
            Aplicar filtros
          </Button>
        </form>
      </div>

      <QuandoFiltro
        dia={dia}
        temServico={servicoConsultavel(servicoAplicado)}
        onEscolher={escolherDia}
      />

      {esperandoALocalizacao ? null : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-5 text-sm">
            <p className="flex flex-wrap items-center gap-x-4">
              <span role="status" className="font-semibold">
                {perto.fase === "pronto" && naTela > 0
                  ? `Estabelecimentos a até ${perto.raio} km de você`
                  : !modoPerto && search.cidade && search.uf
                    ? `Estabelecimentos em ${search.cidade}, ${search.uf.toUpperCase()}`
                    : null}
              </span>
              {!modoPerto && search.cidade && search.uf ? (
                <a
                  href={enderecoDaBusca({
                    q: search.q,
                    servico: search.servico,
                    data: search.data,
                  })}
                  className="inline-flex min-h-11 items-center underline hover:text-gold-ink"
                >
                  Trocar cidade
                </a>
              ) : null}
            </p>
            <span className="text-muted-foreground">
              {todasRespostas
                ? "Com horário primeiro em cada grupo carregado"
                : perto.fase === "pronto"
                  ? "Mais perto primeiro"
                  : "Mais relevantes"}
            </span>
          </div>
          {/* um resumo só, para leitor de tela (nunca um aviso por cartão) */}
          <p role="status" aria-live="polite" className="sr-only">
            {consultando
              ? "Conferindo os horários desta lista…"
              : respondeu
                ? algumaFalha
                  ? "Não deu para conferir os horários de alguns estabelecimentos desta lista."
                  : `${comHorario} de ${consultadas} estabelecimentos com agendamento online desta lista com horário ${nomeDoDia(dia)}.`
                : ""}
          </p>

          {exibida.lotes[0]?.length ? (
            <ul ref={lista} className="divide-y divide-border border-y border-border">
              {exibida.lotes.map((perfis, indice) => (
                <LoteDaLista
                  key={`${perto.fase === "pronto" ? "perto" : "url"}-${indice}`}
                  indice={indice}
                  perfis={perfis}
                  servico={servicoAplicado}
                  dia={perto.fase === "buscando" ? "" : dia}
                  aoResumir={aoResumir}
                  aoVerAmanha={verAmanha}
                />
              ))}
            </ul>
          ) : (
            <div className="grid min-h-72 place-items-center border-y border-border py-12 text-center">
              <div>
                <Search className="mx-auto h-10 w-10 text-muted-foreground" aria-hidden="true" />
                <h2 className="mt-4 text-xl font-bold">
                  {dia && servicoConsultavel(servicoAplicado)
                    ? `Nenhum lugar${perto.fase === "pronto" ? " perto" : ""} com horário ${nomeDoDia(dia)} para ${servicoAplicado}.`
                    : "Nenhum estabelecimento encontrado"}
                </h2>
                <p className="mt-2 text-sm text-muted-foreground">
                  {perto.fase === "pronto"
                    ? `Nada a até ${perto.raio} km de você. Aumente a distância ou busque pela cidade.`
                    : "Tente ajustar sua busca ou limpar os filtros."}
                </p>
                {dia ? (
                  <div className="mt-5 flex flex-wrap justify-center gap-3">
                    {diaEhHoje ? (
                      <Button type="button" onClick={verAmanha}>
                        Ver amanhã
                      </Button>
                    ) : null}
                    <Button type="button" variant="outline" onClick={() => escolherDia("")}>
                      Qualquer dia
                    </Button>
                  </div>
                ) : null}
                {perto.fase === "pronto" ? (
                  <div className="mt-5 flex flex-wrap justify-center gap-3">
                    {proximoRaio ? (
                      <Button
                        type="button"
                        variant="outline"
                        onClick={() => trocarRaio(proximoRaio)}
                      >
                        Aumentar para {proximoRaio} km
                      </Button>
                    ) : null}
                    <Button type="button" variant="outline" onClick={sairDoPerto}>
                      Escolher cidade
                    </Button>
                  </div>
                ) : (
                  <Button asChild variant="outline" className="mt-5">
                    <a href={enderecoDaBusca({ uf: search.uf, cidade: search.cidade })}>
                      Limpar filtros
                    </a>
                  </Button>
                )}
              </div>
            </div>
          )}

          {exibida.lotes[0]?.length ? (
            <div className="mt-8 grid justify-items-center gap-3 text-center text-sm">
              {exibida.fase === "falha" ? <p>Não deu para carregar mais. Tente de novo.</p> : null}
              {exibida.cursor ? (
                <Button
                  ref={botaoMais}
                  type="button"
                  variant="outline"
                  className="min-h-11 w-full sm:w-auto"
                  // aria-disabled, não disabled: o botão desabilitado perderia o foco do teclado
                  aria-disabled={exibida.fase === "carregando"}
                  onClick={() => void exibida.mostrarMais()}
                >
                  {exibida.fase === "carregando" ? "Carregando…" : "Mostrar mais resultados"}
                </Button>
              ) : exibida.temMais ? null : (
                <p className="text-muted-foreground">
                  Você viu todos os estabelecimentos desta busca.
                </p>
              )}
            </div>
          ) : null}
          {/* a única região viva dos lotes: quantos entraram, ou a falha */}
          <p role="status" aria-live="polite" className="sr-only">
            {avisoDosLotes}
          </p>
        </>
      )}
    </>
  );
}

function FilterInput({
  label,
  value,
  onChange,
  maxLength = 100,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
}) {
  return (
    <label className="grid min-w-0 gap-1 text-xs font-bold text-muted-foreground">
      {label}
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={maxLength}
        className="h-10 any-pointer-coarse:h-11 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm font-normal normal-case tracking-normal text-foreground"
      />
    </label>
  );
}
