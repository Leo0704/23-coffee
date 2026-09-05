import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

interface Props {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  extra?: ReactNode;
  width?: number | string;
  height?: string;
  bodyClass?: string;
}

export default function Modal({
  open,
  title,
  onClose,
  children,
  footer,
  extra,
  width = 480,
  height,
  bodyClass,
}: Props) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const downOnMask = useRef(false);

  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onCloseRef.current(); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prev;
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!open) return null;

  return createPortal(
    <div
      className="picker-mask"
      onMouseDown={(e) => { downOnMask.current = e.target === e.currentTarget; }}
      onClick={(e) => {
        if (downOnMask.current && e.target === e.currentTarget) onClose();
        downOnMask.current = false;
      }}
    >
      <div
        className="picker-card"
        style={{ width, height, display: height ? 'flex' : undefined, flexDirection: height ? 'column' : undefined }}
        onMouseDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="picker-head">
          <span className="picker-title">{title}</span>
          {extra}
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>关闭</button>
        </div>
        <div className={'picker-body' + (bodyClass ? ` ${bodyClass}` : '')}>{children}</div>
        {footer && <div className="picker-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}
