/**
 * Sample diagrams (name -> text) covering every syntax the model reads and what its edits write. model/samples.test.ts
 * checks each with the real mermaid.parse; the e2e render test can draw the same texts in a real Chromium.
 */
import { applyEdit } from './edit';

/** A flowchart full of lines an edit must leave alone: front matter, directive, comments, classes, styles, odd spacing. */
export const FULL_FLOW = `---
title: Checkout
---
%%{init: {"theme": "neutral"}}%%
%% The whole checkout
flowchart   LR
  accTitle: Checkout flow
  accDescr: How a card payment goes through

  %% inputs
  A["Start here"]:::hot --> B{Paid?}
  B -->|yes| C([Done]) ; B -- no --> D[/Retry/]
  E & F --> G
  H --> I --> J
  subgraph pay [Payment]
    direction TB
    K((Card)) -.-> L[(Ledger)]
    L ==> M
  end
  classDef hot fill:#f96,stroke:#333
  class C,D hot
  style A fill:#f00
  click B "https://example.com" "Go"
  linkStyle 0,2 stroke:#0f0
  linkStyle 4 stroke:#00f
  %% tail comment
`;

export const ALL_SHAPES = `flowchart TD
  a[rect] --> b(round)
  c([stadium]) --> d[[subroutine]]
  e[(cylinder)] --> f((circle))
  g(((double))) --> h>asym]
  i{diamond} --> j{{hexagon}}
  k[/para/] --> l[\\alt\\]
  m[/trap\\] --> n[\\trapalt/]
`;

export const ALL_LINKS = `graph LR
  a --> b
  b --- c
  c -.-> d
  d -.- e
  e ==> f
  f === g
  g ~~~ h
  h --o i
  i --x j
  j <--> k
  k ---> l
  l -..-> m
  m ====> n
  n -->|pipe| o
  o -- inline --> p
  p -. dotted .-> q
  q == thick ==> r
  r -->|"quoted (label)"| s
`;

export const SCREEN_FLOW = `%% Screen flow: each box is a screen, each arrow is what the user does to get to the next one
flowchart LR
    Home(Home) -->|tap Sign in| SignIn(Sign in)
    SignIn -->|wrong password| SignIn
    SignIn -->|ok| Dashboard(Dashboard)
`;

export const FULL_STATE = `%%{init: {"theme": "neutral"}}%%
stateDiagram-v2
    direction LR
    %% waiting states
    state "Waiting for input" as Waiting
    state Check <<choice>>
    state Split <<fork>>
    state Join <<join>>
    [*] --> Waiting
    Waiting --> Check : submit
    Check --> Split : ok
    Check --> Waiting : bad
    Split --> A
    Split --> B
    A --> Join
    B --> Join
    Join --> [*]
    Waiting : Shows the form
    Waiting : Keeps the cursor in the box
    note right of Waiting : The first screen
    note left of A
        Two lines
        of note
    end note
    classDef busy fill:#f96
    class A,B busy
`;

export const FULL_ER = `---
title: Shop
---
erDiagram
    %% the tables
    CUSTOMER ||--o{ ORDER : places
    ORDER ||--|{ LINE_ITEM : "is made of"
    PRODUCT }o..o| LINE_ITEM : "appears on"
    CUSTOMER {
        string name PK "the full name"
        int age
        %% a comment in a block
        string email UK
    }
    ORDER {
        int id PK
        int customer_id FK
    }
    SUPPLIER
    style SUPPLIER fill:#f96
`;

/** Nested subgraphs, a chain through `&` groups, a label read twice: the parser must agree with Mermaid's own tables. */
export const TRICKY_FLOW = `flowchart TB
  top --> mid
  subgraph outer [Outer]
    subgraph inner [Inner]
      mid --> deep
    end
    near
  end
  subgraph "Two words"
    p & q --> r & s --> t
  end
  mid[First] --> near
  mid[Second]
`;

export const BLANK_FLOW = 'flowchart TD\n';
export const SEMI_FLOW = 'graph TD;A-->B;B-->C;\n';

function apply(text: string, ...ops: Parameters<typeof applyEdit>[1][]): string {
  return ops.reduce((t, op) => applyEdit(t, op).text, text);
}

/** Every sample, by name. */
export const samples: Record<string, string> = {
  'flowchart full': FULL_FLOW,
  'flowchart all shapes': ALL_SHAPES,
  'flowchart all links': ALL_LINKS,
  'flowchart semicolons': SEMI_FLOW,
  'flowchart tricky': TRICKY_FLOW,
  'flowchart blank': BLANK_FLOW,
  'screen flow': SCREEN_FLOW,
  'state full': FULL_STATE,
  'er full': FULL_ER,
  'not editable: new shape syntax': 'flowchart LR\n  A@{ shape: cloud, label: "Sky" } --> B\n',
  'not editable: composite state': 'stateDiagram-v2\n  state Outer {\n    [*] --> Inner\n  }\n',
  'not editable: er alias': 'erDiagram\n  p["The person"] {\n    string name\n  }\n  p ||--o{ q : has\n',
  'sequence': 'sequenceDiagram\n  Alice->>Bob: Hi\n',
  'gantt': 'gantt\n  title A plan\n  section One\n  Task :a1, 2026-01-01, 3d\n',
  'op addNode rect': apply(FULL_FLOW, { op: 'addNode', label: 'Pay (card)' }),
  'op addNode each shape': apply(BLANK_FLOW, ...(['rect', 'round', 'stadium', 'subroutine', 'cylinder', 'circle', 'doublecircle', 'asymmetric', 'diamond', 'hexagon', 'parallelogram', 'parallelogramAlt', 'trapezoid', 'trapezoidAlt'] as const).map((shape) => ({ op: 'addNode' as const, label: `A "quoted" ${shape}`, shape }))),
  'op setLabel quoted': apply(FULL_FLOW, { op: 'setLabel', id: 'B', label: 'Paid "in full"?' }),
  'op setShape': apply(FULL_FLOW, { op: 'setShape', id: 'B', shape: 'hexagon' }, { op: 'setShape', id: 'G', shape: 'round' }),
  'op addEdge': apply(FULL_FLOW, { op: 'addEdge', from: 'J', to: 'M', label: 'a [hop]', arrow: 'thick' }),
  'op setEdgeLabel group': apply(FULL_FLOW, { op: 'setEdgeLabel', edge: 'E->G#0', label: 'first' }),
  'op setEdgeArrow inline': apply(FULL_FLOW, { op: 'setEdgeArrow', edge: 'B->D#0', arrow: 'dotted' }),
  'op deleteEdges chain': apply(FULL_FLOW, { op: 'deleteEdges', edges: ['H->I#0'] }),
  'op deleteEdges styled': apply(FULL_FLOW, { op: 'deleteEdges', edges: ['A->B#0', 'E->G#0'] }),
  'op deleteNodes': apply(FULL_FLOW, { op: 'deleteNodes', ids: ['B', 'K'] }),
  'op setDirection': apply(FULL_FLOW, { op: 'setDirection', direction: 'BT' }),
  'op state add': apply(FULL_STATE, { op: 'addNode', label: 'All done', shape: 'state' }, { op: 'addEdge', from: 'Join', to: 'AllDone', label: 'finish' }),
  'op state deleteNodes': apply(FULL_STATE, { op: 'deleteNodes', ids: ['Waiting'] }),
  'op state description': apply(FULL_STATE, { op: 'setDescription', id: 'A', description: 'one\ntwo' }),
  'op state choice': apply(FULL_STATE, { op: 'setShape', id: 'A', shape: 'choice' }),
  'op er add': apply(FULL_ER, { op: 'addNode', label: 'Gift card' }, { op: 'addEdge', from: 'CUSTOMER', to: 'GIFT_CARD', label: 'buys many' }),
  'op er attributes': apply(FULL_ER, { op: 'setAttributes', id: 'SUPPLIER', lines: ['string name PK', 'int rating "out of five"'] }),
  'op er rename': apply(FULL_ER, { op: 'setLabel', id: 'SUPPLIER', label: 'VENDOR' }),
  'op er deleteNodes': apply(FULL_ER, { op: 'deleteNodes', ids: ['ORDER'] }),
};
