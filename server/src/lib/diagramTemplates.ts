/**
 * Starter diagrams for the Flowchart window, plus the server's small copy of "what kind of diagram is this text".
 * A diagram is a plain Mermaid file in <project>/docs/diagrams/<name>.mmd.
 * Templates keep to simple syntax the drag-and-drop editor understands: A[Text], A(Text), A{Text?}, A --> B and
 * A -->|label| B. No subgraphs, classDef or styles.
 */

/** Same name rule as the Design board's: letters, digits, spaces, "-" and "_", 1 to 61 characters, no leading space. */
export const DIAGRAM_NAME_RE = /^[a-z0-9][a-z0-9 _-]{0,60}$/i;

export type DiagramKind = 'flowchart' | 'screenflow' | 'state' | 'er' | 'sequence' | 'other';

/**
 * The kind of a diagram from its text, by the rule of the window's detectKind (web/src/win/parts/flowchart/model/detect.ts;
 * a test there holds the two together): after a leading --- front matter block, %%{...}%% directives, %% comments and blank
 * lines, the first statement says. A flowchart whose first comment line, wherever it sits, starts `%% Screen flow` is a
 * screen flow. Anything not recognised is 'other'.
 */
export function diagramKindOf(text: string): DiagramKind {
  const lines = text.split('\n').map((l) => l.trim());
  let i = 0;
  if (lines[0] === '---') {
    const close = lines.indexOf('---', 1);
    if (close !== -1) i = close + 1;
  }
  let header = '';
  let comment = '';
  for (; i < lines.length; i++) {
    const t = lines[i];
    if (!t) continue;
    if (t.startsWith('%%{')) {
      if (!t.includes('}%%')) { i++; while (i < lines.length && !lines[i].includes('}%%')) i++; }
    } else if (t.startsWith('%%')) {
      if (!comment) comment = t;
    } else if (!header) header = t;
  }
  if (/^(graph|flowchart)(?=$|[\s;])/.test(header)) return /^%%\s*screen flow/i.test(comment) ? 'screenflow' : 'flowchart';
  if (/^stateDiagram(-v2)?(?=$|[\s;])/.test(header)) return 'state';
  if (/^erDiagram(?=$|[\s;])/.test(header)) return 'er';
  if (/^sequenceDiagram(?=$|[\s;])/.test(header)) return 'sequence';
  return 'other';
}

export interface DiagramTemplate { id: string; kind: DiagramKind; name: string; description: string; text: string }

const lines = (...l: string[]) => l.join('\n') + '\n';

export const TEMPLATES: DiagramTemplate[] = [
  {
    id: 'blank',
    kind: 'flowchart',
    name: 'Blank flowchart',
    description: 'An empty page to draw your own steps and decisions',
    text: lines('flowchart TD'),
  },
  {
    id: 'flowchart',
    kind: 'flowchart',
    name: 'Flowchart',
    description: 'Steps and decisions, like a recipe',
    text: lines(
      'flowchart TD',
      '    start([Start])',
      '    enter[Enter email and password]',
      '    check{Are they correct?}',
      '    home[Show the home page]',
      '    error[Show an error message]',
      '    done([Finish])',
      '    start --> enter',
      '    enter --> check',
      '    check -->|Yes| home',
      '    check -->|No| error',
      '    error --> enter',
      '    home --> done',
    ),
  },
  {
    id: 'screen-flow',
    kind: 'screenflow',
    name: 'Screen flow',
    description: 'The screens of an app and what the user does to get from one to the next',
    text: lines(
      '%% Screen flow: each box is a screen, each arrow is what the user does to get to the next one',
      'flowchart LR',
      '    welcome(Welcome screen)',
      '    login(Sign in screen)',
      '    home(Home screen)',
      '    profile(Profile screen)',
      '    settings(Settings screen)',
      '    welcome -->|Tap Sign in| login',
      '    login -->|Tap Continue| home',
      '    home -->|Tap your photo| profile',
      '    home -->|Tap the gear| settings',
      '    profile -->|Tap Back| home',
      '    settings -->|Tap Back| home',
    ),
  },
  {
    id: 'database',
    kind: 'er',
    name: 'Database layout',
    description: 'The tables in a database and how they connect, like a shop with customers and orders',
    text: lines(
      'erDiagram',
      '    CUSTOMER {',
      '        int id PK',
      '        string name',
      '        string email',
      '    }',
      '    ORDERS {',
      '        int id PK',
      '        int customer_id FK',
      '        date ordered_on',
      '    }',
      '    PRODUCT {',
      '        int id PK',
      '        int order_id FK',
      '        string title',
      '        decimal price',
      '    }',
      '    CUSTOMER ||--o{ ORDERS : places',
      '    ORDERS ||--o{ PRODUCT : contains',
    ),
  },
  {
    id: 'sequence',
    kind: 'sequence',
    name: 'Sequence diagram',
    description: 'Who talks to whom, and in what order, like signing in to a website',
    text: lines(
      'sequenceDiagram',
      '    participant Browser',
      '    participant Server',
      '    participant Database',
      '    Browser->>Server: Send email and password',
      '    Server->>Database: Look up this user',
      '    Database-->>Server: Here is the user',
      '    Server-->>Browser: Signed in, here is your session',
    ),
  },
  {
    id: 'state',
    kind: 'state',
    name: 'State diagram',
    description: 'The stages something goes through, like an online order',
    text: lines(
      'stateDiagram-v2',
      '    [*] --> Placed',
      '    Placed --> Paid : Customer pays',
      '    Paid --> Shipped : Package sent',
      '    Shipped --> [*]',
      '    Placed --> Cancelled : Customer cancels',
      '    Cancelled --> [*]',
    ),
  },
];
