#!/usr/bin/env node
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const CONFIG_DIR = path.join(os.homedir(), '.claude-guard');
const LOG_FILE = path.join(CONFIG_DIR, 'blocked.log');
const ALLOW_FILE = path.join(CONFIG_DIR, 'allowlist');
const CLAUDE_SETTINGS = path.join(os.homedir(), '.claude', 'settings.json');
const HOOK_SCRIPT = path.resolve(__dirname, '..', 'hooks', 'guard.sh');

const HOOK_MATCHER = 'Write|Edit';

function ensureConfigDir() {
  if (!fs.existsSync(CONFIG_DIR)) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
  }
}

function readSettings() {
  if (!fs.existsSync(CLAUDE_SETTINGS)) {
    return {};
  }
  try {
    return JSON.parse(fs.readFileSync(CLAUDE_SETTINGS, 'utf8'));
  } catch {
    console.error(`Error reading ${CLAUDE_SETTINGS}`);
    process.exit(1);
  }
}

function writeSettings(settings) {
  const dir = path.dirname(CLAUDE_SETTINGS);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(CLAUDE_SETTINGS, JSON.stringify(settings, null, 2) + '\n');
}

function isInstalled(settings) {
  const hooks = settings?.hooks?.PreToolUse;
  if (!Array.isArray(hooks)) return false;
  return hooks.some(h => {
    const cmds = Array.isArray(h.hooks) ? h.hooks : [];
    return cmds.some(c => typeof c.command === 'string' && c.command.includes('guard.sh'));
  });
}

function cmdInstall() {
  const settings = readSettings();

  if (isInstalled(settings)) {
    console.log('claude-guard is already installed.');
    return;
  }

  if (!fs.existsSync(HOOK_SCRIPT)) {
    console.error(`Hook script not found: ${HOOK_SCRIPT}`);
    console.error('Reinstall the package or run from the correct location.');
    process.exit(1);
  }

  // Ensure hooks.PreToolUse array exists
  settings.hooks = settings.hooks || {};
  settings.hooks.PreToolUse = settings.hooks.PreToolUse || [];

  const entry = {
    matcher: HOOK_MATCHER,
    hooks: [
      {
        type: 'command',
        command: HOOK_SCRIPT
      }
    ]
  };

  settings.hooks.PreToolUse.push(entry);
  writeSettings(settings);

  console.log('claude-guard installed.');
  console.log(`  Hook: ${HOOK_SCRIPT}`);
  console.log(`  Matcher: ${HOOK_MATCHER}`);
  console.log(`  Settings: ${CLAUDE_SETTINGS}`);
  console.log('');
  console.log('Writes and edits outside the current project directory will now be blocked.');
  console.log('Use "claude-guard allow <path>" to add exceptions.');
}

function cmdUninstall() {
  const settings = readSettings();

  if (!isInstalled(settings)) {
    console.log('claude-guard is not installed.');
    return;
  }

  const hooks = settings.hooks.PreToolUse;
  settings.hooks.PreToolUse = hooks.filter(h => {
    const cmds = Array.isArray(h.hooks) ? h.hooks : [];
    return !cmds.some(c => typeof c.command === 'string' && c.command.includes('guard.sh'));
  });

  if (settings.hooks.PreToolUse.length === 0) {
    delete settings.hooks.PreToolUse;
  }
  if (Object.keys(settings.hooks).length === 0) {
    delete settings.hooks;
  }

  writeSettings(settings);
  console.log('claude-guard uninstalled.');
}

function readAllowlist() {
  if (!fs.existsSync(ALLOW_FILE)) return [];
  return fs.readFileSync(ALLOW_FILE, 'utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
}

function readLog() {
  if (!fs.existsSync(LOG_FILE)) return [];
  return fs.readFileSync(LOG_FILE, 'utf8')
    .split('\n')
    .map(l => l.trim())
    .filter(Boolean);
}

function cmdStatus() {
  const settings = readSettings();
  const installed = isInstalled(settings);
  const allowlist = readAllowlist();
  const log = readLog();

  console.log('claude-guard status');
  console.log('───────────────────');
  console.log(`  Installed:      ${installed ? 'yes' : 'no'}`);
  console.log(`  Hook script:    ${HOOK_SCRIPT}`);
  console.log(`  Settings file:  ${CLAUDE_SETTINGS}`);
  console.log(`  Config dir:     ${CONFIG_DIR}`);
  console.log(`  Allowlist:      ${allowlist.length} path(s)`);
  console.log(`  Blocked (log):  ${log.length} attempt(s)`);

  if (allowlist.length > 0) {
    console.log('');
    console.log('Allowed paths:');
    for (const p of allowlist) {
      console.log(`  ${p}`);
    }
  }
}

function cmdAllow(target) {
  if (!target) {
    console.error('Usage: claude-guard allow <path>');
    process.exit(1);
  }

  const resolved = path.resolve(target);
  ensureConfigDir();

  const existing = readAllowlist();
  if (existing.includes(resolved)) {
    console.log(`Already in allowlist: ${resolved}`);
    return;
  }

  fs.appendFileSync(ALLOW_FILE, resolved + '\n');
  console.log(`Allowed: ${resolved}`);
  console.log(`  Added to: ${ALLOW_FILE}`);
}

function cmdDeny(target) {
  if (!target) {
    console.error('Usage: claude-guard deny <path>');
    process.exit(1);
  }

  const resolved = path.resolve(target);

  if (!fs.existsSync(ALLOW_FILE)) {
    console.log(`Not in allowlist: ${resolved}`);
    return;
  }

  const lines = readAllowlist();
  const filtered = lines.filter(l => l !== resolved);

  if (filtered.length === lines.length) {
    console.log(`Not in allowlist: ${resolved}`);
    return;
  }

  fs.writeFileSync(ALLOW_FILE, filtered.join('\n') + (filtered.length ? '\n' : ''));
  console.log(`Removed from allowlist: ${resolved}`);
}

function cmdLog() {
  const entries = readLog();

  if (entries.length === 0) {
    console.log('No blocked attempts recorded.');
    return;
  }

  // Show most recent 50, newest last
  const recent = entries.slice(-50);

  console.log(`Blocked attempts (${entries.length} total, showing last ${recent.length}):`);
  console.log('─────────────────────────────────────────────────────────');

  for (const line of recent) {
    const parts = line.split('|');
    if (parts.length < 3) {
      console.log(`  ${line}`);
      continue;
    }
    const [timestamp, tool, filePath] = parts;
    // Format: 2024-01-15T10:23:45Z  Write  /some/path/outside/project
    const ts = timestamp.replace('T', ' ').replace('Z', ' UTC');
    console.log(`  ${ts}  ${tool.padEnd(6)}  ${filePath}`);
  }
}

function usage() {
  console.log('claude-guard — filesystem sandbox for Claude Code');
  console.log('');
  console.log('Usage:');
  console.log('  claude-guard install          Install hooks into ~/.claude/settings.json');
  console.log('  claude-guard uninstall        Remove hooks');
  console.log('  claude-guard status           Show config and blocked path count');
  console.log('  claude-guard allow <path>     Add path to allowlist');
  console.log('  claude-guard deny <path>      Remove path from allowlist');
  console.log('  claude-guard log              Show recent blocked attempts');
}

const [,, cmd, arg] = process.argv;

switch (cmd) {
  case 'install':   cmdInstall(); break;
  case 'uninstall': cmdUninstall(); break;
  case 'status':    cmdStatus(); break;
  case 'allow':     cmdAllow(arg); break;
  case 'deny':      cmdDeny(arg); break;
  case 'log':       cmdLog(); break;
  default:          usage(); break;
}
