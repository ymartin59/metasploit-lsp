// Loads and indexes the msfconsole knowledge base (commands / datastore options).
// Module paths are discovered lazily from the framework tree if available.

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));

/**
 * @typedef {Object} CommandDef
 * @property {string} name
 * @property {string} dispatcher
 * @property {string} help
 * @property {string} usage
 * @property {boolean} [takesModule]
 * @property {boolean} [takesOption]
 */

/**
 * @typedef {Object} OptionDef
 * @property {string} name
 * @property {string} help
 */

/**
 * @typedef {Object} Knowledge
 * @property {CommandDef[]} commands
 * @property {Map<string, CommandDef>} commandsByName
 * @property {OptionDef[]} options
 * @property {string[]} modulePaths
 */

/**
 * @param {string} [dataPath]
 * @param {string|null} [frameworkModulesDir]
 * @returns {Knowledge}
 */
export function loadKnowledge(dataPath, frameworkModulesDir) {
  const path = dataPath || join(__dirname, '..', '..', 'data', 'msf-knowledge.json');
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  /** @type {CommandDef[]} */
  const commands = raw.commands || [];
  /** @type {OptionDef[]} */
  const options = raw.options || [];
  const commandsByName = new Map(commands.map((c) => [c.name, c]));

  const modulePaths = frameworkModulesDir ? scanModulePaths(frameworkModulesDir) : [];

  return { commands, commandsByName, options, modulePaths };
}

/**
 * Recursively collect module paths like "auxiliary/scanner/portscan/tcp".
 * Capped to avoid pathological scans; intended for `use`/`search` completion.
 * @param {string} modulesDir  e.g. /opt/metasploit-framework/.../modules
 * @param {number} [cap]
 * @returns {string[]}
 */
export function scanModulePaths(modulesDir, cap = 20000) {
  if (!existsSync(modulesDir)) return [];
  /** @type {string[]} */
  const out = [];
  const roots = ['exploits', 'auxiliary', 'post', 'payloads', 'encoders', 'nops', 'evasion'];
  for (const root of roots) {
    const base = join(modulesDir, root);
    if (!existsSync(base)) continue;
    // Metasploit module type prefix uses singular "exploit"/"payload" etc.
    const prefix = root === 'exploits' ? 'exploit' : root === 'payloads' ? 'payload' : root;
    walk(base, prefix, out, cap);
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * @param {string} dir
 * @param {string} rel
 * @param {string[]} out
 * @param {number} cap
 */
function walk(dir, rel, out, cap) {
  if (out.length >= cap) return;
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (out.length >= cap) return;
    const full = join(dir, name);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      walk(full, `${rel}/${name}`, out, cap);
    } else if (name.endsWith('.rb')) {
      out.push(`${rel}/${name.slice(0, -3)}`);
    }
  }
}
