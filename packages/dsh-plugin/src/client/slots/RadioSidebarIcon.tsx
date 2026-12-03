import React from 'react';
import { Radio } from 'lucide-react';
import type { SidebarPanelIconOwnerProps } from '@deepseek-ai/dsh-client-ui-sidebar/client';
import { useCrossfadioRadioStore } from '../store/radio-store';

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
      <Radio size={Math.max(14, size - 2)} strokeWidth={1.9} />
      {isPlaying && (
        <span
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 0,
            right: 0,
            width: 6,
            height: 6,
            borderRadius: '9999px',
            backgroundColor: '#22c55e',
            boxShadow: '0 0 0 2px var(--dsw-alias-bg-sidebar, #16181d)'
          }}
        />
      )}
    </span>
  );
}
