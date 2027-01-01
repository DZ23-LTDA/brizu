import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Loader2,
  Plus,
  Pencil,
  Trash2,
  Search,
  AlertCircle,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { formatDateTimeLocal } from "@/lib/comum/datetime";
import { emSuporte } from "@/lib/conta/aba-do-suporte";
import { campoParaInstante, instanteParaCampo } from "@/lib/loja/data-e-hora-do-campo";
import { useActiveShop } from "@/hooks/use-active-shop";
import { AVISO_FORMATO_REAIS, centavosDoCampo, centavosParaTexto } from "@/lib/financeiro/dinheiro";
import { ListaOcultaAoSuporte } from "@/components/admin/lista-oculta-ao-suporte";
import { CampoDeReais } from "@/components/campo-de-reais";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
import { ConfirmarAcao } from "@/components/ui/confirmar-acao";
import { ErroComMensagemPronta } from "@/lib/comum/erro-com-mensagem-pronta";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { gravacaoRecusada } from "@/lib/loja/gravacao-recusada";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { relogioDaLoja } from "@/lib/shop-clock";
import { missingRequiredFields } from "./campos-obrigatorios";
import { CampoBuscaCliente } from "./campo-busca-cliente";

/** O Select não aceita opção com valor vazio: a escolha vazia usa esta marca, que nunca é gravada. */
const ESCOLHA_VAZIA = "__vazio";

export type FieldDef =
  | {
      name: string;
      label: string;
      type: "text" | "textarea" | "number" | "datetime" | "date";
      required?: boolean;
      placeholder?: string;
    }
  | { name: string; label: string; type: "boolean"; required?: boolean }
  | {
      name: string;
      label: string;
      type: "select";
      options: { value: string; label: string }[];
      required?: boolean;
      /** campo opcional: o nome da escolha vazia ("Qualquer serviço") */
      vazio?: string;
    }
  | {
      name: string;
      label: string;
      type: "multiselect";
      options: { value: string; label: string }[];
      required?: boolean;
    }
  | { name: string; label: string; type: "money_cents"; required?: boolean }
  // escolhe um cliente pela busca no servidor (nome/telefone mascarado), sem carregar todas as fichas
  | { name: string; label: string; type: "busca_cliente"; required?: boolean };

type Column = {
  key: string;
  label: string;
  render?: (v: unknown, row: Record<string, unknown>) => React.ReactNode;
};

interface SimpleCrudProps<T extends Record<string, unknown> = Record<string, unknown>> {
  title: string;
  description?: string;
  table: string;
  /** De onde a lista é lida, quando a tabela não entrega todas as colunas. Gravar continua na tabela. */
  leitura?: string;
  fields: FieldDef[];
  columns: Column[];
  defaults?: Partial<T>;
  orderBy?: { column: string; ascending?: boolean };
  /** Listas derivadas ou históricas não podem ser adulteradas pela tela administrativa. */
  readOnly?: boolean;
  /** Entidades com histórico/referências devem ser desativadas por edição. */
  allowDelete?: boolean;
  /** Muda quando outra ação da tela gravou na tabela: a lista é lida de novo. */
  versao?: number;
  /** A tabela guarda texto livre e o banco não a entrega à sessão de suporte (20261124003578). */
  ocultaAoSuporte?: boolean;
}

type Row = Record<string, unknown> & { id: string };

export function SimpleCrud<T extends Record<string, unknown> = Record<string, unknown>>({
  title,
  description,
  table,
  leitura = table,
  fields,
  columns,
  defaults,
  orderBy,
  readOnly = false,
  allowDelete = true,
  versao,
  ocultaAoSuporte = false,
}: SimpleCrudProps<T>) {
  const { shop, loading: lendoLoja } = useActiveShop({ kind: "admin" });
  // o campo de data e hora e as colunas falam o relógio da loja, não o do aparelho
  const fuso = relogioDaLoja(shop);
  // as linhas ficam junto da loja que as carregou: na troca A→B nada da A é
  // exibido nem clicável, nem no intervalo antes da carga da B (derivado no render)
  const [carga, setCarga] = useState<{ loja: string | null; linhas: Row[]; total: number }>({
    loja: null,
    linhas: [],
    total: 0,
  });
  const daLojaAtual = carga.loja !== null && carga.loja === (shop?.id ?? null);
  const rows = daLojaAtual ? carga.linhas : [];
  const totalCount = daLojaAtual ? carga.total : 0;
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Row | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Set<string>>(new Set());
  // campos de dinheiro cujo valor guardado a tela não sabe mostrar (ver comDinheiroEmTexto)
  const [dinheiroIntocavel, setDinheiroIntocavel] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const [page, setPage] = useState(0);
  const pageSize = 20;

  const searchField = useMemo(
    () => fields.find((field) => field.type === "text" || field.type === "textarea"),
    [fields],
  );

  const emptyForm = useMemo<Record<string, unknown>>(() => {
    const f: Record<string, unknown> = {};
    for (const fd of fields) {
      if (fd.type === "boolean") f[fd.name] = true;
      else if (fd.type === "multiselect") f[fd.name] = [];
      else f[fd.name] = "";
    }
    return f;
  }, [fields]);
  const [form, setForm] = useState<Record<string, unknown>>(emptyForm);

  // cada carga ganha um número; só a mais recente grava o estado. Na troca de
  // loja (A→B) a resposta atrasada da A é descartada, em vez de aparecer na B.
  const geracaoRef = useRef(0);
  // loja em vigor AGORA (atualizada a cada render): um load() antigo, chamado
  // por uma mutação que terminou depois da troca, ainda carrega a loja anterior
  // na closure — ele sai sem tocar no estado nem consumir geração
  const lojaAtualRef = useRef<string | null>(null);
  lojaAtualRef.current = shop?.id ?? null;

  const load = useCallback(async () => {
    if ((shop?.id ?? null) !== lojaAtualRef.current) return;
    const geracao = ++geracaoRef.current;
    if (!shop) {
      setCarga({ loja: null, linhas: [], total: 0 });
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadError(null);
    let q = supabase
      .from(leitura as never)
      .select("*", { count: "exact" })
      .eq("shop_id", shop.id);

    if (searchField && deferredSearch) {
      q = q.ilike(searchField.name, `%${deferredSearch}%`);
    }

    if (orderBy) {
      q = q.order(orderBy.column, { ascending: orderBy.ascending ?? false });
    } else {
      q = q.order("created_at", { ascending: false });
    }

    const from = page * pageSize;
    const to = from + pageSize - 1;
    q = q.range(from, to);

    try {
      const { data, error, count } = await q;
      if (geracao !== geracaoRef.current || shop.id !== lojaAtualRef.current) return;
      if (error) throw error;

      const nextRows = (data ?? []) as unknown as Row[];
      const nextCount = count ?? 0;
      // Após excluir o último item de uma página, volte para a página anterior
      // em vez de deixar o usuário preso em uma lista vazia.
      if (nextRows.length === 0 && page > 0 && nextCount <= page * pageSize) {
        setPage((current) => Math.max(0, current - 1));
        return;
      }
      setCarga({ loja: shop.id, linhas: nextRows, total: nextCount });
    } catch {
      if (geracao !== geracaoRef.current) return;
      setLoadError("Não foi possível carregar os registros.");
      toast.error("Não foi possível carregar os registros.");
    } finally {
      if (geracao === geracaoRef.current) setLoading(false);
    }
  }, [deferredSearch, leitura, orderBy, page, pageSize, searchField, shop]);

  useEffect(() => {
    setPage(0);
  }, [deferredSearch, shop?.id, table]);

  // trocou de loja: fecha edição e exclusão abertas, que apontam para linhas da
  // loja anterior (salvar ali gravaria na loja errada)
  useEffect(() => {
    setOpen(false);
    setEditing(null);
    setDeletingId(null);
  }, [shop?.id]);

  useEffect(() => {
    void load();
  }, [load, versao]);

  /*
   * Dinheiro no formulário é TEXTO em reais ("1.234,56"); vira centavos só ao salvar.
   * Centavos vêm como número (int4) ou, se a coluna um dia for bigint, como texto só de
   * dígitos: os dois viram "1.234,56". Um valor guardado que a tela não sabe mostrar
   * (negativo, fracionário, acima do int4) fica INTOCÁVEL: o campo trava e o salvar não
   * mexe nele (em vez de aparecer vazio e ser regravado como nulo).
   */
  function comDinheiroEmTexto(f: Record<string, unknown>): {
    form: Record<string, unknown>;
    intocaveis: Set<string>;
  } {
    const saida = { ...f };
    const intocaveis = new Set<string>();
    for (const fd of fields) {
      if (fd.type !== "money_cents") continue;
      const v = saida[fd.name];
      const centavos =
        typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : null;
      if (centavos !== null) {
        const texto = centavosParaTexto(centavos);
        if (texto === "") intocaveis.add(fd.name);
        saida[fd.name] = texto;
      } else if (typeof v === "string" && v.trim() !== "") {
        // texto que não é centavo (ex.: "-1000" de uma coluna bigint): também intocável
        intocaveis.add(fd.name);
        saida[fd.name] = "";
      } else {
        saida[fd.name] = "";
      }
    }
    return { form: saida, intocaveis };
  }

  function openNew() {
    setEditing(null);
    const { form: f, intocaveis } = comDinheiroEmTexto({ ...emptyForm, ...(defaults ?? {}) });
    setForm(f);
    setDinheiroIntocavel(intocaveis);
    setFieldErrors(new Set());
    setOpen(true);
  }
  function openEdit(row: Row) {
    setEditing(row);
    const f: Record<string, unknown> = {};
    for (const fd of fields) {
      const v = row[fd.name];
      if (fd.type === "datetime" && typeof v === "string") f[fd.name] = instanteParaCampo(v, fuso);
      else if (fd.type === "multiselect") f[fd.name] = Array.isArray(v) ? v : [];
      else f[fd.name] = v ?? (fd.type === "boolean" ? true : "");
    }
    const convertido = comDinheiroEmTexto(f);
    setForm(convertido.form);
    setDinheiroIntocavel(convertido.intocaveis);
    setFieldErrors(new Set());
    setOpen(true);
  }

  async function save() {
    if (!shop || saving) return;
    const missing = missingRequiredFields(fields, form).filter((n) => !dinheiroIntocavel.has(n));
    if (missing.length > 0) {
      setFieldErrors(new Set(missing));
      toast.error("Preencha os campos obrigatórios.");
      return;
    }

    // valor em reais ambíguo ("1,234") ou inválido não grava: nada de 1,23 no lugar de 1.234
    const dinheiroIlegivel = fields.find(
      (fd) =>
        fd.type === "money_cents" &&
        !dinheiroIntocavel.has(fd.name) &&
        typeof form[fd.name] === "string" &&
        Number.isNaN(centavosDoCampo(form[fd.name] as string) ?? 0),
    );
    if (dinheiroIlegivel) {
      toast.error(`${dinheiroIlegivel.label}: ${AVISO_FORMATO_REAIS}`);
      return;
    }

    setFieldErrors(new Set());
    setSaving(true);
    const payload: Record<string, unknown> = { shop_id: shop.id, ...(defaults ?? {}) };
    // nem um default regrava por cima de um valor guardado que a tela travou
    for (const nome of dinheiroIntocavel) delete payload[nome];
    for (const fd of fields) {
      // valor guardado que a tela não sabe mostrar: o salvar não toca nele
      if (dinheiroIntocavel.has(fd.name)) continue;
      let v = form[fd.name];
      // dinheiro só com espaços é vazio (não vira R$ 0,00)
      if (fd.type === "money_cents" && typeof v === "string" && v.trim() === "") v = "";
      if (v === "" && !fd.required) {
        // Em criação, preserve defaults/constraints definidos pelo banco. Em
        // edição, vazio significa limpar um campo realmente opcional.
        if (editing) payload[fd.name] = null;
        continue;
      }
      if (fd.type === "number") v = Number(v);
      if (fd.type === "money_cents") {
        const c = centavosDoCampo(String(v));
        // obrigatório vazio já foi barrado acima; aqui só chega texto legível
        if (c === null || Number.isNaN(c)) continue;
        v = c;
      }
      if (fd.type === "datetime") v = v ? campoParaInstante(v as string, fuso) : null;
      if ((fd.type === "text" || fd.type === "textarea") && v === "") v = null;
      payload[fd.name] = v;
    }
    try {
      let error;
      if (editing) {
        const res = await supabase
          .from(table as never)
          .update(payload as never)
          .eq("id", editing.id)
          .eq("shop_id", shop.id)
          .select("id");
        error = res.error;
        // a RLS barra a edição sem erro: zero linhas não é "Atualizado"
        if (!error && !res.data?.length) throw await gravacaoRecusada(shop.id);
      } else {
        const res = await supabase.from(table as never).insert(payload as never);
        error = res.error;
      }
      if (error) throw await gravacaoRecusada(shop.id, error);
      toast.success(editing ? "Atualizado" : "Criado");
      setOpen(false);
      await load();
    } catch (e) {
      toast.error(mensagemDeErroParaTela(e, "Não foi possível salvar o registro."));
    } finally {
      setSaving(false);
    }
  }

  // quem chama é o ConfirmarAcao: a falha sobe e aparece dentro do diálogo
  async function remove(id: string) {
    if (!shop)
      throw new ErroComMensagemPronta(
        "Nenhum estabelecimento ativo. Atualize a página e tente de novo.",
      );
    const { data: excluidos, error } = await supabase
      .from(table as never)
      .delete()
      .eq("id", id)
      .eq("shop_id", shop.id)
      .select("id");
    if (error || !excluidos?.length) throw await gravacaoRecusada(shop.id, error ?? undefined);
    toast.success("Excluído");
    await load();
  }

  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));

  if (ocultaAoSuporte && emSuporte()) {
    return (
      <div className="space-y-4">
        <h1 className="text-2xl md:text-3xl font-bold">{title}</h1>
        <ListaOcultaAoSuporte />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
        <div className="flex-1">
          <h1 className="text-2xl md:text-3xl font-bold">{title}</h1>
          {description && <p className="text-sm text-muted-foreground">{description}</p>}
          {searchField && (
            <div className="mt-3 relative max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder={`Buscar por ${searchField.label.toLowerCase()}...`}
                aria-label={`Buscar por ${searchField.label}`}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
          )}
        </div>
        {!readOnly && (
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogTrigger asChild>
              <Button onClick={openNew}>
                <Plus className="h-4 w-4 mr-1" /> Novo
              </Button>
            </DialogTrigger>

            <DialogContent className="max-w-lg">
              <DialogHeader>
                <DialogTitle>
                  {editing ? "Editar" : "Novo"}: {title}
                </DialogTitle>
                <DialogDescription>
                  {editing
                    ? "Revise e salve os dados do registro."
                    : "Preencha os dados do novo registro."}
                </DialogDescription>
              </DialogHeader>
              <div className="space-y-3 max-h-[60vh] overflow-y-auto">
                {fields.map((fd) => (
                  <div key={fd.name} className="grid gap-1.5">
                    <Label htmlFor={`simple-crud-${fd.name}`}>
                      {fd.label}
                      {fd.required ? " *" : ""}
                    </Label>
                    {fd.type === "textarea" ? (
                      <Textarea
                        id={`simple-crud-${fd.name}`}
                        value={String(form[fd.name] ?? "")}
                        aria-invalid={fieldErrors.has(fd.name)}
                        onChange={(e) => {
                          setForm({ ...form, [fd.name]: e.target.value });
                          setFieldErrors((current) => {
                            const next = new Set(current);
                            next.delete(fd.name);
                            return next;
                          });
                        }}
                        rows={4}
                      />
                    ) : fd.type === "boolean" ? (
                      <Switch
                        id={`simple-crud-${fd.name}`}
                        checked={Boolean(form[fd.name])}
                        onCheckedChange={(c) => setForm({ ...form, [fd.name]: c })}
                      />
                    ) : fd.type === "select" ? (
                      <Select
                        value={String(form[fd.name] || (fd.vazio ? ESCOLHA_VAZIA : ""))}
                        onValueChange={(v) => {
                          setForm({ ...form, [fd.name]: v === ESCOLHA_VAZIA ? "" : v });
                          setFieldErrors((current) => {
                            const next = new Set(current);
                            next.delete(fd.name);
                            return next;
                          });
                        }}
                      >
                        <SelectTrigger
                          id={`simple-crud-${fd.name}`}
                          aria-invalid={fieldErrors.has(fd.name)}
                        >
                          <SelectValue placeholder="Selecione..." />
                        </SelectTrigger>
                        <SelectContent>
                          {fd.vazio && <SelectItem value={ESCOLHA_VAZIA}>{fd.vazio}</SelectItem>}
                          {fd.options.map((o) => (
                            <SelectItem key={o.value} value={o.value}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    ) : fd.type === "busca_cliente" ? (
                      <CampoBuscaCliente
                        shopId={shop?.id}
                        value={String(form[fd.name] ?? "")}
                        onChange={(id) => {
                          setForm({ ...form, [fd.name]: id });
                          setFieldErrors((current) => {
                            const next = new Set(current);
                            next.delete(fd.name);
                            return next;
                          });
                        }}
                      />
                    ) : fd.type === "multiselect" ? (
                      <div
                        id={`simple-crud-${fd.name}`}
                        className="max-h-40 space-y-1 overflow-y-auto rounded-md border p-2"
                        aria-invalid={fieldErrors.has(fd.name)}
                      >
                        {fd.options.length === 0 ? (
                          <p className="p-2 text-xs text-muted-foreground">
                            Nenhuma opção disponível.
                          </p>
                        ) : (
                          fd.options.map((option) => {
                            const selected = Array.isArray(form[fd.name])
                              ? (form[fd.name] as unknown[]).includes(option.value)
                              : false;
                            return (
                              <label
                                key={option.value}
                                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm any-pointer-coarse:min-h-11 hover:bg-muted"
                              >
                                <Checkbox
                                  checked={selected}
                                  onCheckedChange={(checked) => {
                                    const current = Array.isArray(form[fd.name])
                                      ? (form[fd.name] as string[])
                                      : [];
                                    setForm({
                                      ...form,
                                      [fd.name]: checked
                                        ? [...current, option.value]
                                        : current.filter((value) => value !== option.value),
                                    });
                                    setFieldErrors((errors) => {
                                      const next = new Set(errors);
                                      next.delete(fd.name);
                                      return next;
                                    });
                                  }}
                                />
                                <span>{option.label}</span>
                              </label>
                            );
                          })
                        )}
                      </div>
                    ) : fd.type === "money_cents" ? (
                      <CampoDeReais
                        id={`simple-crud-${fd.name}`}
                        disabled={dinheiroIntocavel.has(fd.name)}
                        dicaQuandoVazio={
                          dinheiroIntocavel.has(fd.name)
                            ? "Valor guardado fora do que esta tela edita: ele não será alterado."
                            : undefined
                        }
                        aria-invalid={fieldErrors.has(fd.name)}
                        value={typeof form[fd.name] === "string" ? (form[fd.name] as string) : ""}
                        onValueChange={(texto) => {
                          // texto em reais; type="number" no navegador pt-BR lia "1.234,56"
                          // como 1.23456 e gravava R$ 1,23
                          setForm({ ...form, [fd.name]: texto });
                          setFieldErrors((current) => {
                            const next = new Set(current);
                            next.delete(fd.name);
                            return next;
                          });
                        }}
                      />
                    ) : fd.type === "date" ? (
                      // coluna DATE: data pura (YYYY-MM-DD), sem fuso nem hora — a
                      // janela da promoção é avaliada no relógio da loja pelo banco
                      <Input
                        id={`simple-crud-${fd.name}`}
                        type="date"
                        aria-invalid={fieldErrors.has(fd.name)}
                        value={String(form[fd.name] ?? "").slice(0, 10)}
                        onChange={(e) => setForm({ ...form, [fd.name]: e.target.value })}
                      />
                    ) : fd.type === "datetime" ? (
                      <Input
                        id={`simple-crud-${fd.name}`}
                        type="datetime-local"
                        aria-invalid={fieldErrors.has(fd.name)}
                        value={String(form[fd.name] ?? "")}
                        onChange={(e) => setForm({ ...form, [fd.name]: e.target.value })}
                      />
                    ) : (
                      <Input
                        id={`simple-crud-${fd.name}`}
                        type={fd.type === "number" ? "number" : "text"}
                        placeholder={fd.placeholder}
                        aria-invalid={fieldErrors.has(fd.name)}
                        value={String(form[fd.name] ?? "")}
                        onChange={(e) => {
                          setForm({ ...form, [fd.name]: e.target.value });
                          setFieldErrors((current) => {
                            const next = new Set(current);
                            next.delete(fd.name);
                            return next;
                          });
                        }}
                      />
                    )}
                    {fieldErrors.has(fd.name) && (
                      <p className="text-xs text-destructive" role="alert">
                        Campo obrigatório.
                      </p>
                    )}
                  </div>
                ))}
              </div>
              <DialogFooter>
                <Button variant="outline" onClick={() => setOpen(false)}>
                  Cancelar
                </Button>
                <Button onClick={save} disabled={saving}>
                  {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                  Salvar
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        )}
      </div>

      {loadError ? (
        <Card className="p-6 flex flex-col items-center gap-3 text-center" role="alert">
          <AlertCircle className="h-6 w-6 text-destructive" />
          <p className="text-sm">{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => void load()}>
            Tentar novamente
          </Button>
        </Card>
      ) : loading || lendoLoja ? (
        // com a loja ainda carregando não se sabe se há registros: nunca "Nenhum registro"
        <div className="grid gap-3">
          {[1, 2, 3, 4, 5].map((i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : rows.length === 0 ? (
        <Card className="p-12 text-center text-sm text-muted-foreground">
          {search
            ? "Nenhum resultado para sua busca."
            : readOnly
              ? "Nenhum registro disponível."
              : 'Nenhum registro. Clique em "Novo" para começar.'}
        </Card>
      ) : (
        // abaixo de 768 px cada linha vira um cartão: a tabela rolava de lado e cortava o nome.
        // Os papéis ficam explícitos porque display:block tira a semântica de tabela; no cartão
        // o cabeçalho some e cada célula traz o próprio rótulo, em texto de verdade
        // relative: o texto só para leitor de tela (absolute) fica preso à área que rola; sem
        // isto alargava a página no tablet
        <Card className="relative overflow-x-auto max-md:border-0 max-md:bg-transparent max-md:shadow-none">
          <table role="table" className="w-full text-sm max-md:block">
            <caption className="sr-only">Listagem de registros de {title}</caption>
            <thead role="rowgroup" className="bg-muted/40 text-left max-md:hidden">
              <tr role="row">
                {columns.map((c) => (
                  <th key={c.key} role="columnheader" scope="col" className="px-3 py-2 font-medium">
                    {c.label}
                  </th>
                ))}
                {!readOnly && (
                  <th role="columnheader" scope="col" className="px-3 py-2 w-24">
                    <span className="sr-only">Ações</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody role="rowgroup" className="max-md:grid max-md:gap-2">
              {rows.map((row) => (
                <tr
                  key={row.id}
                  role="row"
                  className="border-t border-border hover:bg-muted/20 max-md:block max-md:rounded-xl max-md:border max-md:bg-card max-md:p-1"
                >
                  {columns.map((c, indice) => (
                    <td
                      key={c.key}
                      id={indice === 0 ? `crud-titulo-${row.id}` : undefined}
                      role="cell"
                      className={cn(
                        "px-3 py-2 max-md:py-1 max-md:[overflow-wrap:anywhere]",
                        // a primeira coluna é o título do cartão; as demais levam o rótulo ao lado
                        indice === 0
                          ? "max-md:block max-md:text-base max-md:font-medium"
                          : "max-md:flex max-md:justify-between max-md:gap-3 max-md:text-right",
                      )}
                    >
                      {indice > 0 && (
                        <span className="shrink-0 text-left text-muted-foreground md:hidden">
                          {c.label}
                        </span>
                      )}
                      {c.render
                        ? c.render(row[c.key], row)
                        : renderDefault(
                            row[c.key],
                            fuso,
                            fields.find((f) => f.name === c.key),
                          )}
                    </td>
                  ))}
                  {!readOnly && (
                    <td role="cell" className="px-3 py-2 max-md:block max-md:py-1">
                      <div className="flex gap-1 justify-end">
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => openEdit(row)}
                          aria-label="Editar registro"
                          aria-describedby={`crud-titulo-${row.id}`}
                        >
                          <Pencil className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        {allowDelete && (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => setDeletingId(row.id)}
                            aria-label="Excluir registro"
                            aria-describedby={`crud-titulo-${row.id}`}
                          >
                            <Trash2 className="h-4 w-4 text-destructive" aria-hidden="true" />
                          </Button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}

      {!loadError && totalCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <span className="text-muted-foreground">
            {totalCount} {totalCount === 1 ? "registro" : "registros"}, página {page + 1} de{" "}
            {pageCount}
          </span>
          <div className="flex gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setPage((current) => Math.max(0, current - 1))}
              disabled={loading || page === 0}
            >
              <ChevronLeft className="h-4 w-4 mr-1" /> Anterior
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setPage((current) => Math.min(pageCount - 1, current + 1))}
              disabled={loading || page + 1 >= pageCount}
            >
              Próxima <ChevronRight className="h-4 w-4 ml-1" />
            </Button>
          </div>
        </div>
      )}

      {allowDelete && !readOnly && (
        <ConfirmarAcao
          aberto={!!deletingId}
          onFechar={() => setDeletingId(null)}
          titulo="Excluir item?"
          descricao={`O registro selecionado em “${title}” será removido permanentemente. Esta ação não pode ser desfeita.`}
          rotuloConfirmar="Excluir"
          onConfirmar={() => (deletingId ? remove(deletingId) : undefined)}
          mensagemDoErro={(e) =>
            e instanceof ErroComMensagemPronta ? e.message : "Não foi possível excluir o registro."
          }
        />
      )}
    </div>
  );
}

function renderDefault(v: unknown, fuso: string, campo?: FieldDef): React.ReactNode {
  if (v === null || v === undefined || v === "")
    return <span className="text-muted-foreground">Não informado</span>;
  if (typeof v === "boolean")
    return <Badge variant={v ? "default" : "outline"}>{v ? "Sim" : "Não"}</Badge>;
  if (typeof v === "object") return <span className="text-xs">{JSON.stringify(v)}</span>;
  const s = String(v);
  if (campo?.type === "select") return campo.options.find((o) => o.value === s)?.label ?? s;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return formatDateTimeLocal(s, fuso);
  return s;
}
