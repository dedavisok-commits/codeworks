import { useApp } from '../../store/app';
import { openHelp } from '../../help/open';
import { go } from '../../win/nav';
import { confirmOutsideRunning, openOrContinue, openSheet } from '../../win/parts/actions';
import { confirmMates } from '../../win/parts/folderMates';
import { activeSheet, addWindowTo } from '../../win/workbook';
import { jumpToSetting } from './settingsJump';
import type { Actions } from './sources';

/**
 * What the box's rows do, through the buttons' own routes: the worksheet opens as Home opens it, a past conversation is
 * continued by Home's openOrContinue with its two questions (still running elsewhere? another session in the folder?),
 * New session is the same event the N key and the Home button send (the dialog asks for Start), and a window is added the
 * way Add window adds it. Nothing here types into a session, sends a prompt or ends anything.
 */
export function realActions(): Actions {
  return {
    openSession: (s) => { if (s.tmux) void openSheet({ sessionId: s.id, tmux: s.tmux, cwd: s.cwd }); },
    newSession: (projectPath) => { window.dispatchEvent(new CustomEvent('cw-new-session', { detail: projectPath ? { project: projectPath } : {} })); },
    continuePast: (p) => {
      openOrContinue(p, { confirmOutside: confirmOutsideRunning, confirmMates }).catch((e: Error) => alert(`Couldn't continue: ${e.message || 'that did not work'}`));
    },
    addWindow: (kind) => {
      const sheet = activeSheet();
      if (!sheet) return;
      addWindowTo(sheet.sessionId, kind);
      go({ page: 'sessions' });
    },
    goPage: (page) => go({ page }),
    refresh: () => { void useApp.getState().loadProjects(); window.dispatchEvent(new Event('cw-refresh')); },
    cheatSheet: () => { window.dispatchEvent(new Event('cw-shortcuts')); },
    setShowHidden: (v) => useApp.getState().setShowHidden(v),
    openHelp: (topic, anchor) => openHelp(topic, anchor ? { anchor } : {}),
    openSetting: (heading) => jumpToSetting(heading),
  };
}
