import { createFileRoute } from "@tanstack/react-router";
import { getCustomerAvatar, handleCustomerAvatarError } from "@/lib/conteudo/default-images";
import { useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { toast } from "sonner";
import {
  Search,
  RefreshCw,
  KeyRound,
  Ban,
  Check,
  Shield,
  UserCog,
  Eye,
  LogIn,
  Copy,
  Loader2,
} from "lucide-react";

import {
  platformListUsers,
  platformResetPassword,
  platformBanUser,
  platformUnbanUser,
  platformSetUserRole,
  platformImpersonate,
  platformListAudit,
  type PlatformUserRow,
} from "@/lib/plataforma/platform-users.functions";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ScrollArea } from "@/components/ui/scroll-area";
import { rotulo, PLANO, SITUACAO_DO_PLANO } from "@/lib/comum/rotulos";
import { mensagemDeErroParaTela } from "@/lib/comum/mensagem-de-erro";
import { ROLE_LABEL } from "@/hooks/use-contexts";
import { AvisoDeErro } from "@/components/aviso-de-erro";
import { avisarFeito } from "@/lib/plataforma/avisar-feito";
import { rotuloDaAcao } from "@/lib/plataforma/acoes-da-auditoria";
import { PAPEIS, type Papel } from "@/lib/plataforma/papeis";

export const Route = createFileRoute("/_authenticated/platform/users")({
  component: PlatformUsersPage,
});

function PlatformUsersPage() {
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<string>("all");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<PlatformUserRow | null>(null);
  const [tab, setTab] = useState<"list" | "audit">("list");

  const listFn = useServerFn(platformListUsers);
  const auditFn = useServerFn(platformListAudit);

  const usersQuery = useQuery({
    queryKey: ["platform-users", { search, role, page }],
    queryFn: () =>
      listFn({ data: { search, role: role === "all" ? undefined : role, page, pageSize: 100 } }),
  });

  const auditQuery = useQuery({
    queryKey: ["platform-audit-global"],
    queryFn: () => auditFn({ data: { limit: 200 } }),
    enabled: tab === "audit",
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <UserCog className="h-6 w-6" /> User Management Center
          </h1>
          <p className="text-sm text-muted-foreground">Gestão global de usuários da plataforma</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => usersQuery.refetch()}>
          <RefreshCw className="h-4 w-4 mr-2" /> Atualizar
        </Button>
      </div>

      <Tabs value={tab} onValueChange={(v) => setTab(v as "list" | "audit")}>
        <TabsList>
          <TabsTrigger value="list">Usuários</TabsTrigger>
          <TabsTrigger value="audit">Auditoria</TabsTrigger>
        </TabsList>

        <TabsContent value="list" className="space-y-3">
          <Card>
            <CardContent className="pt-6 flex flex-wrap gap-3">
              <div className="relative flex-1 min-w-[200px]">
                <Search
                  className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground"
                  aria-hidden="true"
                />
                <Input
                  aria-label="Buscar usuários"
                  placeholder="Buscar por nome, email, telefone..."
                  className="pl-9"
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                />
              </div>
              <Select
                value={role}
                onValueChange={(v) => {
                  setRole(v);
                  setPage(1);
                }}
              >
                <SelectTrigger className="w-[180px]" aria-label="Filtrar por função">
                  <SelectValue placeholder="Função" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">Todas as funções</SelectItem>
                  {PAPEIS.map((r) => (
                    <SelectItem key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">
                {usersQuery.isLoading
                  ? "Carregando..."
                  : usersQuery.data
                    ? `${usersQuery.data.users.length} usuário(s)`
                    : "Usuários"}
              </CardTitle>
            </CardHeader>
            <CardContent>
              {usersQuery.error && (
                <AvisoDeErro
                  mensagem={mensagemDeErroParaTela(usersQuery.error)}
                  onTentar={() => void usersQuery.refetch()}
                  tentando={usersQuery.isFetching}
                />
              )}
              <ScrollArea className="max-h-[600px]">
                <Table rotuloDaRolagem="Usuários">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Usuário</TableHead>
                      <TableHead>Funções</TableHead>
                      <TableHead>Empresas</TableHead>
                      <TableHead>Último acesso</TableHead>
                      <TableHead>Cadastro</TableHead>
                      <TableHead>Status</TableHead>
                      <TableHead className="text-right">Ações</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {usersQuery.data?.users.map((u) => {
                      const banned = u.banned_until && new Date(u.banned_until) > new Date();
                      return (
                        <TableRow key={u.id}>
                          <TableCell>
                            <div className="flex items-center gap-2">
                              <Avatar className="h-8 w-8">
                                <AvatarImage
                                  src={getCustomerAvatar(u.avatar_url)}
                                  onError={handleCustomerAvatarError}
                                />
                                <AvatarFallback>
                                  {(u.full_name ?? u.email ?? "?").slice(0, 2).toUpperCase()}
                                </AvatarFallback>
                              </Avatar>
                              <div>
                                <div className="font-medium text-sm">{u.full_name ?? "—"}</div>
                                <div className="text-xs text-muted-foreground">{u.email}</div>
                                {u.phone && (
                                  <div className="text-xs text-muted-foreground">{u.phone}</div>
                                )}
                              </div>
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="flex flex-wrap gap-1">
                              {u.roles.length === 0 && (
                                <span className="text-xs text-muted-foreground">Nenhum papel</span>
                              )}
                              {u.roles.map((r) => (
                                <Badge
                                  key={r}
                                  variant={r === "super_admin" ? "destructive" : "secondary"}
                                  className="text-xs"
                                >
                                  {ROLE_LABEL[r] ?? r}
                                </Badge>
                              ))}
                            </div>
                          </TableCell>
                          <TableCell>
                            <div className="text-xs space-y-0.5">
                              {u.shops.length === 0 && (
                                <span className="text-muted-foreground">—</span>
                              )}
                              {u.shops.slice(0, 2).map((s) => (
                                <div key={s.id} className="flex items-center gap-1">
                                  <span className="truncate max-w-[120px]">{s.name}</span>
                                  {s.plan && (
                                    <Badge variant="outline" className="text-xs">
                                      {rotulo(PLANO, s.plan)}
                                    </Badge>
                                  )}
                                </div>
                              ))}
                              {u.shops.length > 2 && (
                                <span className="text-muted-foreground">+{u.shops.length - 2}</span>
                              )}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {u.last_sign_in_at
                              ? new Date(u.last_sign_in_at).toLocaleString("pt-BR")
                              : "—"}
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">
                            {u.created_at
                              ? new Date(u.created_at).toLocaleDateString("pt-BR")
                              : "—"}
                          </TableCell>
                          <TableCell>
                            {banned ? (
                              <Badge variant="destructive">Bloqueado</Badge>
                            ) : (
                              <Badge
                                variant="outline"
                                className="text-status-sucesso-fg border-status-sucesso"
                              >
                                Ativo
                              </Badge>
                            )}
                          </TableCell>
                          <TableCell className="text-right">
                            <Button
                              size="sm"
                              variant="ghost"
                              className="any-pointer-coarse:min-w-11"
                              aria-label={`Ver detalhes de ${u.full_name?.trim() || u.email || "usuário"}`}
                              onClick={() => setSelected(u)}
                            >
                              <Eye className="h-4 w-4" aria-hidden="true" />
                            </Button>
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </ScrollArea>
            </CardContent>
          </Card>

          <div className="flex justify-center gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={page <= 1}
              onClick={() => setPage((p) => p - 1)}
            >
              Anterior
            </Button>
            <span className="text-sm self-center text-muted-foreground">Página {page}</span>
            <Button size="sm" variant="outline" onClick={() => setPage((p) => p + 1)}>
              Próxima
            </Button>
          </div>
        </TabsContent>

        <TabsContent value="audit">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Últimas 200 ações</CardTitle>
            </CardHeader>
            <CardContent>
              {auditQuery.error && (
                <AvisoDeErro
                  mensagem={mensagemDeErroParaTela(auditQuery.error)}
                  onTentar={() => void auditQuery.refetch()}
                  tentando={auditQuery.isFetching}
                />
              )}
              <ScrollArea className="max-h-[600px]">
                <Table rotuloDaRolagem="Últimas ações registradas">
                  <TableHeader>
                    <TableRow>
                      <TableHead>Quando</TableHead>
                      <TableHead>Ação</TableHead>
                      <TableHead>Ator</TableHead>
                      <TableHead>Alvo</TableHead>
                      <TableHead>Motivo</TableHead>
                      <TableHead>IP</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {auditQuery.data?.items.map((row) => (
                      <TableRow key={row.id}>
                        <TableCell className="text-xs text-muted-foreground">
                          {new Date(row.created_at).toLocaleString("pt-BR")}
                        </TableCell>
                        <TableCell>
                          <Badge variant="secondary" className="text-xs">
                            {rotuloDaAcao(row.action)}
                          </Badge>
                        </TableCell>
                        <TableCell className="text-xs">
                          {row.actor_email ?? row.actor_id ?? "—"}
                        </TableCell>
                        <TableCell className="text-xs font-mono">
                          {row.target_user_id?.slice(0, 8) ??
                            row.target_shop_id?.slice(0, 8) ??
                            "—"}
                        </TableCell>
                        <TableCell className="text-xs">{row.reason ?? "—"}</TableCell>
                        <TableCell className="text-xs text-muted-foreground">
                          {row.ip_address ?? "—"}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </ScrollArea>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* uma ficha por pessoa: link gerado, motivo e funções de uma nunca aparecem na outra */}
      <UserDetailDialog key={selected?.id} user={selected} onClose={() => setSelected(null)} />
    </div>
  );
}

/* ===================== USER DETAIL DIALOG ===================== */
function UserDetailDialog({
  user,
  onClose,
}: {
  user: PlatformUserRow | null;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const reset = useServerFn(platformResetPassword);
  const ban = useServerFn(platformBanUser);
  const unban = useServerFn(platformUnbanUser);
  const setRole = useServerFn(platformSetUserRole);
  const impersonate = useServerFn(platformImpersonate);

  const [reason, setReason] = useState("");
  const [actionLink, setActionLink] = useState<string | null>(null);

  const refresh = () => qc.invalidateQueries({ queryKey: ["platform-users"] });

  // a ficha aberta é um retrato da lista: depois de mudar, vale o que o servidor confirmou
  const [confirmados, setConfirmados] = useState<string[] | null>(null);
  const papeis = confirmados ?? user?.roles ?? [];
  const papelMut = useMutation({
    mutationFn: (p: { papel: Papel; conceder: boolean }) =>
      setRole({ data: { user_id: user!.id, role: p.papel, grant: p.conceder, reason } }),
    onSuccess: (r, p) => {
      setConfirmados(r.roles);
      toast.success(
        `Função ${ROLE_LABEL[p.papel]} ${p.conceder ? "concedida" : "retirada"} e registrada na auditoria`,
      );
      refresh();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const resetMut = useMutation({
    mutationFn: () => reset({ data: { user_id: user!.id, reason } }),
    onSuccess: (r) => {
      setActionLink(r.action_link);
      toast.success("Link de recuperação gerado");
      refresh();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const banMut = useMutation({
    mutationFn: () => ban({ data: { user_id: user!.id, reason } }),
    onSuccess: (r) => {
      avisarFeito("Usuário bloqueado", r.registrado);
      refresh();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const unbanMut = useMutation({
    mutationFn: () => unban({ data: { user_id: user!.id, reason } }),
    onSuccess: (r) => {
      avisarFeito("Usuário reativado", r.registrado);
      refresh();
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });
  const impMut = useMutation({
    mutationFn: () =>
      impersonate({ data: { user_id: user!.id, reason: reason || "Suporte ao cliente" } }),
    onSuccess: (r) => {
      setActionLink(r.action_link);
      toast.success("Link de impersonation gerado — abra em janela anônima");
    },
    onError: (e: Error) => toast.error(mensagemDeErroParaTela(e)),
  });

  const banned = useMemo(
    () => user?.banned_until && new Date(user.banned_until) > new Date(),
    [user],
  );

  if (!user) return null;

  return (
    <Dialog
      open={!!user}
      onOpenChange={(o) => {
        if (!o) {
          onClose();
        }
      }}
    >
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Avatar className="h-8 w-8">
              <AvatarImage
                src={getCustomerAvatar(user.avatar_url)}
                onError={handleCustomerAvatarError}
              />
              <AvatarFallback>
                {(user.full_name ?? user.email ?? "?").slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            {user.full_name ?? user.email}
          </DialogTitle>
          <DialogDescription>
            {user.email} · ID: <code className="text-xs">{user.id}</code>
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* Roles */}
          <div>
            <Label className="text-xs">Funções globais</Label>
            <div className="mt-2 flex flex-wrap gap-2">
              {PAPEIS.map((r) => {
                const has = papeis.includes(r);
                return (
                  <Button
                    key={r}
                    size="sm"
                    variant={has ? "default" : "outline"}
                    aria-pressed={has}
                    disabled={papelMut.isPending}
                    onClick={() => papelMut.mutate({ papel: r, conceder: !has })}
                  >
                    {has ? <Check className="h-3 w-3 mr-1" /> : <Shield className="h-3 w-3 mr-1" />}
                    {ROLE_LABEL[r]}
                  </Button>
                );
              })}
            </div>
          </div>

          {/* Shops */}
          <div>
            <Label className="text-xs">Empresas (owner)</Label>
            <div className="mt-2 space-y-1">
              {user.shops.length === 0 && (
                <p className="text-sm text-muted-foreground">Sem empresas.</p>
              )}
              {user.shops.map((s) => (
                <div
                  key={s.id}
                  className="flex items-center justify-between text-sm border rounded p-2"
                >
                  <span>{s.name}</span>
                  <div className="flex gap-1">
                    {s.plan && <Badge variant="outline">{rotulo(PLANO, s.plan)}</Badge>}
                    {s.plan_status && (
                      <Badge variant="secondary">{rotulo(SITUACAO_DO_PLANO, s.plan_status)}</Badge>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Reason */}
          <div>
            <Label htmlFor="reason" className="text-xs">
              Motivo (obrigatório para impersonation)
            </Label>
            <Textarea
              id="reason"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Descreva o motivo da ação..."
              rows={2}
            />
          </div>

          {/* Actions */}
          <div className="flex flex-wrap gap-2">
            <Button
              size="sm"
              variant="outline"
              onClick={() => resetMut.mutate()}
              disabled={resetMut.isPending}
            >
              {resetMut.isPending ? (
                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
              ) : (
                <KeyRound className="h-4 w-4 mr-1" />
              )}
              Resetar senha
            </Button>
            {banned ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => unbanMut.mutate()}
                disabled={unbanMut.isPending}
              >
                <Check className="h-4 w-4 mr-1" /> Reativar
              </Button>
            ) : (
              <Button
                size="sm"
                variant="destructive"
                onClick={() => banMut.mutate()}
                disabled={banMut.isPending}
              >
                <Ban className="h-4 w-4 mr-1" /> Bloquear
              </Button>
            )}
            <Button
              size="sm"
              variant="secondary"
              onClick={() => impMut.mutate()}
              disabled={impMut.isPending || reason.length < 3}
            >
              {impMut.isPending ? (
                <Loader2 className="h-4 w-4 mr-1 animate-spin" />
              ) : (
                <LogIn className="h-4 w-4 mr-1" />
              )}
              Impersonar
            </Button>
          </div>

          {/* Action link */}
          {actionLink && (
            <div className="p-3 bg-muted rounded text-xs space-y-2">
              <p className="font-medium">Link gerado (envie ou use em janela anônima):</p>
              <div className="flex items-center gap-2">
                <code className="flex-1 truncate">{actionLink}</code>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    navigator.clipboard.writeText(actionLink);
                    toast.success("Copiado");
                  }}
                  aria-label="Copiar o link gerado"
                >
                  <Copy className="h-3 w-3" />
                </Button>
              </div>
            </div>
          )}

          <UserAuditMini userId={user.id} />
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Fechar
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function UserAuditMini({ userId }: { userId: string }) {
  const auditFn = useServerFn(platformListAudit);
  const q = useQuery({
    queryKey: ["platform-audit", userId],
    queryFn: () => auditFn({ data: { target_user_id: userId, limit: 20 } }),
  });
  return (
    <div>
      <Label className="text-xs">Histórico (últimas 20 ações)</Label>
      <div
        tabIndex={0}
        role="region"
        aria-label="Histórico do usuário"
        className="mt-2 max-h-40 overflow-y-auto space-y-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
      >
        {q.error && (
          <AvisoDeErro
            mensagem={mensagemDeErroParaTela(q.error)}
            onTentar={() => void q.refetch()}
            tentando={q.isFetching}
          />
        )}
        {q.data?.items.length === 0 && (
          <p className="text-xs text-muted-foreground">Sem registros.</p>
        )}
        {q.data?.items.map((r) => (
          <div
            key={r.id}
            className="text-xs flex justify-between border-l-2 border-primary/40 pl-2"
          >
            <span>
              <Badge variant="secondary" className="text-xs mr-1">
                {rotuloDaAcao(r.action)}
              </Badge>
              {r.reason ?? ""}
            </span>
            <span className="text-muted-foreground">
              {new Date(r.created_at).toLocaleString("pt-BR")}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
