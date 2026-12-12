/**
 * "Open it" in the Budget block (features/rule-budget) asks the Rules & memory window to move: to a line of CLAUDE.md in the editor,
 * or to a memory entry in the list (it opens). It only moves the view; nothing is changed or saved. Kept in its own small file so a
 * feature can send the event without loading the Rules & memory page.
 */
export const RULES_OPEN_EVENT = 'cw-rules-open';
export interface RulesOpenDetail { project: string; line?: number; memoryFile?: string }

/**
 * "Add the @AGENTS.md line" (features/rules-compat) asks the Rules & memory window to add one line to the CLAUDE.md in its editor.
 * The line only lands in the editor's text, unsaved and in view; the person presses Save to keep it.
 */
export const RULES_INSERT_EVENT = 'cw-rules-insert';
export interface RulesInsertDetail { project: string; line: string }

/**
 * "Add to memory" (features/remember-this) asks the Rules & memory window to fill a new row of its Add to memory form (kind: How to
 * work). The row is a draft: it is written to memory only when the person presses Save to memory.
 */
export const RULES_MEMORY_EVENT = 'cw-rules-memory';
export interface RulesMemoryDetail { project: string; name: string; body: string }
