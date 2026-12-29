import React from 'react';
import { Radio } from 'lucide-react';
import type { SidebarPanelIconOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client';
import { useCrossfadioRadioStore } from '../store/radio-store';
import { PlayingEqualizer } from './PlayingEqualizer';

export function RadioSidebarIcon({ size, active }: SidebarPanelIconOwnerProps) {
  const isPlaying = useCrossfadioRadioStore((s) => s.isPlaying);

  return (
    <span
      style={{
        position: 'relative',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        color: active ? 'var(--dsw-alias-brand-primary, #4d6bfe)' : 'currentColor'
      }}
    >
      <Radio
        size={Math.max(14, size - 2)}
        strokeWidth={1.9}
        style={isPlaying ? { clipPath: 'polygon(0 0, 60% 0, 60% 40%, 100% 40%, 100% 100%, 0 100%)' } : undefined}
      />
      {isPlaying && <PlayingEqualizer placement="sidebar" />}
    </span>
  );
}
