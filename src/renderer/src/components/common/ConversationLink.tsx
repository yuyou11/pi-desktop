import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { workspaceHttpUrl } from '@shared/workspace-web';
import { t } from '@/lib/i18n';
import { openConversationLink } from '@/store/actions';

export function ConversationLink({ href, sid, children }: { href?: string; sid?: string; children: ReactNode }) {
  const url = href && workspaceHttpUrl(href);
  return (
    <a
      href={url || undefined}
      onClick={(event) => {
        event.preventDefault();
        if (url)
          void openConversationLink(url, sid, event.ctrlKey || event.metaKey).catch(() =>
            toast.error(t('md.openLinkFailed')),
          );
      }}
    >
      {children}
    </a>
  );
}

// User messages are plain text, not Markdown. Keep surrounding prose and inline badges intact.
export function ConversationText({ text, sid }: { text: string; sid: string }) {
  const pieces: ReactNode[] = [];
  let end = 0;
  for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"`　-〿＀-￯]+/giu)) {
    const candidate = match[0].replace(/[.,!?;:']+$/u, '');
    let length = candidate.length;
    const balance = (candidate.match(/\)/g)?.length ?? 0) - (candidate.match(/\(/g)?.length ?? 0);
    for (let i = 0; i < balance && candidate[length - 1] === ')'; i++) length--;
    const href = candidate.slice(0, length);
    if (!workspaceHttpUrl(href)) continue;
    pieces.push(text.slice(end, match.index));
    pieces.push(
      <span key={match.index} className="text-primary underline underline-offset-2">
        <ConversationLink sid={sid} href={href}>
          {href}
        </ConversationLink>
      </span>,
    );
    end = match.index + length;
  }
  return (
    <>
      {pieces}
      {text.slice(end)}
    </>
  );
}
