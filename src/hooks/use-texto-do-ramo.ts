import { createContext, useContext } from "react";

import { textoDoRamo } from "@/lib/loja/ramos";

const Ramos = createContext<readonly unknown[] | null | undefined>(null);

/** Quem carrega o estabelecimento da tela põe aqui os ramos dele. */
export const RamosDaTelaProvider = Ramos.Provider;

/** Os ramos do estabelecimento desta tela; fora de um painel, nenhum. */
export const useRamosDaTela = () => useContext(Ramos);

/** A palavra do ramo do estabelecimento desta tela; fora de um painel, "cliente". */
export const useTextoDoRamo = () => textoDoRamo(useRamosDaTela());
