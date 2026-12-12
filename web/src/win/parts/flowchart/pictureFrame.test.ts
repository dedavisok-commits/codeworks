import { describe, expect, it } from 'vitest';
import { FRAME_SCRIPT, PICTURE_SANDBOX, pictureCsp, pictureDocument, readFrameMessage } from './pictureFrame';

describe('the seal', () => {
  it('never gives the frame its origin', () => {
    expect(PICTURE_SANDBOX).toBe('allow-scripts');
  });
  it('starts from nothing, and lets no script run but the two named', () => {
    const csp = pictureCsp(['AAA', 'BBB']);
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("script-src 'sha256-AAA' 'sha256-BBB';");
    expect(csp).toContain('img-src data:');
    expect(csp).toContain('font-src data:');
    expect(csp).toContain("base-uri 'none'");
    expect(csp).toContain("form-action 'none'");
    expect(csp).not.toMatch(/script-src[^;]*unsafe/);
    expect(csp).not.toMatch(/https?:|\*/);
  });
  it('puts the policy before anything a browser could act on', () => {
    const page = pictureDocument('/* mermaid */', pictureCsp(['AAA']));
    expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('<style'));
    expect(page.indexOf('Content-Security-Policy')).toBeLessThan(page.indexOf('<script'));
    expect(page.startsWith('<!doctype html><html><head><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(page).toContain(FRAME_SCRIPT);
  });
  it('the frame only listens to its parent, and strict stays set', () => {
    expect(FRAME_SCRIPT).toContain('if (e.source !== parent) return;');
    expect(FRAME_SCRIPT).toContain("securityLevel: 'strict'");
    expect(FRAME_SCRIPT).toContain("'themeCSS'");
    expect(FRAME_SCRIPT).toContain("'dompurifyConfig'");
  });
});

describe('what CodeWorks takes from the frame', () => {
  it('keeps the known shapes', () => {
    expect(readFrameMessage({ type: 'ready' })).toEqual({ type: 'ready' });
    expect(readFrameMessage({ type: 'drawn', id: 3, extra: '<b>' })).toEqual({ type: 'drawn', id: 3 });
    expect(readFrameMessage({ type: 'failed', id: 3, message: 'x' })).toEqual({ type: 'failed', id: 3, message: 'x' });
  });
  it('drops everything else, and cuts a long message', () => {
    for (const bad of [null, 'ready', 3, {}, { type: 'drawn' }, { type: 'drawn', id: '3' }, { type: 'failed', id: 1 }, { type: 'html', html: 'x' }]) expect(readFrameMessage(bad)).toBeNull();
    expect((readFrameMessage({ type: 'failed', id: 1, message: 'x'.repeat(5000) }) as { message: string }).message).toHaveLength(2000);
  });
});
