import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { AppRoleStr } from "@/lib/plataforma/rbac.functions";

/**
 * Rotas do admin derivadas dos ARQUIVOS de rota (roteamento por arquivo do TanStack):
 * `financeiro.recebimentos.tsx` → `/admin/financeiro/recebimentos`, `index.tsx` → `/admin`,
 * parâmetro `$x` → um valor de exemplo. Rota nova entra sozinha na foto da matriz.
 */
export function rotasDoAdmin(raiz = "src/routes/_authenticated/admin"): string[] {
  const arquivos: string[] = [];
  const andar = (dir: string) => {
    for (const nome of readdirSync(dir)) {
      const p = join(dir, nome);
      // convenções do TanStack que NÃO são rota: pastas/arquivos com "-" ou "_" na frente
      // (ignorados/layout sem caminho), ".lazy" (metade da mesma rota) e testes co-localizados
      if (nome.startsWith("-") || nome.startsWith("_")) continue;
      if (statSync(p).isDirectory()) andar(p);
      else if (nome.endsWith(".tsx") && !/\.(lazy|test|spec)\.tsx$/.test(nome))
        arquivos.push(relative(raiz, p).replace(/\\/g, "/"));
    }
  };
  andar(raiz);
  const rotas = new Set<string>();
  for (const a of arquivos) {
    if (a === "route.tsx") continue;
    const semExt = a.replace(/\.tsx$/, "");
    const partes = semExt
      .split("/")
      .flatMap((s) => s.split("."))
      .filter((s) => s !== "index" && s !== "route")
      .map((s) => (s.startsWith("$") ? `exemplo-${s.slice(1)}` : s));
    rotas.add(partes.length ? `/admin/${partes.join("/")}` : "/admin");
  }
  return [...rotas].sort();
}

/**
 * Rotas do admin segundo a árvore GERADA pelo TanStack (`src/routeTree.gen.ts`,
 * `FileRoutesByFullPath`): a fonte que o roteador usa de fato. `/admin/` (índice) vira
 * `/admin`; parâmetro `$x` vira o mesmo valor de exemplo da derivação por arquivos.
 */
export function rotasDaArvoreGerada(arquivo = "src/routeTree.gen.ts"): string[] {
  const t = readFileSync(arquivo, "utf8");
  const inicio = t.indexOf("export interface FileRoutesByFullPath");
  const fim = t.indexOf("}", inicio);
  if (inicio < 0 || fim < 0) throw new Error("FileRoutesByFullPath não encontrado");
  const rotas = new Set<string>();
  for (const m of t.slice(inicio, fim).matchAll(/'(\/admin[^']*)'/g)) {
    const r = m[1].replace(/\/$/, "").replace(/\$([A-Za-z0-9_]+)/g, "exemplo-$1");
    rotas.add(r || "/admin");
  }
  return [...rotas].sort();
}

/**
 * Conjuntos de papéis de contexto que a trava avalia. `professional` e `client` não são
 * papéis de admin: entram como FRONTEIRA (a trava os manda para /app), daí a coerção.
 */
export const PAPEIS_DA_FOTO: Record<string, AppRoleStr[]> = {
  sem_papel: [],
  owner: ["owner"],
  admin: ["admin"],
  manager: ["manager"],
  reception: ["reception"],
  super_admin: ["super_admin"],
  // getContextualAdminRoles devolve no máximo super_admin + o papel do contexto ativo:
  // estas são todas as combinações que ela produz
  super_admin_e_owner: ["super_admin", "owner"],
  super_admin_e_admin: ["super_admin", "admin"],
  super_admin_e_manager: ["super_admin", "manager"],
  super_admin_e_reception: ["super_admin", "reception"],
  professional: ["professional" as AppRoleStr],
  client: ["client" as AppRoleStr],
};
