import type { ComponentChildren } from "preact";

export function Screen(props: { titulo: string; subtitulo?: string; children: ComponentChildren }) {
  return (
    <section>
      <h1 class="titulo">{props.titulo}</h1>
      {props.subtitulo && <p class="subtitulo">{props.subtitulo}</p>}
      {props.children}
    </section>
  );
}

export function Skeleton(props: { linhas?: number }) {
  const n = props.linhas ?? 3;
  return (
    <div class="pilha" aria-busy="true" aria-label="Carregando">
      {Array.from({ length: n }, (_, i) => <div key={i} class="skeleton" />)}
    </div>
  );
}

export function EmptyState(props: { titulo: string; texto: string; acao?: string; onAcao?: () => void }) {
  return (
    <div class="empty">
      <p class="empty-titulo">{props.titulo}</p>
      <p class="empty-texto">{props.texto}</p>
      {props.acao && props.onAcao && (
        <button type="button" class="btn-primary" style={{ marginTop: 16 }} onClick={props.onAcao}>
          {props.acao}
        </button>
      )}
    </div>
  );
}

export function ErrorState(props: { texto: string; onRetry: () => void }) {
  return (
    <div class="error-box" role="alert">
      <p style={{ margin: 0 }}>{props.texto}</p>
      <button type="button" class="btn-secondary" style={{ marginTop: 12 }} onClick={props.onRetry}>
        Tentar de novo
      </button>
    </div>
  );
}

export function Campo(props: { id: string; rotulo: string; children: ComponentChildren }) {
  return (
    <div class="campo">
      <label class="label" htmlFor={props.id}>{props.rotulo}</label>
      {props.children}
    </div>
  );
}

export function Aviso(props: { texto: string; tom?: "erro" | "ok" }) {
  const ok = props.tom === "ok";
  return (
    <p
      role={ok ? "status" : "alert"}
      style={{
        margin: "12px 0 0",
        color: ok ? "#0D4F2F" : "#8B1D1D",
        background: ok ? "#E3F1EA" : "#FBE6E4",
        border: ok ? "none" : "1px solid #C8524B",
        borderRadius: 12,
        padding: 12,
      }}
    >
      {props.texto}
    </p>
  );
}
