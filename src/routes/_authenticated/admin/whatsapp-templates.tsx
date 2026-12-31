import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Plus, Trash2, MessageSquare, Zap, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useActiveShop } from "@/hooks/use-active-shop";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";

export const Route = createFileRoute("/_authenticated/admin/whatsapp-templates")({
  head: () => ({ meta: [{ title: "Modelos do WhatsApp — Brizu" }] }),
  component: WhatsAppTemplatesPage,
});

type Template = {
  id: string;
  name: string;
  category: string;
  body: string;
  variables: string[];
  active: boolean;
};
type AutoReply = {
  id: string;
  name: string;
  trigger_keywords: string[];
  match_type: string;
  response_body: string;
  active: boolean;
  priority: number;
};

const TIPOS_DE_REGRA = {
  contains: "Contém",
  exact: "Exato",
  starts_with: "Começa com",
} as const;
const palavrasDaRegra = (texto: string) =>
  texto
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

function WhatsAppTemplatesPage() {
  const { shop } = useActiveShop({ kind: "admin" });
  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <MessageSquare className="h-5 w-5 text-primary" />
        <h1 className="text-2xl font-bold">Modelos e respostas automáticas</h1>
      </div>
      <Tabs defaultValue="templates">
        <TabsList>
          <TabsTrigger value="templates">Modelos</TabsTrigger>
          <TabsTrigger value="auto">Respostas automáticas</TabsTrigger>
        </TabsList>
        <TabsContent value="templates" className="mt-4">
          {shop?.id ? <TemplatesPanel key={shop.id} shopId={shop.id} /> : <Skeleton />}
        </TabsContent>
        <TabsContent value="auto" className="mt-4">
          {shop?.id ? <AutoRepliesPanel key={shop.id} shopId={shop.id} /> : <Skeleton />}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Skeleton() {
  return (
    <div className="flex justify-center p-8">
      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
    </div>
  );
}

function TemplatesPanel({ shopId }: { shopId: string }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["wa-templates", shopId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_templates")
        .select("id, name, category, body, variables, active")
        .eq("shop_id", shopId)
        .order("created_at", { ascending: false });
      if (error) throw error;
      return data as Template[];
    },
  });

  const [form, setForm] = useState({ name: "", category: "general", body: "" });

  const create = useMutation({
    mutationFn: async () => {
      const vars = Array.from(
        new Set(form.body.match(/\{\{(\w+)\}\}/g)?.map((s) => s.slice(2, -2)) ?? []),
      );
      const { error } = await supabase.from("whatsapp_templates").insert({
        shop_id: shopId,
        name: form.name.trim(),
        category: form.category,
        body: form.body.trim(),
        variables: vars,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Modelo criado");
      setForm({ name: "", category: "general", body: "" });
      qc.invalidateQueries({ queryKey: ["wa-templates", shopId] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const toggle = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { data, error } = await supabase
        .from("whatsapp_templates")
        .update({ active })
        .eq("id", id)
        .eq("shop_id", shopId)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("Modelo não encontrado neste estabelecimento");
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["wa-templates", shopId] }),
  });

  const del = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await supabase
        .from("whatsapp_templates")
        .delete()
        .eq("id", id)
        .eq("shop_id", shopId)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("Modelo não encontrado neste estabelecimento");
    },
    onSuccess: () => {
      toast.success("Removido");
      qc.invalidateQueries({ queryKey: ["wa-templates", shopId] });
    },
  });

  return (
    <div className="grid gap-4 md:grid-cols-[1fr_360px]">
      <div className="space-y-3">
        {q.isLoading && <Skeleton />}
        {(q.data ?? []).length === 0 && !q.isLoading && (
          <Card className="p-8 text-center text-sm text-muted-foreground">
            Nenhum modelo ainda. Crie um ao lado.
          </Card>
        )}
        {(q.data ?? []).map((t) => (
          <Card key={t.id} className="p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-semibold">{t.name}</span>
                  <span className="text-xs px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
                    {t.category}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground mt-1 whitespace-pre-wrap">{t.body}</p>
                {t.variables.length > 0 && (
                  <div className="text-xs text-muted-foreground mt-2">
                    Variáveis: {t.variables.map((v) => `{{${v}}}`).join(", ")}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Switch
                  checked={t.active}
                  onCheckedChange={(active) => toggle.mutate({ id: t.id, active })}
                />
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => del.mutate(t.id)}
                  aria-label={`Excluir modelo ${t.name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </Card>
        ))}
      </div>

      <Card className="p-4 h-fit space-y-3">
        <h3 className="font-semibold">Novo modelo</h3>
        <div className="space-y-2">
          <Label>Nome</Label>
          <Input
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            placeholder="Ex: confirmação de horário"
          />
        </div>
        <div className="space-y-2">
          <Label>Categoria</Label>
          <Select
            value={form.category}
            onValueChange={(v) => setForm((f) => ({ ...f, category: v }))}
          >
            <SelectTrigger aria-label="Categoria">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {["greeting", "confirmation", "reminder", "no_show", "marketing", "general"].map(
                (c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ),
              )}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label>Mensagem</Label>
          <Textarea
            rows={5}
            value={form.body}
            onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
            placeholder="Olá {{nome}}, seu horário é {{data}}"
          />
          <p className="text-xs text-muted-foreground">
            Use {`{{variavel}}`} para campos dinâmicos.
          </p>
        </div>
        <Button
          className="w-full"
          onClick={() => create.mutate()}
          disabled={!form.name.trim() || !form.body.trim() || create.isPending}
        >
          {create.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Plus className="h-4 w-4 mr-1" />
          )}
          Criar
        </Button>
      </Card>
    </div>
  );
}

function AutoRepliesPanel({ shopId }: { shopId: string }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ["wa-auto", shopId],
    queryFn: async () => {
      const { data, error } = await supabase
        .from("whatsapp_auto_replies")
        .select("id, name, trigger_keywords, match_type, response_body, active, priority")
        .eq("shop_id", shopId)
        .order("priority", { ascending: false });
      if (error) throw error;
      return data as AutoReply[];
    },
  });

  const [form, setForm] = useState({
    name: "",
    keywords: "",
    match_type: "contains",
    response_body: "",
    priority: 0,
  });

  const create = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.from("whatsapp_auto_replies").insert({
        shop_id: shopId,
        name: form.name.trim(),
        trigger_keywords: palavrasDaRegra(form.keywords),
        match_type: form.match_type,
        response_body: form.response_body.trim(),
        priority: form.priority,
      });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Regra criada");
      setForm({ name: "", keywords: "", match_type: "contains", response_body: "", priority: 0 });
      qc.invalidateQueries({ queryKey: ["wa-auto", shopId] });
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const toggle = useMutation({
    mutationFn: async ({ id, active }: { id: string; active: boolean }) => {
      const { data, error } = await supabase
        .from("whatsapp_auto_replies")
        .update({ active })
        .eq("id", id)
        .eq("shop_id", shopId)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("Regra não encontrada neste estabelecimento");
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["wa-auto", shopId] }),
  });

  const del = useMutation({
    mutationFn: async (id: string) => {
      const { data, error } = await supabase
        .from("whatsapp_auto_replies")
        .delete()
        .eq("id", id)
        .eq("shop_id", shopId)
        .select("id")
        .maybeSingle();
      if (error) throw error;
      if (!data) throw new Error("Regra não encontrada neste estabelecimento");
    },
    onSuccess: () => {
      toast.success("Removido");
      qc.invalidateQueries({ queryKey: ["wa-auto", shopId] });
    },
  });

  return (
    <div className="grid gap-4 md:grid-cols-[1fr_360px]">
      <div className="space-y-3">
        {q.isLoading && <Skeleton />}
        {(q.data ?? []).length === 0 && !q.isLoading && (
          <Card className="p-8 text-center text-sm text-muted-foreground">
            Nenhuma regra ainda.
          </Card>
        )}
        {(q.data ?? []).map((r) => (
          <Card key={r.id} className="p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <Zap className="h-4 w-4 text-primary" />
                  <span className="font-semibold">{r.name}</span>
                  <span className="text-xs px-1.5 py-0.5 rounded bg-muted">
                    {TIPOS_DE_REGRA[r.match_type as keyof typeof TIPOS_DE_REGRA]}
                  </span>
                  <span className="text-xs text-muted-foreground">Prioridade {r.priority}</span>
                </div>
                <div className="text-xs text-muted-foreground mt-1">
                  Palavras: {r.trigger_keywords.join(", ") || "—"}
                </div>
                <p className="text-sm mt-2 whitespace-pre-wrap">{r.response_body}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <Switch
                  checked={r.active}
                  onCheckedChange={(active) => toggle.mutate({ id: r.id, active })}
                />
                <Button
                  size="icon"
                  variant="ghost"
                  onClick={() => del.mutate(r.id)}
                  aria-label={`Excluir regra ${r.name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </Card>
        ))}
      </div>

      <Card className="p-4 h-fit space-y-3">
        <h3 className="font-semibold">Nova regra</h3>
        <p className="text-xs text-muted-foreground">
          Quando a mensagem recebida tem a palavra, a resposta sai pelo WhatsApp em cerca de um
          minuto, no lugar da Sofia. A mesma regra responde uma vez por hora em cada conversa e fica
          em silêncio quando a equipe está atendendo. Não use para ofertas.
        </p>
        <div className="space-y-2">
          <Label>Nome</Label>
          <Input
            value={form.name}
            onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
          />
        </div>
        <div className="space-y-2">
          <Label>Palavras-chave (separadas por vírgula)</Label>
          <Input
            value={form.keywords}
            onChange={(e) => setForm((f) => ({ ...f, keywords: e.target.value }))}
            placeholder="oi, olá, agendar"
          />
        </div>
        <div className="space-y-2">
          <Label>Tipo de match</Label>
          <Select
            value={form.match_type}
            onValueChange={(v) => setForm((f) => ({ ...f, match_type: v }))}
          >
            <SelectTrigger aria-label="Tipo de correspondência">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(TIPOS_DE_REGRA).map(([valor, nome]) => (
                <SelectItem key={valor} value={valor}>
                  {nome}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <Label>Resposta</Label>
          <Textarea
            rows={4}
            maxLength={4000}
            value={form.response_body}
            onChange={(e) => setForm((f) => ({ ...f, response_body: e.target.value }))}
          />
        </div>
        <div className="space-y-2">
          <Label>Prioridade</Label>
          <Input
            type="number"
            value={form.priority}
            onChange={(e) => setForm((f) => ({ ...f, priority: Number(e.target.value) || 0 }))}
          />
        </div>
        <Button
          className="w-full"
          onClick={() => create.mutate()}
          disabled={
            !form.name.trim() ||
            !form.response_body.trim() ||
            palavrasDaRegra(form.keywords).length === 0 ||
            create.isPending
          }
        >
          {create.isPending ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Plus className="h-4 w-4 mr-1" />
          )}
          Criar regra
        </Button>
      </Card>
    </div>
  );
}
