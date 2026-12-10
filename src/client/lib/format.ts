export function formatBRL(value: number): string {
  return (value ?? 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function hojeISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function statusPill(status: string): { bg: string; color: string; label: string } {
  switch (status) {
    case "agendado": return { bg: "#FBF0D9", color: "#78440A", label: "Agendado" };
    case "confirmado": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Confirmado" };
    case "concluido": return { bg: "#E3F1EA", color: "#0D4F2F", label: "Concluído" };
    case "cancelado": return { bg: "#FBE6E4", color: "#8B1D1D", label: "Cancelado" };
    case "lista_espera": return { bg: "#E7E2D7", color: "#4A4640", label: "Lista de espera" };
    default: return { bg: "#E7E2D7", color: "#4A4640", label: "Em aberto" };
  }
}

const DIAS = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

export function horariosAbertos(horarios: Record<string, { aberto?: boolean; inicio?: string; fim?: string }> | undefined): Array<{ dia: string; texto: string }> {
  if (!horarios) return [];
  const linhas: Array<{ dia: string; texto: string }> = [];
  DIAS.forEach((dia, i) => {
    const h = horarios[String(i)];
    if (!h?.aberto || !h.inicio || !h.fim) return;
    linhas.push({ dia, texto: `${h.inicio} às ${h.fim}` });
  });
  return linhas;
}
