import { useEffect, useRef, useState } from 'react';

/**
 * 金额输入框（值在外存「分」，框里显示「元」）。
 *
 * 为什么不能直接 value={分/100} + onChange 转回分：逐字输 3.5 时，中间态 "3."
 * 会被受控值重置成 "3"，再敲 5 就变成 35 元（10 倍）。这里在聚焦期间保留原始文本，
 * 只在失焦或外部值整体变更（重新加载/保存回填）时才按「分」回填文本；转分仍由父组件 onChange 完成。
 */
const toText = (cents: any): string => {
  if (cents == null || cents === '' || Number.isNaN(Number(cents))) return '';
  return String(Number(cents) / 100);
};

export default function MoneyInput({
  cents,
  onChange,
  placeholder,
  className,
}: {
  cents: any;
  onChange: (text: string) => void;
  placeholder?: string;
  className?: string;
}) {
  const [text, setText] = useState(() => toText(cents));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(toText(cents));
  }, [cents]);
  return (
    <input
      type="number"
      step="0.01"
      min="0"
      className={className}
      placeholder={placeholder}
      value={text}
      onFocus={() => { focused.current = true; }}
      onBlur={() => { focused.current = false; setText(toText(cents)); }}
      onChange={(e) => { focused.current = true; setText(e.target.value); onChange(e.target.value); }}
    />
  );
}
