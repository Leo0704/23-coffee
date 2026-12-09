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

export const SELECT_MENU_MAX_H = 280;

/**
 * 下拉面板定位（纯函数，可单测）。
 *
 * 旧逻辑的坑：只有下方剩 <160px 才向上弹——下方剩 ~200px 时面板向下张开贴住屏幕底，
 * 末行被截半、看不见完整内容。改为：下方放不下期望高度（280）且上方更大就向上弹；
 * 面板高度绝不超出所选方向的可用空间（去掉旧 120px 下限，它会把面板顶出视口）；
 * 水平方向把面板夹回视口内，触发器靠右/部分出屏时面板整体仍可见。
 */
export function computeMenuPos(
  rect: { left: number; top: number; bottom: number; width: number },
  viewport: { width: number; height: number },
  size: 'md' | 'sm' = 'md',
): MenuPos {
  const gap = 6;
  const margin = 8;
  const spaceBelow = viewport.height - rect.bottom - gap - margin;
  const spaceAbove = rect.top - gap - margin;
  const openUp = spaceBelow < SELECT_MENU_MAX_H && spaceAbove > spaceBelow;
  const avail = openUp ? spaceAbove : spaceBelow;
  const maxHeight = Math.max(0, Math.min(SELECT_MENU_MAX_H, avail));
  const width = Math.min(
    Math.max(rect.width, size === 'sm' ? 140 : 160),
    Math.max(0, viewport.width - margin * 2),
  );
  const maxLeft = Math.max(margin, viewport.width - width - margin);
  const left = Math.min(Math.max(rect.left, margin), maxLeft);
  return {
    left,
    width,
    maxHeight,
    ...(openUp
      ? { bottom: viewport.height - rect.top + gap }
      : { top: rect.bottom + gap }),
  };
}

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
    setPos(computeMenuPos(r, { width: window.innerWidth, height: window.innerHeight }, size));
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
