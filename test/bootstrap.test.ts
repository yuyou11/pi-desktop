// @vitest-environment jsdom
import { invoke } from './renderer-dom';
import { beforeEach, expect, it } from 'vitest';

const { bootstrap } = await import('../src/renderer/src/store/actions');
const { getApp, setApp } = await import('../src/renderer/src/store/app');

const pending = () => new Promise<never>(() => {});

beforeEach(() => {
  localStorage.setItem('pd_last_session', 'null');
  setApp((st) => {
    st.info = null;
    st.projects = [];
    st.sessions = {};
    st.workFolders = [];
    st.current = null;
  });
});

it('finishes the critical boot without waiting for secondary lists or model metadata', async () => {
  invoke.mockImplementation(async (channel) => {
    if (channel === 'app:info') return { demo: false };
    if (channel === 'projects:list' || channel === 'sessions:list' || channel === 'work:folders') return [];
    if (
      channel === 'tasks:list' ||
      channel === 'personas:list' ||
      channel === 'models:list' ||
      channel === 'models:levels'
    )
      return pending();
    return null;
  });

  await bootstrap();

  expect(getApp().info).toEqual({ demo: false });
  expect(invoke.mock.calls.map(([channel]) => channel)).toEqual(
    expect.arrayContaining(['tasks:list', 'personas:list', 'models:list']),
  );
});
