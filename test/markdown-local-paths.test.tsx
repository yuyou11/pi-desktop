// @vitest-environment jsdom
import './renderer-dom';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { invoke } from './renderer-dom';

const { MarkdownBlocks } = await import('@/components/common/Markdown');

const path = '/home/shark/输出/报告.md';
const openCalls = () => invoke.mock.calls.filter(([channel]) => channel === 'app:openLocalPath');
const pathLinks = (container: HTMLElement) =>
  [...container.querySelectorAll('button')].filter((button) => button.title.includes('Ctrl+click'));
const pathLink = (container: HTMLElement) => pathLinks(container)[0]!;

describe('local paths in replies', () => {
  it('links an absolute path in prose', () => {
    const r = render(<MarkdownBlocks text={`已保存到 ${path}，可以打开。`} />);
    expect(pathLink(r.container).textContent).toBe(path);
    expect(pathLink(r.container).title).toContain('Ctrl+click');
    r.unmount();
  });

  it('opens the containing folder on a plain click', async () => {
    const r = render(<MarkdownBlocks text={`见 ${path}。`} />);
    fireEvent.click(pathLink(r.container));
    await waitFor(() => expect(openCalls()).toEqual([['app:openLocalPath', path, 'folder']]));
    r.unmount();
  });

  it('asks the system how to open it on Ctrl+click', async () => {
    const r = render(<MarkdownBlocks text={`见 ${path}。`} />);
    fireEvent.click(pathLink(r.container), { ctrlKey: true });
    await waitFor(() => expect(openCalls()).toEqual([['app:openLocalPath', path, 'with']]));
    r.unmount();
  });

  it('links an absolute path written as inline code', () => {
    const r = render(<MarkdownBlocks text={`临时文件在 \`${path}\` 里。`} />);
    expect(pathLink(r.container).textContent).toBe(path);
    r.unmount();
  });

  it('links ~ paths and Windows drive paths', () => {
    const r = render(<MarkdownBlocks text={'下载好了：~/Downloads/报告.pdf，另外是 C:\\Users\\me\\a.txt'} />);
    expect(pathLinks(r.container)).toHaveLength(2);
    r.unmount();
  });

  it('leaves URLs, relative names and code fences alone', () => {
    const r = render(
      <MarkdownBlocks text={'见 https://example.com/a.png 和 example.com/b.png，以及\n\n```\n/home/shark/a.md\n```'} />,
    );
    expect(pathLinks(r.container)).toHaveLength(0);
    expect(r.container.querySelector('a')?.getAttribute('href')).toBe('https://example.com/a.png');
    r.unmount();
  });

  it('leaves path:line references to the file viewer', async () => {
    const r = render(<MarkdownBlocks text={'改的是 /home/shark/out/a.md:12 这一行。'} />);
    expect(pathLinks(r.container)).toHaveLength(0);
    const viewerLink = [...r.container.querySelectorAll('button')].find((button) =>
      button.textContent?.includes('/home/shark/out/a.md'),
    );
    expect(viewerLink).toBeTruthy();
    fireEvent.click(viewerLink!);
    await waitFor(() => expect(openCalls()).toEqual([]));
    r.unmount();
  });
});
