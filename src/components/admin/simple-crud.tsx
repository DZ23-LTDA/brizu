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
import { useActiveShop } from "@/hooks/use-active-shop";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { Skeleton } from "@/components/ui/skeleton";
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

export type FieldDef =
  | {
      name: string;
      label: string;
      type: "text" | "textarea" | "number" | "datetime" | "url";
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
    }
  | {
      name: string;
      label: string;
      type: "multiselect";
      options: { value: string; label: string }[];
      required?: boolean;
    }
  | { name: string; label: string; type: "money_cents"; required?: boolean };

export type Column = {
  key: string;
  label: string;
  render?: (v: unknown, row: Record<string, unknown>) => React.ReactNode;
};

export function missingRequiredFields(fields: FieldDef[], form: Record<string, unknown>): string[] {
  return fields
    .filter((field) => field.required)
    .filter((field) => {
      const value = form[field.name];
      return (
        value === null ||
        value === undefined ||
        (typeof value === "string" && !value.trim()) ||
        (Array.isArray(value) && value.length === 0)
      );
    })
    .map((field) => field.name);
}

interface SimpleCrudProps<T extends Record<string, unknown> = Record<string, unknown>> {
  title: string;
  description?: string;
  table: string;
  fields: FieldDef[];
  columns: Column[];
  defaults?: Partial<T>;
  orderBy?: { column: string; ascending?: boolean };
  /** Listas derivadas ou históricas não podem ser adulteradas pela tela administrativa. */
  readOnly?: boolean;
  /** Entidades com histórico/referências devem ser desativadas por edição. */
  allowDelete?: boolean;
}

type Row = Record<string, unknown> & { id: string };

export function SimpleCrud<T extends Record<string, unknown> = Record<string, unknown>>({
  title,
  description,
  table,
  fields,
  columns,
  defaults,
  orderBy,
  readOnly = false,
  allowDelete = true,
}: SimpleCrudProps<T>) {
  const { shop } = useActiveShop({ kind: "admin" });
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
  const [deleting, setDeleting] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const deferredSearch = useDeferredValue(search.trim());
  const [page, setPage] = useState(0);
  const pageSize = 20;

  const searchField = useMemo(
    () =>
      fields.find(
        (field) => field.type === "text" || field.type === "textarea" || field.type === "url",
      ),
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
      .from(table as never)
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
  }, [deferredSearch, orderBy, page, pageSize, searchField, shop, table]);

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
  }, [load]);

  function openNew() {
    setEditing(null);
    setForm({ ...emptyForm, ...(defaults ?? {}) });
    setFieldErrors(new Set());
    setOpen(true);
  }
  function openEdit(row: Row) {
    setEditing(row);
    const f: Record<string, unknown> = {};
    for (const fd of fields) {
      const v = row[fd.name];
      if (fd.type === "datetime" && typeof v === "string") f[fd.name] = v.slice(0, 16);
      else if (fd.type === "multiselect") f[fd.name] = Array.isArray(v) ? v : [];
      else f[fd.name] = v ?? (fd.type === "boolean" ? true : "");
    }
    setForm(f);
    setFieldErrors(new Set());
    setOpen(true);
  }

  async function save() {
    if (!shop || saving) return;
    const missing = missingRequiredFields(fields, form);
    if (missing.length > 0) {
      setFieldErrors(new Set(missing));
      toast.error("Preencha os campos obrigatórios.");
      return;
    }

    setFieldErrors(new Set());
    setSaving(true);
    const payload: Record<string, unknown> = { shop_id: shop.id, ...(defaults ?? {}) };
    for (const fd of fields) {
      let v = form[fd.name];
      if (v === "" && !fd.required) {
        // Em criação, preserve defaults/constraints definidos pelo banco. Em
        // edição, vazio significa limpar um campo realmente opcional.
        if (editing) payload[fd.name] = null;
        continue;
      }
      if (fd.type === "number" || fd.type === "money_cents") v = Number(v);
      if (fd.type === "datetime") v = v ? new Date(v as string).toISOString() : null;
      if ((fd.type === "text" || fd.type === "textarea" || fd.type === "url") && v === "") v = null;
      payload[fd.name] = v;
    }
    try {
      let error;
      if (editing) {
        const res = await supabase
          .from(table as never)
          .update(payload as never)
          .eq("id", editing.id)
          .eq("shop_id", shop.id);
        error = res.error;
      } else {
        const res = await supabase.from(table as never).insert(payload as never);
        error = res.error;
      }
      if (error) {
        toast.error("Não foi possível salvar o registro.");
        return;
      }
      toast.success(editing ? "Atualizado" : "Criado");
      setOpen(false);
      await load();
    } catch {
      toast.error("Não foi possível salvar o registro.");
    } finally {
      setSaving(false);
    }
  }

  async function remove(id: string) {
    if (!shop || deleting) return;
    setDeleting(true);
    try {
      const { error } = await supabase
        .from(table as never)
        .delete()
        .eq("id", id)
        .eq("shop_id", shop.id);
      if (error) toast.error("Não foi possível excluir o registro.");
      else {
        toast.success("Excluído");
        await load();
      }
    } catch {
      toast.error("Não foi possível excluir o registro.");
    } finally {
      setDeleting(false);
      setDeletingId(null);
    }
  }

  const pageCount = Math.max(1, Math.ceil(totalCount / pageSize));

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
                        value={String(form[fd.name] ?? "")}
                        onValueChange={(v) => {
                          setForm({ ...form, [fd.name]: v });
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
                          {fd.options.map((o) => (
                            <SelectItem key={o.value} value={o.value}>
                              {o.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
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
                                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted"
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
                      <Input
                        id={`simple-crud-${fd.name}`}
                        type="number"
                        step="0.01"
                        aria-invalid={fieldErrors.has(fd.name)}
                        value={form[fd.name] === "" ? "" : Number(form[fd.name] ?? 0) / 100}
                        onChange={(e) => {
                          setForm({
                            ...form,
                            [fd.name]: e.target.value
                              ? Math.round(Number(e.target.value) * 100)
                              : "",
                          });
                          setFieldErrors((current) => {
                            const next = new Set(current);
                            next.delete(fd.name);
                            return next;
                          });
                        }}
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
      ) : loading ? (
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
        <Card className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="sr-only">Listagem de registros de {title}</caption>
            <thead className="bg-muted/40 text-left">
              <tr>
                {columns.map((c) => (
                  <th key={c.key} scope="col" className="px-3 py-2 font-medium">
                    {c.label}
                  </th>
                ))}
                {!readOnly && (
                  <th scope="col" className="px-3 py-2 w-24">
                    <span className="sr-only">Ações</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-t border-border hover:bg-muted/20">
                  {columns.map((c) => (
                    <td key={c.key} className="px-3 py-2">
                      {c.render ? c.render(row[c.key], row) : renderDefault(row[c.key])}
                    </td>
                  ))}
                  {!readOnly && (
                    <td className="px-3 py-2">
                      <div className="flex gap-1 justify-end">
                        <Button
                          size="icon"
                          variant="ghost"
                          onClick={() => openEdit(row)}
                          aria-label="Editar registro"
                        >
                          <Pencil className="h-4 w-4" aria-hidden="true" />
                        </Button>
                        {allowDelete && (
                          <Button
                            size="icon"
                            variant="ghost"
                            onClick={() => setDeletingId(row.id)}
                            aria-label="Excluir registro"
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
        <AlertDialog open={!!deletingId} onOpenChange={(o) => !o && setDeletingId(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Excluir item?</AlertDialogTitle>
              <AlertDialogDescription>
                Esta ação não pode ser desfeita. O registro será removido permanentemente.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancelar</AlertDialogCancel>
              <AlertDialogAction
                onClick={() => deletingId && remove(deletingId)}
                disabled={deleting}
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              >
                {deleting && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
                Excluir
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

function renderDefault(v: unknown): React.ReactNode {
  if (v === null || v === undefined || v === "")
    return <span className="text-muted-foreground">Não informado</span>;
  if (typeof v === "boolean")
    return <Badge variant={v ? "default" : "outline"}>{v ? "Sim" : "Não"}</Badge>;
  if (typeof v === "object") return <span className="text-xs">{JSON.stringify(v)}</span>;
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return new Date(s).toLocaleString("pt-BR");
  return s;
}
