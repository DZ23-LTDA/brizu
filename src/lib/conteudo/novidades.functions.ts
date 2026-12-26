import { createServerFn } from "@tanstack/react-start";

import type { Novidade } from "./novidades.server";

/** Manchetes de beleza e bem-estar para o mural público (pública, sem login). */
export const listarNovidades = createServerFn({ method: "GET" }).handler(
  async (): Promise<Novidade[]> => {
    const { buscarNovidades } = await import("./novidades.server");
    return buscarNovidades(6);
  },
);
