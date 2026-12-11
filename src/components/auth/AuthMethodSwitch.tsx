import React, { useCallback, useEffect, useRef } from 'react';
import { Phone, Envelope } from '@phosphor-icons/react';

import { type AuthMethod, storeAuthMethod } from '../../utils/authMethod';

interface AuthMethodSwitchProps {
  value: AuthMethod;
  onChange: (method: AuthMethod) => void;
  /** Used to build the ids of the tabs and of the panel they control. */
  idPrefix: string;
  /** Accessible name of the group, e.g. « Méthode de connexion ». */
  label: string;
  disabled?: boolean;
  className?: string;
}

const OPTIONS: { id: AuthMethod; label: string; Icon: typeof Phone }[] = [
  { id: 'phone', label: 'Téléphone', Icon: Phone },
  { id: 'email', label: 'E-mail', Icon: Envelope },
];

/** Two-option « Téléphone | E-mail » switch shared by the auth pages. */
export default function AuthMethodSwitch({
  value,
  onChange,
  idPrefix,
  label,
  disabled,
  className = '',
}: AuthMethodSwitchProps) {
  const refs = useRef<Record<AuthMethod, HTMLButtonElement | null>>({ phone: null, email: null });
  const focusAfterChange = useRef<AuthMethod | null>(null);

  const select = useCallback(
    (method: AuthMethod, moveFocus = false) => {
      if (disabled) return;
      if (moveFocus) focusAfterChange.current = method;
      if (method !== value) {
        storeAuthMethod(method);
        onChange(method);
      } else if (moveFocus) {
        refs.current[method]?.focus();
      }
    },
    [disabled, onChange, value]
  );

  useEffect(() => {
    if (focusAfterChange.current) {
      refs.current[focusAfterChange.current]?.focus();
      focusAfterChange.current = null;
    }
  }, [value]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const order: AuthMethod[] = ['phone', 'email'];
    const i = order.indexOf(value);
    let next: AuthMethod | null = null;
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = order[(i + 1) % order.length];
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = order[(i - 1 + order.length) % order.length];
    else if (e.key === 'Home') next = 'phone';
    else if (e.key === 'End') next = 'email';
    if (next) {
      e.preventDefault();
      select(next, true);
    }
  };

  return (
    <div
      role="tablist"
      aria-label={label}
      onKeyDown={onKeyDown}
      className={`grid grid-cols-2 gap-1 rounded-xl2 border border-line bg-cream p-1 ${className}`}
    >
      {OPTIONS.map(({ id, label: text, Icon }) => {
        const active = value === id;
        return (
          <button
            key={id}
            ref={(el) => {
              refs.current[id] = el;
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${id}`}
            aria-selected={active}
            aria-controls={`${idPrefix}-panel`}
            tabIndex={active ? 0 : -1}
            disabled={disabled}
            onClick={() => select(id)}
            className={`flex h-11 items-center justify-center gap-2 rounded-[10px] text-[14px] font-semibold transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:opacity-60 ${
              active ? 'bg-brand text-white' : 'text-ink-2 hover:text-ink'
            }`}
          >
            <Icon size={18} weight={active ? 'fill' : 'regular'} aria-hidden="true" />
            {text}
          </button>
        );
      })}
    </div>
  );
}
