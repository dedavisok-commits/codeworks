import { Suspense } from 'react';
import { Text } from '@fluentui/react-components';
import type { SessionView } from '../lib/types';
import { SlotBoundary, featureViewFor } from '../features/Slot';
import { useFeatures } from '../features/state';
import { useBoxLabel } from './parts/BoxTag';
import { BOX_BLOCKED_VIEWS, BOX_TERMINAL_LATER, notOnBoxYet } from './parts/boxes';
import { viewInEdition } from './editionViews';
import { ALL_VIEWS, type ViewKind } from './viewKinds';
import { CORE_BODIES, HOME_BODIES, type WindowBody } from './views/index';
import { Fallback, NotOnBox, useSessionProject } from './views/shared';
import { launchFolderOf } from './parts/folderBrowser';
import { useStyles } from './views/styles';

/*
 * The window bodies. Each window kind has its own file under views/ (conversation.tsx, todo.tsx, ...), registered in
 * views/index.ts; this file picks the one a kind needs and keeps the notes every window can show instead of its content. It also
 * stays the one place the rest of the app imports the windows' shared parts from (the Copy button, the project a session works
 * on, the conversation's helpers), so they are re-exported here from where they now live.
 */
export { useSessionProject, NotOnBox, NotAProject, CopyButton, RichText } from './views/shared';
export {
  ConversationView, placeInTranscript, isStepsOnly, foldSteps, foldLabel, msgTime, timeRange, countShown, countSince, newPillText, landOnCard,
  type ConvMsg, type MsgRow, type FoldRow, type ShownRow, type Counts,
} from './views/conversation';
export { StatusView } from './views/status';
export { TodoView } from './views/todo';
export { TimelineView } from './views/timeline';

/**
 * A window of a kind this build doesn't know: a newer CodeWorks added it, and this page hasn't reloaded yet (or runs a
 * build rolled back to). It stays in the layout as it is (workbook.ts validWin), so the layout isn't lost meanwhile.
 */
function NewerWindow({ kind }: { kind: string }) {
  const s = useStyles();
  return (
    <div className={s.pad} data-testid="newer-window">
      <Text weight="semibold">This window needs a newer CodeWorks</Text>
      <Text>{`A newer version of CodeWorks added this window ("${kind}"), and this page still runs an older one. Reload CodeWorks (the button at the top right) to see it. Until then it stays where it is, and your layout is kept as it is.`}</Text>
    </div>
  );
}

/**
 * A window kind the edition this build is doesn't have (editionViews.ts): a layout saved elsewhere names it. It stays in
 * the layout as it is (workbook.ts validWin); this note takes the place of its content.
 */
function NotInEdition() {
  const s = useStyles();
  return (
    <div className={s.pad} data-testid="not-in-edition">
      <Text weight="semibold">This window isn't in this edition of CodeWorks</Text>
      <Text>It belongs to a part this edition doesn't have. Close it, or leave it: nothing else is affected.</Text>
    </div>
  );
}

/**
 * A window of a feature that is turned off: a layout saved while it was on names it. The layout is kept as it is. `title`
 * is the switch's name in Settings › Features (Android tools for the Phone window), which is not always the window's.
 */
function FeatureOff({ title }: { title: string }) {
  const s = useStyles();
  return (
    <div className={s.pad} data-testid="feature-off">
      <Text weight="semibold">This window belongs to a feature that is turned off</Text>
      <Text>{`${title} is off. Turn it on in Settings › Features and this window comes back; until then it stays where it is, and your layout is kept as it is.`}</Text>
    </div>
  );
}

/**
 * A window of a feature the server couldn't load (its problem says why), or of an always-on feature the server doesn't list:
 * there is no switch to turn it on, so the note says it wasn't loaded and why. The layout is kept as it is.
 */
function FeatureNotLoaded({ title, problem }: { title: string; problem?: string }) {
  const s = useStyles();
  return (
    <div className={s.pad} data-testid="feature-not-loaded">
      <Text weight="semibold">This window's feature wasn't loaded</Text>
      <Text>{`${title} couldn't be loaded on this CodeWorks, so this window can't show.${problem ? ` Why: ${problem}` : ''} Your layout is kept as it is.`}</Text>
    </div>
  );
}

/** A window a feature adds: its own component while the feature is on, a note while it is off or wasn't loaded. */
function FeatureWindow({ kind, feature, ...props }: { kind: string; feature: string; session: SessionView; scale: number; winId: string }) {
  const info = useFeatures();
  // Until the server has said which features are on, the window waits, as any window does while it loads.
  if (info === null) return <Fallback />;
  const mine = info.find((f) => f.id === feature);
  const title = ALL_VIEWS[kind as ViewKind]?.label ?? kind;
  // A feature that is part of another (needs: Mobile flows of Android tools) is off whenever that one is: that one's switch
  // is the one to name.
  const needed = mine?.needs ? info.find((f) => f.id === mine.needs) : undefined;
  if (mine && !mine.on && !mine.problem && needed && !needed.on && !needed.problem) return <FeatureOff title={needed.title} />;
  // Refused by the server, or always on (group none) and still not on: no switch would bring it back, so don't point at one.
  if (!mine || mine.problem || (!mine.on && mine.group === 'none')) return <FeatureNotLoaded title={title} problem={mine?.problem ?? needed?.problem} />;
  // Its own switch, named as Settings › Features names it.
  if (!mine.on) return <FeatureOff title={mine.title} />;
  // A feature's own window, or one of the program's own windows that a switch shows (the Android windows: android-tools).
  const View = featureViewFor(kind) ?? coreBodyFor(kind);
  // Its own boundary: a feature's window that throws can't blank the worksheet.
  return View ? <SlotBoundary title={mine.title} resetKey={kind}><View {...props} /></SlotBoundary> : <NewerWindow kind={kind} />;
}

/** Windows that draw real pixels or their own scale, and so go without the page zoom the others live under. */
const UNZOOMED: ReadonlySet<string> = new Set(['terminal', 'browser']);

/** The body that draws a window kind: the program's own, then the home edition's, else none. */
function coreBodyFor(kind: string): WindowBody | null {
  if (Object.hasOwn(CORE_BODIES, kind)) return CORE_BODIES[kind];
  if (Object.hasOwn(HOME_BODIES, kind)) return HOME_BODIES[kind];
  return null;
}

export function ViewBody({ kind, session, scale, winId }: { kind: ViewKind; session: SessionView; scale: number; winId: string }) {
  const boxLabel = useBoxLabel(session.host);
  // Every window asks for a fresh project list once when its session's folder (or the folder it was started in) isn't in the
  // list at hand: the windows that pick a project from the list (Files, Changes, Preview...) rely on it, and so do the ones
  // that work on the project (views/shared.tsx InProject asks the same, once, for its own).
  useSessionProject(session.cwd, session.host);
  useSessionProject(launchFolderOf(session), session.host);
  // A window kind this edition doesn't have (a layout saved elsewhere names it): a note, whatever the kind.
  if (!viewInEdition(String(kind))) return <NotInEdition />;
  // A session on another box: the windows that read its folder (or pages, or dev servers) on this server say so instead,
  // in this one place, so none of them can show this server's files for a path that names a folder on the box.
  if (boxLabel) {
    if (kind === 'terminal') return <NotOnBox text={BOX_TERMINAL_LATER} />;
    if (BOX_BLOCKED_VIEWS.has(kind)) return <NotOnBox text={notOnBoxYet(boxLabel)} />;
  }
  const feature = Object.hasOwn(ALL_VIEWS, kind) ? ALL_VIEWS[kind].feature : undefined;
  const Body = feature ? null : coreBodyFor(String(kind));
  const body = feature ? <FeatureWindow kind={String(kind)} feature={feature} session={session} scale={scale} winId={winId} />
    : Body ? <Body session={session} scale={scale} winId={winId} /> : <NewerWindow kind={String(kind)} />;
  if (UNZOOMED.has(kind)) return body;
  // Browsers now resolve a zoomed box's own percentages against its parent, unscaled (standardized CSS zoom), so 100%
  // fills the window at any text size; the old 100/scale % left an empty strip right and below (9% at 110%).
  return <div style={{ height: '100%', width: '100%', zoom: scale } as React.CSSProperties}><Suspense fallback={<Fallback />}>{body}</Suspense></div>;
}
