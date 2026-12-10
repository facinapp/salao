import { useEffect, useState } from "preact/hooks";
import { mensagemDeErro } from "../api";

export function useAsync<T>(loader: () => Promise<T>, deps: readonly unknown[]) {
  const [data, setData] = useState<T | null>(null);
  const [erro, setErro] = useState("");
  const [carregando, setCarregando] = useState(true);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let vivo = true;
    setCarregando(true);
    setErro("");
    loader()
      .then((value) => {
        if (!vivo) return;
        setData(value);
        setCarregando(false);
      })
      .catch((e: unknown) => {
        if (!vivo) return;
        setErro(mensagemDeErro(e));
        setCarregando(false);
      });
    return () => {
      vivo = false;
    };
  }, [tick, ...deps]);

  return {
    data,
    setData,
    erro,
    carregando,
    recarregar: () => setTick((n) => n + 1),
  };
}
