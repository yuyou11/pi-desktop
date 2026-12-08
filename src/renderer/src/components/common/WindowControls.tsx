import { MinusIcon, SquareIcon, XIcon } from 'lucide-react';
import type { WindowTarget } from '@shared/protocol';
import { call, isMac } from '@/lib/api';
import { useT } from '@/lib/i18n';

// lucide draws a square across most of its 24px box while the minus and the X only span half of it,
// so the maximize glyph gets its own smaller box and a touch more stroke to read at the same weight.
const CONTROLS = [
  { action: 'minimize', label: 'main.windowMinimize', Icon: MinusIcon, size: 'size-[18px]', stroke: 1.75 },
  { action: 'maximize', label: 'main.windowMaximize', Icon: SquareIcon, size: 'size-[14px]', stroke: 2 },
  { action: 'close', label: 'main.windowClose', Icon: XIcon, size: 'size-[18px]', stroke: 1.75 },
] as const;

export function WindowControls({ target }: { target: WindowTarget }) {
  const t = useT();
  // macOS keeps its native traffic lights; Windows and Linux draw the buttons here.
  if (isMac) return null;
  return (
    <div className="no-drag ml-auto flex h-full items-center">
      {CONTROLS.map(({ action, label, Icon, size, stroke }) => (
        <button
          key={action}
          type="button"
          aria-label={t(label)}
          title={t(label)}
          className="group flex h-full w-11 items-center justify-center text-foreground/70 transition-colors hover:text-foreground"
          onClick={() => void call('window:control', target, action)}
        >
          {/* The slot keeps the whole strip clickable; only the background is a circle. */}
          <span className="flex size-8 items-center justify-center rounded-full transition-colors group-hover:bg-accent group-active:bg-accent/80">
            <Icon className={size} strokeWidth={stroke} />
          </span>
        </button>
      ))}
    </div>
  );
}
