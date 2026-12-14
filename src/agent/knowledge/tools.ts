import { Type } from 'typebox';
import type { ExtensionAPI, ExtensionFactory } from '@earendil-works/pi-coding-agent';
import { KB_DELETE_TOOL, KB_LIST_TOOL, KB_SEARCH_TOOL, KB_WRITE_TOOL, type KnowledgeBase } from '@shared/knowledge';
import { tr } from '@shared/i18n/runtime';
import type { SessionKind } from '@shared/protocol';
import type { KnowledgeHit } from './search';

export interface KnowledgeToolHost {
  list(): KnowledgeBase[];
  /** Ids the user attached to this session. */
  selected(): string[];
  search(ids: string[], query: string, opts?: { signal?: AbortSignal }): Promise<KnowledgeHit[]>;
  /** Chat sessions can never change a base, whatever its write switch says. */
  kind(): SessionKind;
  /** Add or replace one file; the manager enforces the base's write switch too. */
  write(id: string, path: string, content: string): Promise<{ path: string; created: boolean; indexed: boolean }>;
  /** Delete one file; the permission gate has already asked the user. */
  remove(id: string, path: string): Promise<{ path: string }>;
}

function formatHits(hits: KnowledgeHit[]): string {
  return hits
    .map(
      (hit) =>
        `### ${hit.kbName} · ${hit.file}:${hit.lineStart}-${hit.lineEnd} (score ${hit.score.toFixed(2)})\n` +
        '```\n' +
        hit.content.slice(0, 1200) +
        '\n```',
    )
    .join('\n\n');
}

function failure(text: string) {
  return { content: [{ type: 'text' as const, text }], details: undefined, isError: true };
}

/** One attached base by name or id; naming a base outside the attachment never widens access. */
function attachedBase(host: KnowledgeToolHost, nameOrId: string): KnowledgeBase | undefined {
  const attached = host.selected();
  return host.list().find((item) => attached.includes(item.id) && (item.name === nameOrId || item.id === nameOrId));
}

/**
 * Tools the model uses to look things up in the knowledge bases the user
 * attached to this conversation. The prompt that teaches their use is injected
 * per turn only while a base is selected (see hub), so sessions without one
 * keep a lean tool list.
 */
export function createKnowledgeExtension(host: KnowledgeToolHost): ExtensionFactory {
  return (pi: ExtensionAPI) => {
    pi.registerTool({
      name: KB_SEARCH_TOOL,
      label: 'Knowledge search',
      // Read-only: chat sessions must never be asked to approve a lookup.
      annotations: { readOnlyHint: true },
      description:
        'Search the local knowledge bases attached to this conversation. Use it for questions that depend on the user’s own documents, notes or codebase; do not use it when the question is unrelated. Returns the most relevant passages with file and line numbers.',
      parameters: Type.Object({
        query: Type.String({ description: 'What to look up, in the user’s language' }),
        base: Type.Optional(
          Type.String({ description: 'Knowledge base name to search; omit to search every attached base' }),
        ),
      }),
      async execute(_id, { query, base }, signal) {
        const attached = host.selected();
        if (attached.length === 0) {
          return { content: [{ type: 'text' as const, text: tr('ag.kbNoSelection') }], details: undefined };
        }
        let ids = attached;
        if (base) {
          // Only ever narrow the attached set: naming a base the user did not
          // attach must not widen the search scope.
          const match = host
            .list()
            .find((item) => attached.includes(item.id) && (item.name === base || item.id === base));
          if (match) ids = [match.id];
        }
        try {
          const hits = await host.search(ids, query, { signal });
          if (hits.length === 0) {
            return { content: [{ type: 'text' as const, text: tr('ag.kbSearchEmpty') }], details: undefined };
          }
          return { content: [{ type: 'text' as const, text: formatHits(hits) }], details: undefined };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return {
            content: [{ type: 'text' as const, text: tr('ag.kbSearchFailed', { message }) }],
            details: undefined,
            isError: true,
          };
        }
      },
    });

    pi.registerTool({
      name: KB_LIST_TOOL,
      label: 'Knowledge bases',
      annotations: { readOnlyHint: true },
      description:
        'List the local knowledge bases attached to this conversation and how much each one holds. Use it when the user asks what material is available.',
      parameters: Type.Object({}),
      async execute() {
        const attached = host.selected();
        const bases = host.list().filter((base) => attached.includes(base.id));
        if (bases.length === 0) {
          return { content: [{ type: 'text' as const, text: tr('ag.kbNoSelection') }], details: undefined };
        }
        const text = bases
          .map(
            (base) =>
              `- ${base.name}: ${base.chunkCount} chunks from ${base.fileCount} files` +
              (base.lastIndexedAt ? `, indexed ${new Date(base.lastIndexedAt).toISOString()}` : ', not indexed yet'),
          )
          .join('\n');
        return { content: [{ type: 'text' as const, text }], details: undefined };
      },
    });

    pi.registerTool({
      name: KB_WRITE_TOOL,
      label: 'Knowledge write',
      annotations: { destructiveHint: true },
      description:
        'Add or replace a text file in a knowledge base attached to this conversation. The same path replaces the existing file. Requires the user to have enabled agent control for that base; unavailable in Chat.',
      parameters: Type.Object({
        base: Type.String({ description: 'Knowledge base name to write into' }),
        path: Type.String({ description: 'Relative path inside the knowledge base, e.g. notes/todo.md' }),
        content: Type.String({ description: 'Full UTF-8 text content of the file' }),
      }),
      async execute(_id, { base, path, content }) {
        if (host.kind() === 'chat') return failure(tr('ag.chatReadOnly'));
        const target = attachedBase(host, base);
        if (!target) return failure(tr('ag.kbBaseNotFound', { base }));
        if (target.agentAccess !== 'write') return failure(tr('ag.kbNotWritable', { base: target.name }));
        try {
          const result = await host.write(target.id, path, content);
          const saved = tr(result.created ? 'ag.kbWriteCreated' : 'ag.kbWriteReplaced', {
            base: target.name,
            path: result.path,
          });
          const indexNote = tr(result.indexed ? 'ag.kbWriteIndexed' : 'ag.kbWriteNeedsIndex');
          return { content: [{ type: 'text' as const, text: `${saved} ${indexNote}` }], details: undefined };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return failure(tr('ag.kbWriteFailed', { message }));
        }
      },
    });

    pi.registerTool({
      name: KB_DELETE_TOOL,
      label: 'Knowledge delete',
      annotations: { destructiveHint: true },
      description:
        'Delete a file from a knowledge base attached to this conversation. The user must approve every deletion. Requires the user to have enabled agent control for that base; unavailable in Chat.',
      parameters: Type.Object({
        base: Type.String({ description: 'Knowledge base name to delete from' }),
        path: Type.String({ description: 'Relative path of the file inside the knowledge base' }),
      }),
      async execute(_id, { base, path }) {
        if (host.kind() === 'chat') return failure(tr('ag.chatReadOnly'));
        const target = attachedBase(host, base);
        if (!target) return failure(tr('ag.kbBaseNotFound', { base }));
        if (target.agentAccess !== 'write') return failure(tr('ag.kbNotWritable', { base: target.name }));
        try {
          const result = await host.remove(target.id, path);
          return {
            content: [{ type: 'text' as const, text: tr('ag.kbDeleteDone', { base: target.name, path: result.path }) }],
            details: undefined,
          };
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          return failure(tr('ag.kbDeleteFailed', { message }));
        }
      },
    });
  };
}
