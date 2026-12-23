// Small comma/Enter tag field for a list of tool names, globs or file patterns.
import { useRef, useState } from 'react';
import { XIcon } from 'lucide-react';
import { useT } from '@/lib/i18n';

export function TagInput({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string[];
  onChange: (value: string[]) => void;
  placeholder?: string;
  label: string;
}) {
  const t = useT();
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);

  const add = (raw: string) => {
    const name = raw.trim();
    if (!name) return;
    if (!value.includes(name)) onChange([...value, name]);
    setText('');
  };

  return (
    // Clicking the shell focuses the input inside, which is keyboard accessible on its own.
    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      onClick={() => input.current?.focus()}
      className="flex min-h-9 w-full cursor-text flex-wrap items-center gap-1.5 rounded-md border border-input bg-transparent px-2 py-1.5 shadow-xs transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50 dark:bg-input/30"
    >
      {value.map((name) => (
        <span
          key={name}
          className="flex h-6 items-center gap-1 rounded-md border border-foreground/15 bg-secondary pr-1 pl-2 font-mono text-xs text-secondary-foreground shadow-xs"
        >
          {name}
          <button
            type="button"
            aria-label={t('tools.remove', { name })}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              onChange(value.filter((item) => item !== name));
            }}
            className="rounded-sm p-0.5 text-muted-foreground outline-none hover:bg-destructive/15 hover:text-destructive focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <XIcon className="size-3" />
          </button>
        </span>
      ))}
      <input
        ref={input}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onBlur={() => add(text)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ',') {
            event.preventDefault();
            add(text);
          } else if (event.key === 'Backspace' && !text && value.length > 0) {
            onChange(value.slice(0, -1));
          }
        }}
        placeholder={value.length > 0 ? undefined : placeholder}
        aria-label={label}
        spellCheck={false}
        className="min-w-24 flex-1 bg-transparent font-mono text-sm outline-none placeholder:font-sans placeholder:text-muted-foreground"
      />
    </div>
  );
}
