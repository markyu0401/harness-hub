import type { McpDialect } from '../harnesses/descriptor.js';
import { codexDialect } from './codex.js';
import type { McpDialectImpl } from './dialect.js';
import { hermesDialect } from './hermes.js';
import { opencodeDialect } from './opencode.js';
import { standardDialect } from './standard.js';

const DIALECTS: Record<McpDialect, McpDialectImpl> = {
  standard: standardDialect,
  codex: codexDialect,
  opencode: opencodeDialect,
  hermes: hermesDialect,
};

export function getDialect(name: McpDialect): McpDialectImpl {
  return DIALECTS[name];
}
