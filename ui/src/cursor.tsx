// Cursor shape from cult-ui's illustration-cursor (https://cult-ui.com, MIT, by Nolly Studio).
export function CursorSvg({ flip = false }: { flip?: boolean }) {
  return (
    <svg aria-hidden="true" fill="none" height="18" width="17" viewBox="0 0 17 18" style={flip ? { transform: "scaleX(-1)" } : undefined}>
      <path
        d="M15.5036 3.11002L12.5357 15.4055C12.2666 16.5204 10.7637 16.7146 10.22 15.7049L7.4763 10.6094L2.00376 8.65488C0.915938 8.26638 0.891983 6.73663 1.96711 6.31426L13.8314 1.65328C14.7729 1.28341 15.741 2.12672 15.5036 3.11002Z"
        fill="currentColor" stroke="white" strokeWidth="1.5"
      />
    </svg>
  )
}
