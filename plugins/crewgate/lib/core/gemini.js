'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

// Local hints only. The CLI owns credential loading, refresh and validation.
function authHint(env = process.env) {
  const home = env.GEMINI_CLI_HOME || (process.platform === 'win32' ? env.USERPROFILE : env.HOME) || os.homedir();
  const dir = path.join(home, '.gemini');
  let selected;
  try {
    const settings = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    selected = settings?.security?.auth?.selectedType || settings?.selectedAuthType;
  } catch { /* No usable selection. */ }
  // 0.65 checks selectedType before GOOGLE_GENAI_USE_GCA in non-interactive mode.
  if (selected === 'oauth-personal') return 'oauth';
  if (selected === 'gemini-api-key') return env.GEMINI_API_KEY ? 'key' : 'missing';
  if (['vertex-ai', 'gateway', 'compute-default-credentials'].includes(selected) || env.GOOGLE_GENAI_USE_VERTEXAI === 'true' || env.GOOGLE_GEMINI_BASE_URL) return 'other';
  if (env.GOOGLE_GENAI_USE_GCA === 'true') return 'oauth';
  try {
    if (fs.statSync(path.join(dir, 'oauth_creds.json')).isFile()) return 'oauth';
  } catch { /* No accessible credential file. */ }
  return env.GEMINI_API_KEY ? 'key' : 'missing';
}

function childEnv(hint, env = process.env) {
  return hint === 'oauth' ? { ...env, GOOGLE_GENAI_USE_GCA: 'true', NO_BROWSER: 'true' } : env;
}

module.exports = { authHint, childEnv };
