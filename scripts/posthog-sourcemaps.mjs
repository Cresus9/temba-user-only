#!/usr/bin/env node
// Optional: upload the build's source maps to PostHog Error Tracking so crash
// stack traces show the original TypeScript instead of minified code.
//
// Runs after `vite build`. Skips (exit 0) unless both are set in the build env:
//   POSTHOG_PERSONAL_API_KEY  personal API key with the error_tracking:write scope
//   POSTHOG_PROJECT_ID        PostHog project id
// Optional: POSTHOG_APP_HOST (default https://us.posthog.com; must match the
// project's region, e.g. https://eu.posthog.com for EU).
// The official HOG_PERSONAL_API_KEY / HOG_PROJECT_ID / HOG_HOST names work too.
//
// The upload never fails the build: on any error it logs a warning and exits 0.
// Source maps stay in dist/ (no --delete-after), so public serving is unchanged.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const HOG_VERSION = '1.2.1';
const RELEASE_NAME = 'temba-web';
const DIST = 'dist';

const apiKey = process.env.HOG_PERSONAL_API_KEY || process.env.POSTHOG_PERSONAL_API_KEY;
const projectId = process.env.HOG_PROJECT_ID || process.env.POSTHOG_PROJECT_ID;
const host = process.env.HOG_HOST || process.env.POSTHOG_APP_HOST || 'https://us.posthog.com';

if (!apiKey || !projectId) {
  console.log('[posthog-sourcemaps] POSTHOG_PERSONAL_API_KEY / POSTHOG_PROJECT_ID not set, skipping upload.');
  process.exit(0);
}
if (!existsSync(DIST)) {
  console.warn(`[posthog-sourcemaps] ${DIST}/ not found, skipping upload.`);
  process.exit(0);
}

const release = process.env.COMMIT_REF || process.env.npm_package_version || 'dev';
const result = spawnSync(
  'npx',
  [
    '--yes',
    `hog@${HOG_VERSION}`,
    'error-tracking',
    'process',
    DIST,
    '--release-name',
    RELEASE_NAME,
    '--release-version',
    release,
    '--skip-on-conflict',
  ],
  {
    stdio: 'inherit',
    env: {
      ...process.env,
      HOG_PERSONAL_API_KEY: apiKey,
      HOG_PROJECT_ID: projectId,
      HOG_HOST: host,
    },
  },
);

if (result.status !== 0) {
  console.warn('[posthog-sourcemaps] Upload failed; the build continues without uploaded source maps.');
}
process.exit(0);
