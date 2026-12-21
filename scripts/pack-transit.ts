import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { DATA_DIR, runtime } from '../server/routing/runtime.js';

const { net, manifest, loadError } = runtime();
if (!net || loadError) throw new Error(loadError ?? 'Rede indisponível');
const packed = { manifest: JSON.stringify(manifest.transit), file: net.f };
writeFileSync(join(DATA_DIR, 'runtime/combined-build.json.gz'), gzipSync(JSON.stringify(packed)));
