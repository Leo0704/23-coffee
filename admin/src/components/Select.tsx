import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export type SelectOption = { value: string; label: string; disabled?: boolean };
export type SelectGroup = { label: string; options: SelectOption[] };

interface Props {
  value: string | number;
  onChange: (value: string) => void;
  options?: SelectOption[];
  groups?: SelectGroup[];
  placeholder?: string;
  className?: string;
  size?: 'md' | 'sm';
  disabled?: boolean;
  'aria-label'?: string;
}

type MenuPos = { left: number; width: number; top?: number; bottom?: number; maxHeight: number };

export default function Select({
  value,
  onChange,
  options,
  groups,
  placeholder = '请选择',
  className = '',
  size = 'md',
  disabled,
  'aria-label': ariaLabel,
}: Props) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [pos, setPos] = useState<MenuPos | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const strValue = value == null ? '' : String(value);

  const flat = useMemo(() => {
    if (groups?.length) return groups.flatMap((g) => g.options);
    return options || [];
  }, [groups, options]);

  const selected = flat.find((o) => o.value === strValue);
  const label = selected?.label;

  const place = () => {
    const el = triggerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const maxH = 280;
    const gap = 6;
    const spaceBelow = window.innerHeight - r.bottom - 8;
    const spaceAbove = r.top - 8;
    const openUp = spaceBelow < Math.min(maxH, 160) && spaceAbove > spaceBelow;
    const maxHeight = Math.max(120, Math.min(maxH, openUp ? spaceAbove : spaceBelow));
    setPos({
      left: Math.min(r.left, window.innerWidth - Math.max(r.width, 160) - 8),
      width: Math.max(r.width, size === 'sm' ? 140 : 160),
      maxHeight,
      ...(openUp
        ? { bottom: window.innerHeight - r.top + gap }
        : { top: r.bottom + gap }),
    });
  };

  useLayoutEffect(() => {
    if (!open) return;
    place();
    const idx = Math.max(0, flat.findIndex((o) => o.value === strValue && !o.disabled));
    setActive(idx);
  }, [open, strValue, flat, size]);

  useEffect(() => {
    if (!open) return;
    const onWin = () => place();
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (triggerRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActive((i) => {
          let n = i;
          for (let k = 0; k < flat.length; k++) {
            n = (n + 1) % flat.length;
            if (!flat[n]?.disabled) return n;
          }
          return i;
        });
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActive((i) => {
          let n = i < 0 ? 0 : i;
          for (let k = 0; k < flat.length; k++) {
            n = (n - 1 + flat.length) % flat.length;
            if (!flat[n]?.disabled) return n;
          }
          return i;
        });
      }
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        const opt = flat[active];
        if (opt && !opt.disabled) {
          onChange(opt.value);
          setOpen(false);
          triggerRef.current?.focus();
        }
      }
    };
    window.addEventListener('resize', onWin);
    window.addEventListener('scroll', onWin, true);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('resize', onWin);
      window.removeEventListener('scroll', onWin, true);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, active, flat, onChange]);

  useEffect(() => {
    if (!open) return;
    const el = menuRef.current?.querySelector('[data-active="1"]') as HTMLElement | null;
    el?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const pick = (opt: SelectOption) => {
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const renderOpt = (opt: SelectOption, i: number) => {
    const selectedNow = opt.value === strValue;
    const isActive = i === active;
    return (
      <button
        key={opt.value || `empty-${i}`}
        type="button"
        role="option"
        aria-selected={selectedNow}
        data-active={isActive ? '1' : '0'}
        disabled={opt.disabled}
        className={
          'select-option' +
          (size === 'sm' ? ' is-sm' : '') +
          (selectedNow ? ' is-selected' : '') +
          (isActive ? ' is-active' : '')
        }
        onMouseEnter={() => setActive(i)}
        onClick={() => pick(opt)}
      >
        <span>{opt.label}</span>
        {selectedNow && <Check size={size === 'sm' ? 12 : 14} />}
      </button>
    );
  };

  let optIndex = -1;
  const nextIndex = () => { optIndex += 1; return optIndex; };

  return (
    <div className={`select-root ${className}`.trim()}>
      <button
        ref={triggerRef}
        type="button"
        className={`select-trigger select-trigger-${size}` + (open ? ' is-open' : '')}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => { if (!disabled) setOpen((v) => !v); }}
      >
        <span className={label ? 'select-value' : 'select-placeholder'}>{label || placeholder}</span>
        <ChevronDown size={size === 'sm' ? 12 : 15} className="select-caret" />
      </button>
      {open && pos && createPortal(
        <div
          ref={menuRef}
          role="listbox"
          className="select-menu"
          style={{
            left: pos.left,
            width: pos.width,
            top: pos.top,
            bottom: pos.bottom,
            maxHeight: pos.maxHeight,
          }}
        >
          {groups?.length ? groups.map((g) => (
            <div key={g.label}>
              <div className="select-group">{g.label}</div>
              {g.options.map((opt) => renderOpt(opt, nextIndex()))}
            </div>
          )) : (options || []).map((opt) => renderOpt(opt, nextIndex()))}
          {flat.length === 0 && <div className="select-empty">没有可选项</div>}
        </div>,
        document.body,
      )}
    </div>
  );
}
