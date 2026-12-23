// Settings → Context compression: deterministic checkpoints, their automatic triggers, and
// the pruning policy applied before a compression.
import { useEffect, useState } from 'react';
import type { Settings } from '@shared/protocol';
import { LOCALE_NAMES } from '@shared/i18n';
import {
  COMPRESSION_LANGUAGES,
  CONTEXT_COMPRESSION_LIMITS,
  DEFAULT_CONTEXT_COMPRESSION,
  MODEL_SWITCH_MODES,
  TOKEN_ESTIMATE_MODES,
  type ContextCompressionSettings,
} from '@shared/context-compression';
import { Segmented } from '@/components/common/Segmented';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { useT } from '@/lib/i18n';
import { Group, Panel, Row } from './ui';
import { TagInput } from './TagInput';

function NumberField({
  value,
  min,
  max,
  unit,
  label,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  unit?: string;
  label: string;
  onCommit: (value: number) => void;
}) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  const commit = () => {
    const next = Math.round(Number(text));
    if (!Number.isFinite(next)) {
      setText(String(value));
      return;
    }
    const clamped = Math.min(max, Math.max(min, next));
    setText(String(clamped));
    onCommit(clamped);
  };
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Input
        type="number"
        min={min}
        max={max}
        value={text}
        aria-label={label}
        onChange={(event) => setText(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') commit();
        }}
        className="h-8 w-20 text-center"
      />
      {unit && <span className="text-sm text-muted-foreground">{unit}</span>}
    </div>
  );
}

function PercentField({
  value,
  min,
  max,
  label,
  onCommit,
}: {
  value: number;
  min: number;
  max: number;
  label: string;
  onCommit: (value: number) => void;
}) {
  const minPercent = Math.round(min * 100);
  const maxPercent = Math.round(max * 100);
  return (
    <NumberField
      value={Math.round(value * 100)}
      min={minPercent}
      max={maxPercent}
      unit="%"
      label={label}
      onCommit={(percent) => onCommit(percent / 100)}
    />
  );
}

export function CompactionSection({
  settings,
  patch,
}: {
  settings: Partial<Settings>;
  patch: (value: { contextCompression: Partial<ContextCompressionSettings> }) => void;
}) {
  const t = useT();
  const config = settings.contextCompression ?? DEFAULT_CONTEXT_COMPRESSION;
  const limits = CONTEXT_COMPRESSION_LIMITS;
  const set = (change: Partial<ContextCompressionSettings>) => patch({ contextCompression: change });

  return (
    <>
      <Group
        id="compactionAutomatic"
        title={t('settings.compaction.auto')}
        sub={t('settings.compaction.auto.hint')}
        tip={t('settings.compaction.auto.tip')}
      >
        <Panel>
          <Row title={t('settings.compaction.auto')}>
            <Switch
              aria-label={t('settings.compaction.auto')}
              checked={config.auto}
              onCheckedChange={(auto) => set({ auto })}
            />
          </Row>
          {config.auto && (
            <>
              <Row title={t('settings.compaction.threshold')} hint={t('settings.compaction.threshold.hint')}>
                <PercentField
                  value={config.thresholdRatio}
                  min={limits.thresholdRatio.min}
                  max={limits.thresholdRatio.max}
                  label={t('settings.compaction.threshold')}
                  onCommit={(thresholdRatio) => set({ thresholdRatio })}
                />
              </Row>
              <Row title={t('settings.compaction.round')} hint={t('settings.compaction.round.hint')}>
                <NumberField
                  value={config.roundInterval}
                  min={limits.roundInterval.min}
                  max={limits.roundInterval.max}
                  unit={t('settings.compaction.unit.turns')}
                  label={t('settings.compaction.round')}
                  onCommit={(roundInterval) => set({ roundInterval })}
                />
              </Row>
            </>
          )}
          <Row title={t('settings.compaction.modelSwitch')} hint={t('settings.compaction.modelSwitch.hint')}>
            <Segmented
              value={config.modelSwitch}
              options={MODEL_SWITCH_MODES.map((id) => ({
                id,
                label: t(`settings.compaction.modelSwitch.${id}`),
              }))}
              onChange={(modelSwitch) => set({ modelSwitch })}
            />
          </Row>
          {config.modelSwitch !== 'off' && (
            <Row title={t('settings.compaction.modelSwitchMin')} hint={t('settings.compaction.modelSwitchMin.hint')}>
              <NumberField
                value={config.modelSwitchMinTokens}
                min={limits.modelSwitchMinTokens.min}
                max={limits.modelSwitchMinTokens.max}
                unit={t('settings.compaction.unit.tokens')}
                label={t('settings.compaction.modelSwitchMin')}
                onCommit={(modelSwitchMinTokens) => set({ modelSwitchMinTokens })}
              />
            </Row>
          )}
          <Row title={t('settings.compaction.retain')} hint={t('settings.compaction.retain.hint')}>
            <PercentField
              value={config.retainRatio}
              min={limits.retainRatio.min}
              max={limits.retainRatio.max}
              label={t('settings.compaction.retain')}
              onCommit={(retainRatio) => set({ retainRatio })}
            />
          </Row>
        </Panel>
      </Group>

      <Group id="compactionSummary" title={t('settings.compaction.summary')} sub={t('settings.compaction.summary.sub')}>
        <Panel>
          <Row title={t('settings.compaction.language')} hint={t('settings.compaction.language.hint')}>
            <Segmented
              value={config.language}
              options={COMPRESSION_LANGUAGES.map((id) => ({
                id,
                label: id === 'auto' ? t('settings.compaction.language.auto') : LOCALE_NAMES[id],
              }))}
              onChange={(language) => set({ language })}
            />
          </Row>
          <Row title={t('settings.compaction.maxItems')}>
            <NumberField
              value={config.maxItems}
              min={limits.maxItems.min}
              max={limits.maxItems.max}
              unit={t('settings.compaction.unit.items')}
              label={t('settings.compaction.maxItems')}
              onCommit={(maxItems) => set({ maxItems })}
            />
          </Row>
          <Row title={t('settings.compaction.maxItemChars')}>
            <NumberField
              value={config.maxItemChars}
              min={limits.maxItemChars.min}
              max={limits.maxItemChars.max}
              unit={t('settings.compaction.unit.chars')}
              label={t('settings.compaction.maxItemChars')}
              onCommit={(maxItemChars) => set({ maxItemChars })}
            />
          </Row>
          <Row title={t('settings.compaction.maxSummaryTokens')}>
            <NumberField
              value={config.maxSummaryTokens}
              min={limits.maxSummaryTokens.min}
              max={limits.maxSummaryTokens.max}
              unit={t('settings.compaction.unit.tokens')}
              label={t('settings.compaction.maxSummaryTokens')}
              onCommit={(maxSummaryTokens) => set({ maxSummaryTokens })}
            />
          </Row>
          <Row title={t('settings.compaction.tokenEstimate')} hint={t('settings.compaction.tokenEstimate.hint')}>
            <Segmented
              value={config.tokenEstimate}
              options={TOKEN_ESTIMATE_MODES.map((id) => ({
                id,
                label: t(`settings.compaction.tokenEstimate.${id}`),
              }))}
              onChange={(tokenEstimate) => set({ tokenEstimate })}
            />
          </Row>
        </Panel>
      </Group>

      <Group id="compactionPruning" title={t('settings.compaction.prune')} sub={t('settings.compaction.prune.sub')}>
        <Panel>
          <Row
            title={t('settings.compaction.pruneBeforeCompact')}
            hint={t('settings.compaction.pruneBeforeCompact.hint')}
          >
            <Switch
              aria-label={t('settings.compaction.pruneBeforeCompact')}
              checked={config.pruneBeforeCompact}
              onCheckedChange={(pruneBeforeCompact) => set({ pruneBeforeCompact })}
            />
          </Row>
          <Row title={t('settings.compaction.dedup')} hint={t('settings.compaction.dedup.hint')}>
            <Switch
              aria-label={t('settings.compaction.dedup')}
              checked={config.dedup}
              onCheckedChange={(dedup) => set({ dedup })}
            />
          </Row>
          <Row title={t('settings.compaction.purgeErrors')} hint={t('settings.compaction.purgeErrors.hint')}>
            <Switch
              aria-label={t('settings.compaction.purgeErrors')}
              checked={config.purgeErrors}
              onCheckedChange={(purgeErrors) => set({ purgeErrors })}
            />
          </Row>
          {config.purgeErrors && (
            <Row title={t('settings.compaction.purgeErrorTurns')} hint={t('settings.compaction.purgeErrorTurns.hint')}>
              <NumberField
                value={config.purgeErrorTurns}
                min={limits.purgeErrorTurns.min}
                max={limits.purgeErrorTurns.max}
                unit={t('settings.compaction.unit.turns')}
                label={t('settings.compaction.purgeErrorTurns')}
                onCommit={(purgeErrorTurns) => set({ purgeErrorTurns })}
              />
            </Row>
          )}
          <Row title={t('settings.compaction.protectedTools')} hint={t('settings.compaction.protectedTools.hint')} col>
            <TagInput
              value={config.protectedTools}
              onChange={(protectedTools) => set({ protectedTools })}
              placeholder={t('settings.compaction.addTool')}
              label={t('settings.compaction.protectedTools')}
            />
          </Row>
          <Row title={t('settings.compaction.protectedFiles')} hint={t('settings.compaction.protectedFiles.hint')} col>
            <TagInput
              value={config.protectedFilePatterns}
              onChange={(protectedFilePatterns) => set({ protectedFilePatterns })}
              placeholder={t('settings.compaction.addFile')}
              label={t('settings.compaction.protectedFiles')}
            />
          </Row>
        </Panel>
      </Group>
    </>
  );
}
