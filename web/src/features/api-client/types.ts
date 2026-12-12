/** What the api-client routes answer (server/src/features/api-client/). */
export interface Header { name: string; value: string }
export interface RequestFile { version: 1; name: string; description: string; method: string; url: string; headers: Header[]; body?: { type: 'json' | 'text'; text: string } }
export interface RequestInfo { name: string; method: string; url: string; sha?: string; problem?: string }
export interface RequestList { project: string; requests: RequestInfo[]; valueNames: string[] }
export interface ApiResult {
  method: string; url: string; status: number; statusText: string; ms: number;
  requestHeaders: Header[]; responseHeaders: Header[];
  body: { kind: 'json' | 'text' | 'binary' | 'empty'; text: string; bytes: number; truncated: boolean };
  redirects: string[]; notes: string[];
}
