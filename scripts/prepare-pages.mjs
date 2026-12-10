import { copyFile, cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

const outputDir = path.resolve('data-engine/output');
const deployDir = path.resolve('dist');
const manifest = JSON.parse(await readFile(path.join(outputDir, 'manifest.json'), 'utf8'));
const versionDir = path.join(outputDir, 'versions', manifest.version);
const deployVersionDir = path.join(deployDir, 'versions', manifest.version);

await rm(deployDir, { recursive: true, force: true });
await mkdir(deployVersionDir, { recursive: true });
await copyFile(path.join(outputDir, 'manifest.json'), path.join(deployDir, 'manifest.json'));
await copyFile(path.join(outputDir, 'sources.json'), path.join(deployDir, 'sources.json'));
for (const name of ['places.json', 'events.json', 'diff.json', 'place-updates.json', 'place-news-sources.json']) {
  await copyFile(path.join(versionDir, name), path.join(deployVersionDir, name));
}
if (manifest.alerts) {
  await copyFile(path.join(versionDir, 'alerts.json'), path.join(deployVersionDir, 'alerts.json'));
}
try {
  await cp(path.join(versionDir, 'media'), path.join(deployVersionDir, 'media'), { recursive: true });
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
}

// Old Android/iOS builds can request the data-catalog root verbatim
// (the previous .env.example assigned it to EXPO_PUBLIC_ZTM_SCHEDULE_URL).
// Preserve /manifest.json and additionally serve the timetable at both legacy URLs.
try {
  const snapshot = await readFile(path.resolve('transit/ztm-schedule.json'), 'utf8');
  JSON.parse(snapshot);
  // Pages serves index.html as text/html; prevent feed text from becoming HTML.
  const safeJson = snapshot.replaceAll('<', '\\u003c').replaceAll('>', '\\u003e').replaceAll('&', '\\u0026');
  await writeFile(path.join(deployDir, 'index.html'), safeJson);
  await writeFile(path.join(deployDir, 'ztm-schedule.json'), snapshot);
} catch (error) {
  // Before the first successful timetable run, keep publishing the other datasets.
  if (error.code !== 'ENOENT') throw error;
}
