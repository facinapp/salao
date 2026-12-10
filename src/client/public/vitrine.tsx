/** Página pública de um salão: /p/<slug>. */
import { Ficha } from "./ficha";

function slugFromPath(): string {
  const parts = window.location.pathname.split("/").filter(Boolean);
  return parts[0] === "p" ? (parts[1] ?? "") : "";
}

export function Vitrine() {
  return <Ficha tenant={slugFromPath()} />;
}
