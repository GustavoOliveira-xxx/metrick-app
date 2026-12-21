import yauzl from 'yauzl';
import type { Readable } from 'node:stream';

export interface ZipReader { names: string[]; open(name: string): Promise<Readable>; close(): void }

export function openZip(path: string): Promise<ZipReader> {
  return new Promise((resolve, reject) => {
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (err, zip) => {
      if (err || !zip) return reject(err);
      const entries = new Map<string, yauzl.Entry>();
      zip.on('entry', (e: yauzl.Entry) => { entries.set(e.fileName.replace(/^.*\//, ''), e); zip.readEntry(); });
      zip.on('end', () => resolve({
        names: [...entries.keys()],
        open: (name) => new Promise((res, rej) => {
          const e = entries.get(name);
          if (!e) return rej(new Error('Arquivo ausente no ZIP: ' + name));
          zip.openReadStream(e, (er, s) => (er || !s ? rej(er) : res(s)));
        }),
        close: () => zip.close(),
      }));
      zip.on('error', reject);
      zip.readEntry();
    });
  });
}
