import { createFileRoute, Outlet } from "@tanstack/react-router";

/**
 * Layout da área de busca (`/buscar`, `/buscar/:uf/:cidade`).
 *
 * Importante: esta rota NÃO renderiza conteúdo próprio — ela apenas expõe o
 * <Outlet />. Antes ela renderizava uma tela de "em construção", que
 * sobrescrevia a busca real implementada em `buscar.index.tsx`.
 * A validação de search params fica em cada rota filha.
 */
export const Route = createFileRoute("/buscar")({
  component: () => <Outlet />,
});
