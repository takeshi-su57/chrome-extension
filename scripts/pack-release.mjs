#!/usr/bin/env node
// Builds the update site in .output/release/ (published to GitHub Pages):
// a signed CRX3 + updates.xml for policy installs, and the zip + latest.json +
// Windows scripts for unpacked installs. Run after `npm run zip`.
//
//   CRX_PRIVATE_KEY_PATH=/path/key.pem RELEASE_BASE_URL=https://.../ node scripts/pack-release.mjs
//
// The key decides the extension ID. Losing it means installed copies can
// never be updated again, so it lives outside the repo (GitHub secret + backup).
import { createHash, createPublicKey } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

import crx3 from 'crx3';

const root = resolve(import.meta.dirname, '..');
const buildDir = join(root, '.output/chrome-mv3');
const outDir = join(root, '.output/release');

const keyPath = process.env.CRX_PRIVATE_KEY_PATH;
const baseUrl = process.env.RELEASE_BASE_URL;
if (!keyPath || !existsSync(keyPath)) fail('Set CRX_PRIVATE_KEY_PATH to the signing key (.pem).');
if (!baseUrl?.endsWith('/')) fail('Set RELEASE_BASE_URL to the site URL, ending with "/".');
if (!existsSync(join(buildDir, 'manifest.json'))) fail('Run `npm run build` first.');

const manifest = JSON.parse(readFileSync(join(buildDir, 'manifest.json'), 'utf8'));
const { version } = manifest;
const pkgVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
if (version !== pkgVersion) fail(`manifest ${version} != package.json ${pkgVersion}`);
if (manifest.update_url !== `${baseUrl}updates.xml`) {
  fail(`manifest update_url is ${manifest.update_url}, expected ${baseUrl}updates.xml`);
}

const id = extensionId(readFileSync(keyPath));
// A different key would publish an extension Chrome treats as a stranger:
// installed copies would never update. CI pins the expected ID.
const expectedId = process.env.EXPECTED_EXTENSION_ID;
if (expectedId && id !== expectedId) fail(`Key gives extension ID ${id}, expected ${expectedId}.`);
const crxName = `luckyplans-${version}.crx`;

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

await crx3([buildDir], {
  keyPath,
  crxPath: join(outDir, crxName),
});

// Update manifest: https://developer.chrome.com/docs/extensions/how-to/distribute/host-on-linux
writeFileSync(
  join(outDir, 'updates.xml'),
  `<?xml version='1.0' encoding='UTF-8'?>
<gupdate xmlns='http://www.google.com/update2/response' protocol='2.0'>
  <app appid='${id}'>
    <updatecheck codebase='${baseUrl}${crxName}' version='${version}' prodversionmin='${manifest.minimum_chrome_version ?? '116'}' />
  </app>
</gupdate>
`,
);
// Unpacked installs (Windows, docs/releasing.md): the store zip, a pointer
// with its checksum, and the install/update scripts.
const storeZip = join(
  root,
  '.output',
  `${JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).name}-${version}-chrome.zip`,
);
if (!existsSync(storeZip)) fail(`Run \`npm run zip\` first (missing ${storeZip}).`);
const zipName = `luckyplans-${version}.zip`;
copyFileSync(storeZip, join(outDir, zipName));
writeFileSync(
  join(outDir, 'latest.json'),
  `${JSON.stringify(
    {
      version,
      zip: zipName,
      sha256: createHash('sha256').update(readFileSync(storeZip)).digest('hex'),
      crx: crxName,
    },
    null,
    2,
  )}\n`,
);
const windowsDir = join(root, 'scripts/windows');
for (const file of readdirSync(windowsDir))
  copyFileSync(join(windowsDir, file), join(outDir, file));

writeFileSync(
  join(outDir, 'index.html'),
  `<!doctype html><meta charset="utf-8"><title>LuckyPlans extension</title>
<p>LuckyPlans Chrome extension ${version} (ID <code>${id}</code>).
<a href="${crxName}">${crxName}</a> · <a href="${zipName}">${zipName}</a> · <a href="updates.xml">updates.xml</a> · <a href="latest.json">latest.json</a> · <a href="install.ps1">install.ps1</a></p>
`,
);

console.info(`Packed ${crxName} for extension ${id} into ${outDir}`);

/** Chrome's extension ID: first 16 bytes of sha256(SPKI public key), hex mapped to a-p. */
function extensionId(pem) {
  const spki = createPublicKey(pem).export({ type: 'spki', format: 'der' });
  return createHash('sha256')
    .update(spki)
    .digest('hex')
    .slice(0, 32)
    .replace(/[0-9a-f]/g, (c) => String.fromCharCode(97 + parseInt(c, 16)));
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
