import React from 'react';

export function PlayingEqualizer({ placement }: { placement: 'sidebar' | 'overlay' }) {
  const sidebar = placement === 'sidebar';
  return (
    <span
      className="crossfadio-equalizer"
      aria-hidden="true"
      data-placement={placement}
    >
      <style>{equalizerStyles}</style>
      <span />
      <span />
      <span />
      {!sidebar && <><span /><span /></>}
    </span>
  );
}

const equalizerStyles = `
  .crossfadio-equalizer {
    position: absolute;
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 20px;
    pointer-events: none;
  }

  .crossfadio-equalizer[data-placement="sidebar"] {
    top: -2px;
    right: -2px;
    height: 7px;
    gap: 1px;
    color: #22c55e;
  }

  .crossfadio-equalizer[data-placement="sidebar"] > span {
    transform-origin: bottom;
  }

  .crossfadio-equalizer > span {
    width: 2px;
    height: 100%;
    border-radius: 1px;
    background: currentColor;
    transform: scaleY(.6);
  }

  .crossfadio-equalizer > span:nth-of-type(2) { transform: scaleY(1); }
  .crossfadio-equalizer > span:nth-of-type(3) { transform: scaleY(.8); }
  .crossfadio-equalizer > span:last-child { transform: scaleY(.4); }

  @media (prefers-reduced-motion: no-preference) {
    .crossfadio-equalizer > span {
      animation: crossfadio-level 840ms ease-in-out infinite;
    }
    .crossfadio-equalizer > span:nth-of-type(2) { animation-delay: -210ms; }
    .crossfadio-equalizer > span:nth-of-type(3) { animation-delay: -510ms; }
    .crossfadio-equalizer > span:nth-of-type(4) { animation-delay: -110ms; }
    .crossfadio-equalizer > span:nth-of-type(5) { animation-delay: -380ms; }
  }

  @keyframes crossfadio-level {
    0%, 100% { transform: scaleY(.35); }
    25% { transform: scaleY(1); }
    55% { transform: scaleY(.5); }
    75% { transform: scaleY(.8); }
  }
`;
