import { create } from 'zustand';
import type { MinutesRecording } from '@shared/minutes';
import { call, errText } from '@/lib/api';
import { subscribeResource } from '@/store/resources';

export type MinutesScreen = 'list' | 'recorder' | 'detail';

interface MinutesState {
  recordings: MinutesRecording[];
  selectedId: string | null;
  screen: MinutesScreen;
  modelReady: boolean | null;
  loaded: boolean;
  level: number;
  starting: boolean;
  stopping: boolean;
  error: string | null;
}

export const useMinutes = create<MinutesState>(() => ({
  recordings: [],
  selectedId: null,
  screen: 'list',
  modelReady: null,
  loaded: false,
  level: 0,
  starting: false,
  stopping: false,
  error: null,
}));

export const getMinutes = () => useMinutes.getState();

export function activeMinutesRecording(recordings = getMinutes().recordings): MinutesRecording | null {
  return recordings.find((r) => r.status === 'recording' || r.status === 'paused') ?? null;
}

export function setSelectedMinutes(id: string | null) {
  useMinutes.setState({ selectedId: id });
}

export function setMinutesScreen(screen: MinutesScreen) {
  useMinutes.setState({ screen });
}

/** Open the minutes page on its list of recordings. */
export function openMinutesList() {
  useMinutes.setState({ screen: 'list', selectedId: null });
}

export function upsertMinutes(recording: MinutesRecording) {
  useMinutes.setState((state) => {
    const recordings = state.recordings.some((r) => r.id === recording.id)
      ? state.recordings.map((r) => (r.id === recording.id ? recording : r))
      : [recording, ...state.recordings];
    recordings.sort((a, b) => b.createdAt - a.createdAt);
    return { recordings };
  });
}

/** A host event updated one recording (status, live transcript or saved result). */
export function applyMinutesEvent(recording: MinutesRecording) {
  upsertMinutes(recording);
}

export async function loadMinutes(): Promise<void> {
  try {
    const list = await call('minutes:list');
    if (!Array.isArray(list)) return;
    useMinutes.setState((state) => ({
      recordings: list,
      loaded: true,
      selectedId: state.selectedId && list.some((r) => r.id === state.selectedId) ? state.selectedId : null,
    }));
  } catch (err) {
    useMinutes.setState({ error: errText(err) });
  }
}

export async function loadMinutesModel(): Promise<void> {
  try {
    const list = await call('localModels:status');
    const speech = Array.isArray(list) ? list.find((model) => model.id === 'speech') : undefined;
    useMinutes.setState({ modelReady: speech?.ready === true });
  } catch {
    useMinutes.setState({ modelReady: false });
  }
}

export async function renameMinutes(id: string, title: string): Promise<void> {
  const updated = await call('minutes:rename', id, title);
  upsertMinutes(updated);
}

export async function deleteMinutes(id: string): Promise<void> {
  await call('minutes:delete', id);
  useMinutes.setState((state) => ({
    recordings: state.recordings.filter((r) => r.id !== id),
    selectedId: state.selectedId === id ? null : state.selectedId,
  }));
}

export async function updateMinutesText(id: string, text: string): Promise<void> {
  const updated = await call('minutes:updateText', id, text);
  upsertMinutes(updated);
}

subscribeResource('localModels', () => void loadMinutesModel());
subscribeResource('minutes', () => void loadMinutes());
